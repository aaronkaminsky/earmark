# Phase 2 slice — Follows & Release Inbox — Design Spec

**Date:** 2026-07-16
**Status:** Approved design, pre-implementation
**Parent spec:** `2026-07-07-did-i-read-that-design.md` (Phase 2)

## Problem

Phase 1 answers "where did I leave off?" but discovery of new releases is still accidental. The user should be able to follow the series they're reading and have the app proactively find new/unreleased entries on demand.

## Scope

**In this slice:**
- Pre-work blockers: `follow` repointing in `mergeSeries`; series `mediaType` identity consistency.
- Series follows (`active | paused | dropped`) with auto-suggested follows from history.
- On-demand release check (button + staleness auto-run) → release inbox (`new → seen → added | dismissed`).
- Want-to-read views and dashboard widgets (next-up, new releases, suggested follows, want-to-read).

**Deferred to later slices:**
- Barcode scanning add-flow (independent; needs on-phone camera testing) — own spec/plan.
- Creator follows (author bibliographies are noisy; ship series follows first, see check quality). Schema and follow model already support creators; the UI and check engine simply don't expose them yet.
- LLM/enrichment providers, scheduled background checks, email digests (later phases per parent spec).

## Decisions (from design interview)

| Topic | Decision |
|---|---|
| Slice scope | Releases first; barcode split out to its own follow-up slice |
| Series identity | mediaType **is** part of series identity — book Dune and movie Dune are two series. Matches existing `(name, mediaType)` unique index |
| Creator follows | Deferred; series follows only in this slice |
| Release-check strategy | Search-based diffing via existing providers (no series API exists at OpenLibrary/Google Books; LLM enrichment reserved for a data-quality phase) |
| Suggestion dismissal | Creates a `dropped` follow row — reuses the model, guarantees no repeat suggestions, no new table |
| Merge semantics | Target's follow wins on merge (consistent with "target name wins" precedent from Phase 3 slice) |

## Pre-work: blockers

### Follow repointing in `mergeSeries`

`mergeSeries(db, targetId, sourceId)` currently deletes the source series without touching `follow` rows, orphaning them. Fix, inside the existing transaction:

- Source has a follow, target doesn't → update the follow's `targetId` to the target series.
- Both have follows → keep the target's follow; repoint the source follow's `release` rows to the surviving follow, skipping any `(provider, providerRef)` unique conflicts (drop the duplicate row — the constraint is the no-repeat-alert guarantee); delete the source follow.
- Applies automatically to both manual UI merges and the startup `mergeDuplicateSeries` repair, since both call `mergeSeries`.

### Series mediaType identity

Three inconsistencies to fix:

1. **Ingest matching** (`resolve.server.ts` normalized series match) ignores `mediaType`. Fix: match only series whose `mediaType` equals the candidate's (default `book`).
2. **Movie candidates** create book-typed series. Fix: series created during ingest take the work candidate's `mediaType`.
3. **Existing data** may hold wrongly-typed series. Fix: startup repair restamps each series' `mediaType` to the majority `mediaType` of its member works (ties keep current value; empty series untouched), then re-runs `mergeDuplicateSeries` — restamping can create `(name, mediaType)` collisions, which must merge rather than violate the unique index. Restamp count is logged when > 0, matching the existing repair's logging pattern.

## Follows

- **Series detail page:** follow/unfollow button; when followed, a status control (`active | paused | dropped`).
- **`/follows` page:** all follows with series name, status control, last-checked time, link to series.
- **Auto-suggestions:** a series is suggested when it has ≥ 2 works with `read` library entries and no `follow` row. Shown in a dashboard widget with one-click **Follow** (creates `active` follow) or **Dismiss** (creates `dropped` follow). `dropped` follows are excluded from checks and from suggestions.
- `paused` follows are skipped by release checks but keep their releases and can be reactivated.

## Release check

### Engine (`app/lib/releases.server.ts`)

For each `active` series follow:

