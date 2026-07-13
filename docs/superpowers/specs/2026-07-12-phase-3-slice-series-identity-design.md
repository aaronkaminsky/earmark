# Phase 3 thin slice — trustworthy series identity

**Date:** 2026-07-12
**Status:** Approved
**Precedes:** Phase 2 ("What's new?" — follows, release inbox, barcode)

## Why now

The Phase 1 acceptance run (full 868-record SJPL corpus, 2026-07-12) passed — 87.8% auto-resolved, search under 0.15s — but surfaced data-quality problems that Phase 2's features would inherit:

- **Series fork on naming variants:** "The Dresden files" vs "Dresden files" (5+5 works), "A series of unfortunate events" (9) vs "Series of unfortunate events" (3). Phase 2's auto-suggested follows and release-check diffing key on series identity; forks mean duplicate follows and false "new releases."
- **Google Books 429s were the only real failure mode:** all 33 unresolved items were GB rate limits (unauthenticated quota; 0.5s throttle; no retry). Not a data problem, a provider-hardening problem.
- **The SJPL export has no checkout dates:** all 803 consumption events have NULL `occurred_at`, so "last read" falls back to alphabetical order (Dresden's page claims "Storm Front" was read last). Verified: `record_num` ascends chronologically (Storm Front #481 → Cold Days #514 → Skin Game #519 → Peace Talks/Battle Ground #531–532), so it is a usable recency proxy.
- **~30 needs-review items are DVDs** (`[videorecording]` markers) that book providers rightly can't match.

The design spec gates Phase 3 on "observed quality problems, not scheduled ambition" — these are the observations. This slice fixes exactly them; Hardcover/LLM enrichment, confidence scores, and arbitration stay deferred to full Phase 3.

## Scope

**In:** series-name normalization + auto-merge, manual merge tool, GB API key + 429 backoff, movie detection at import, `record_num` recency ordinal, migrations that repair the real corpus in place, e2e hardening (batch-page content assertion).

**Out:** Hardcover provider, LLM enrichment, provider confidence/arbitration, position backfill from providers, work/creator merge tools, any Phase 2 feature.

## Design

### 1. Series name normalization (match time)

`normalizeSeriesName()` in `app/lib/normalize.ts`: lowercase, strip one leading article (the/a/an), collapse internal whitespace, trim trailing punctuation — following the file's existing cleaning idioms. `mergeSeriesFromRecord` and provider series matching key on the normalized form. The stored `series.name` keeps the first-seen original casing for display. This alone collapses both observed forks.

### 2. Series merge: migration + manual tool

One merge routine, two callers:

- **Migration:** group existing `series` rows by normalized name; merge each group — re-point `series_work` to the survivor (dedupe work links, keep non-null positions on conflict), keep the longest display name among the group (new series created after this slice keep first-seen casing per §1), delete losers.
- **Manual tool:** the series detail page gains a "merge into…" action with a target-series picker (no series list page exists yet) for forks normalization can't see (e.g. "Jim Butcher's the Dresden files"). Calls the same routine.

### 3. Google Books hardening

- Optional `GOOGLE_BOOKS_API_KEY` env var, documented in `.env.example`; appended to GB requests when set.
- Retry with exponential backoff on 429 in the shared provider HTTP helper (~2s → 8s → 30s, then fail as today). OpenLibrary inherits the behavior. Provider cache and existing throttles unchanged.

### 4. Import pipeline

- **Movies:** SJPL titles carrying `[videorecording]`-family markers → strip marker via the existing title cleaner, set `media_type: "movie"`, resolve directly as an auto-resolved work with no book-provider lookup. Creators only from usable author fields; no parsing of the director/studio statement.
- **Recency ordinal:** new nullable integer column `consumption_event.source_ordinal` holding the source's `record_num`. No fake dates — `occurred_at` stays NULL until a source with real dates exists. Last-read selection in `seriesProgress` becomes "read work with the greatest (`occurred_at`, then `source_ordinal`)" instead of "last in position/alphabetical sort order." A migration backfills ordinals for existing events from `import_item.raw` (which retains `record_num`).

### 5. Error handling

- Merge routine runs in a transaction (same discipline as `attachWork`).
- Backoff retries are bounded; a still-failing request surfaces the same per-item error it does today.
- Movie detection failing (no marker) changes nothing — items flow to providers as before.

## Acceptance

Per the spec's Phase 3 bar — the observed problems demonstrably fixed on the real corpus:

1. Dresden Files and A Series of Unfortunate Events each exist as exactly one series in the live DB.
2. The Dresden series page reports last read: Battle Ground (not Storm Front).
3. After re-running the 33 GB-429 items with an API key, no unresolved items remain whose error is a rate limit (genuine needs-review outcomes are acceptable).
4. The corpus DVDs exist as `movie` works with clean titles; the review queue holds only genuine ambiguities.
5. All existing tests pass.

## Testing

Unit (vitest, existing patterns): `normalizeSeriesName` cases, merge routine (link dedupe, position conflict, transaction), 429 backoff (mocked 429→success and 429→exhausted), movie detection, ordinal-based last-read. E2E: `core-loop.spec.ts` asserts batch-page content (`Batch #` heading) rather than URL only — the gap that hid the PR #3 route bug.

## Ops notes

- Migrations run on app start against the live root `data/app.db` (763 works / 121 series). Snapshot a backup copy before first launch of this branch.
- The populated DB is the acceptance fixture; don't re-import the corpus.
