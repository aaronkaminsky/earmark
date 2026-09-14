# Turn the releases page into a triage inbox

Date: 2026-09-13
Motivating measurement: **896 unreviewed candidates** across 26 active follows (680 `new` + 216
`seen`), on a page that renders **1,098 rows** because it also lists everything ever added or
dismissed

## Problem

`/releases` was built as the output of a filter. It is used as an inbox. Nothing about it was
designed to be emptied, so it never is.

Three specific defects compound:

**The page never shrinks.** `listReleases` (`app/lib/releases.server.ts:298`) has no state
filter, so `added` and `dismissed` rows stay on the page forever, sorted below the live ones. Acting
on a candidate does not remove it from view.

**Dismissal is global and permanent.** `release` carries `uniqueIndex("release_ref").on(provider,
providerRef)` (`app/db/schema.ts:128`). A candidate is therefore stored **once**, owned by whichever
follow found it first. Dismissing it under Criminal dismisses it everywhere, and a second follow
that legitimately shares the author never sees it at all — not as a hidden row, but as a row that
was never inserted, because `checkFollow`'s insert hits the conflict and no-ops.

**There is no bulk path.** One `<Form>` per row, one decision per request. Criminal alone holds 158
candidates; four follows hold 79 or more.

### What the noise actually is (measured 2026-09-13 against `data/app.db`)

Three premises recorded in `ROADMAP.md:56` do not survive measurement, and are corrected here.

**"A large share of the noise is books already in the library" — false.** Of 896 unreviewed
candidates, **10 (1.1%)** match anything in the library by any identity signal the app has: external
id (2), ISBN (6), exact `matchKey` (4), `looseDuplicateKey` (6). Suppressing already-owned backlist
removes ten rows.

**The named examples are wrong.** ROADMAP cites Dresden's *Grave Peril* and *White Night* as
"genuine backlist you have already read". Neither exists in the library. They are unread Dresden
books — the feature working, not noise.

**"Requiring the series name in the title would kill true positives" — confirmed, emphatically.**
Only **6.7%** of candidates mention their series name at all.

What the noise *is*, as a funnel:

| filter | remaining | cut |
|---|---|---|
| all unreviewed | 896 | — |
| English or unknown language | 773 | 14% |
| + first author is the series' most-credited creator | 549 | 39% |
| + not older than the newest book already in that series | 160 | 82% |

**64% of everything is older than a book the library already holds for that series.** 31% is by
someone other than the series' main author — Jack Reacher alone pulls nine candidates by *Andrew
Grant*, who is legitimately co-credited on Reacher books, so his unrelated novels flood in.

**But filtering cannot fix this, and that is the finding that shapes the design.** After all three
filters the surviving 160 are still mostly wrong-series: Mars Trilogy's 32 survivors are *Years of
Rice and Salt*, *Antarctica*, *High Sierra* — every Kim Stanley Robinson title except a Mars one.
Runaways' 17 are *Saga* and *Paper Girls*. The query is "books by this author", no provider exposes
reliable series membership (established independently in `ROADMAP.md:56`), and no combination of
author, recency and language decides membership.

So the fix is not a better filter. It is to make the pile triageable.

## Approach

Two changes, one structural and one presentational.

**Re-key `release` to `(follow_id, provider, provider_ref)`.** A book found under two follows becomes
two rows with independent state, so dismissal means "not part of *this* series" rather than "never
show this book". This is what makes triage stick: `checkFollow`'s `onConflictDoNothing` then
preserves a dismissed row on the next sweep instead of the current situation, where the sweep
regenerates candidates the user has already rejected.

Two alternatives were rejected. A separate `release_dismissal(follow_id, release_id)` table avoids
the migration but leaves the deeper bug untouched — the candidate is still stored once, so the
second follow never gets a row at all. Replacing `release` with a per-(follow, book) `candidate`
table is conceptually cleaner, and "release" is already the wrong word for a 2005 backlist title,
but it is a rename plus a 1,098-row migration plus every consumer, for no behaviour the re-key does
not already deliver.

**Rebuild the page as an inbox**: only actionable rows, grouped by follow, with multi-select and
bulk dismissal.

**No new filtering of what the sweep inserts.** Deliberate. PR #27 established the asymmetry in this
repo: noise costs one dismissal, a wrongly hidden book is invisible forever — and the 896 provably
contains real unread books (*Grave Peril*) that a recency filter would bury. The inbox starts at 896
and grows roughly 30/day until author follows narrow the sweep; grouping and bulk dismissal are what
make that tractable, not suppression.

## Data model

Migration `drizzle/0009_*.sql`:

```sql
DROP INDEX `release_ref`;--> statement-breakpoint
CREATE UNIQUE INDEX `release_ref` ON `release` (`follow_id`,`provider`,`provider_ref`);
```

No table rebuild — SQLite drops and recreates an index in place. Every existing row already carries
`follow_id`, and the old index guaranteed `(provider, provider_ref)` was unique globally, so no
existing pair can collide under the wider key. The schema change is one line in
`app/db/schema.ts:128`.