1. Derive query inputs from the series: series name + primary author(s) (most frequent creator role=author among member works).
2. Query registered providers via existing `searchWorks({ title: seriesName, author })`, going through the existing cache, rate limiting, and Google Books 429 backoff.
3. Filter candidates conservatively. A candidate survives only if **all** hold:
   - `mediaType` (default `book`) equals the series' `mediaType`;
   - at least one candidate author matches a series author (normalized);
   - it looks like a series entry: candidate `seriesName` normalizes to the series name, **or** the candidate title contains the normalized series name;
   - it matches no known work — reuse the normalize/resolve title-matching machinery against the series' works and the whole library, **also retrying with trailing parentheticals/brackets stripped from the title** (reissues like "Dead Beat (The Dresden Files, Book 7)" must match the known "Dead Beat");
   - it is not a collection: title contains no omnibus/collection keyword (omnibus, collection, complete, anthology, box set/boxed set), does not contain **two or more** known work titles from the series, and is not just the series name with an optional trailing number (provider junk records like "Codex Alera 5");
   - no existing `release` row has the same `(provider, providerRef)` (dismissed rows therefore never re-alert).

   *(Noise-filter amendment 2026-07-16: the stripped-title retry and the collection rules were added after the first real-corpus acceptance run surfaced reissue and box-set noise — 24 releases, ~1 genuine.)*
4. Survivors insert as `release` rows: `state=new`, `title`, `provider`, `providerRef`, `publicationDate` (best available: full date or year), `rawData` (full candidate payload).
5. Update the follow's `lastCheckedAt`.

**Error handling:** each follow is checked independently; a provider failure skips that follow (its `lastCheckedAt` stays stale), is counted in the job summary, and never fails the run. The run writes a `job_run` row (type `release_check`) with a summary: follows checked, releases found, failures.

### Triggers

- **Button** ("Check for new releases") on the dashboard and `/follows` page.
- **Staleness auto-run:** when the dashboard loads and the last successful `release_check` job finished > 7 days ago (or never), a check is started in the background (fire-and-forget with `job_run` tracking; concurrent-start guarded by an in-flight check on running `job_run` rows). The dashboard shows last-checked time.

## Release inbox

- **`/releases` route:** releases grouped by state, `new` first (then seen; added/dismissed collapsed/filtered). Each row: title, series, publication date, provider.
- **Actions:**
  - *Mark seen* — single and bulk (`new → seen`).
  - *Dismiss* — `→ dismissed`; row persists so the unique index prevents re-alerting.
  - *Add* — creates the work (title, mediaType, year from the release payload), the `series_work` link (position unknown), the provider `external_id`, and a `want_to_read` library entry; release `→ added`. If the release matches an existing work (re-check at add time), link that work instead of creating a duplicate.
- **Nav badge:** count of `new` releases, shown in the app layout.

## Want-to-read & dashboard widgets

`want_to_read` status and table filters already exist; this slice adds visibility, not data model.

Dashboard (`_app._index`) gains a widget row above the existing library table:

1. **Next up** — for each `active` followed series, the next unread work from existing `seriesProgress` (limit 5, most recently read series first).
2. **New releases** — count + the few newest `new` releases; links to `/releases`. Shows last-checked time and the check button.
3. **Suggested follows** — per the suggestion rule, with Follow/Dismiss.
4. **Want to read** — most recently added `want_to_read` entries; links to the filtered table.

Widgets with nothing to show render nothing (no empty boxes).

## Schema changes (migration 0003)

- `follow.last_checked_at` (text, nullable).
- `release.raw_data` (text, nullable) — provider payload, same pattern as `consumption_event.raw_data`.
- No new tables: `follow` and `release` already exist from Phase 1 scaffolding.

## Testing

- **Unit:** `mergeSeries` follow repointing (source-only, both-with-conflicting-releases); mediaType restamp repair incl. collision-merge; ingest mediaType matching; suggestion query; release diff engine — filters, dedupe, per-follow failure isolation — against recorded provider fixtures.
- **Routes:** follow/unfollow/status actions; inbox actions (seen/dismiss/add incl. add-matches-existing-work); dashboard loader widget data; staleness trigger guard.
- **E2E (Playwright, fixture provider):** follow a series → run check → release appears in inbox → Add → work shows as want-to-read and in the series.

## Acceptance

On the real corpus: follow active series (e.g., Dresden Files), run a release check, and the inbox surfaces genuinely new entries (anything after Battle Ground) without junk; known-complete series surface nothing; dismissed releases never reappear; the whole flow requires no manual searching. All existing tests keep passing.