**Known consequence:** pairings previously suppressed by the global index will materialise on the
next sweep, so the pile can grow slightly. Measured blast radius: **4** candidate titles currently
appear under more than one follow (*Catwoman*, *Aurora*, *Descender Compendium*, *Batman*).

## The inbox

**Scope of rows.** `listReleases` gains a `state IN ('new','seen')` filter. Adding or dismissing a
candidate removes it from the page — that is the difference between an inbox and a log. Nothing
deletes rows; `added` and `dismissed` remain in the table as the record of what was decided.

**Grouping.** One block per follow, headed by the follow's name (linking to the series) and its
count. Ordered within a group by publication date, newest first, nulls last. Groups ordered by count
descending, so the worst offenders are dealt with first.

The group header is deliberately keyed on the **follow**, not the series, so author follows drop in
unchanged when they arrive.

**The existing non-English toggle is kept as-is** (`app/routes/_app.releases.tsx:91-105`): 123 of the
896 are non-English, hidden by default, one link to reveal.

## Selection and bulk dismissal

A checkbox per row. Per group: a check-all/uncheck-all **toggle** (one control, reflecting current
state) and a "Dismiss N selected" button that is disabled at zero.

This covers all three real paths: tick a few rejects; or check-all, untick the keepers, dismiss the
rest; or check-all and clear the group outright.

Bulk applies to **dismissal only**. Adds stay per-row because each add carries its own status and
possibly its own series — there is no batch for which one status is right.

## Row actions

Every action that puts a book in the library carries a **status** chosen on the row — `read`,
`in_progress`, or `want_to_read` — defaulting to `want_to_read`.

- **Add to this series** — links the work to the follow's series, as today.
- **Add to library only** — creates the work with the chosen status and no series link.
- **Add to a different series** — adds the work with the chosen status, then redirects to that
  work's page, where the existing search-driven series picker (PR #19/#25) does the linking. A
  picker embedded in every row would mean a 101-option control rendered hundreds of times; this
  reuses a tested one at the cost of a second click.
- **Dismiss** — sets `state = 'dismissed'` for this pairing only.

`addReleaseToLibrary` (`app/lib/releases.server.ts:209`, whose hard-coded default sits at `:221`) currently writes
`status: "want_to_read"` when no entry exists. It gains a status parameter, and a variant that skips
the `seriesWork` insert for the library-only path.

**Triage aid.** Each row carries a small external link to a web search for the candidate's title and
first author, opening in a new tab. The hardest triage question is "is this actually a Mars book?",
and nothing in the app can answer it. One anchor tag.

## What deliberately does not change

- The sweep still searches by author and inserts everything it finds (`checkFollow`).
- `seriesProgress` already computes last-read and next-up from every work linked to a series, with
  status from `library_entry` and no notion of ownership. A "series follow" meaning "where am I and
  what is left" therefore already works and needs no provider data.
- "Find missing books", the follow state model, and the dashboard widgets.

## Testing

- **Migration:** against a seeded pre-migration database, assert the new index admits two follows
  holding the same `(provider, provider_ref)` and still rejects a true duplicate within one follow.
- **The defect itself:** dismiss a candidate under follow A, re-run the sweep, assert it stays
  dismissed and that follow B can still receive its own row for the same book. This is the
  regression that makes triage worth doing; it must fail before the re-key.
- **Inbox query:** `added` and `dismissed` rows excluded; grouping and ordering as specified.
- **Route tests** per intent, including bulk dismiss with a mixed selection (some ticked, some not)
  and a bulk dismiss whose ids span two follows.
- **Status plumbing:** each add path writes the status chosen, not the default.
- **e2e:** one spec — open a group, check-all, untick one row, dismiss the rest, assert the unticked row survives and the group count drops.

## Out of scope

- **Author follows.** `follow.targetType` already allows `creator`, but there is nowhere to put a
  Follow button: creator routes do not exist yet. Blocked on slice 1 of
  `docs/superpowers/specs/2026-09-12-creators-first-class-design.md`.
- **What a series follow contributes to the inbox** once author follows exist — the narrowing that
  would stop the pile growing. Deliberately deferred until the inbox can absorb whatever both follow
  types produce.
- **Filtering or scoring candidates.** See Approach.
- **Renaming `release`** to something honest. See Approach.
- **A ROADMAP research item for series-metadata sources**, to be added alongside this work rather
  than inside it. It must record what is already disproved so it is not re-tested: Google Books
  `seriesInfo` is null for real numbered volumes and populated only on omnibus editions; Open
  Library's per-work endpoint exposes `series` but with inconsistent coverage (present for Shadows
  of the Apt, absent for The Singing Hills Cycle) at the cost of a second call per candidate;
  Wikidata P179/P1545 has the same inconsistency and was empty for both titles tested; TMDB is
  strong but movies/TV only. Untested and promising for this library specifically: **ISFDB**
  (series and position data, downloadable dumps — covers Revelation Space, Mars Trilogy, Children of
  Time, Murderbot, Silo, Dresden), **ComicVine** (six of the noisiest follows are comics, where
  volume/issue structure is exactly what it indexes), and LibraryThing Common Knowledge.
