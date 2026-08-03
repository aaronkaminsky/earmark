# Finding books that are missing from a series

Date: 2026-08-02
Motivating example: Dragaera Series — 9 books tracked, roughly 10 of the sequence never imported

## Problem

The library only knows about books that came in through an import or were added by hand. When a
series was only partly captured, there is no way to ask "what else belongs here?" — the ROADMAP
line asks for exactly this: *search for all Dragaera series books by Steven Brust and add them to
the correct series, instead of having to add each missing book individually.*

Measured against a consistent copy of the real database (`sqlite3 .backup`, queried then deleted —
never the original):

| work id | title | year |
|---|---|---|
| 815 | Jhereg | 1983 |
| 816 | Yendi | 1984 |
| 817 | Teckla | 1987 |
| 818 | Taltos | 1988 |
| 820 | Phoenix | 1990 |
| 819 | The phoenix guards | 1991 |
| 821 | Athyra | 1993 |
| 822 | Orca | 1996 |
| 723 | The Baron of Magister Valley | 2020 |

Nine works in series 160. The published Vlad Taltos sequence is roughly twice that: Dragon, Issola,
Dzur, Jhegaala, Iorich, Tiassa, Hawk, Vallista, Tsalmoth, Lyorn are all absent, as are most of the
Khaavren romances the user groups into the same series.

### Two distinct causes, both real

**1. The series was followed and never checked.** `follow` id 16 (`Dragaera Series`) is `active`
with `last_checked_at = NULL`. So are the two other newest follows (`Dungeon Crawler Carl`,
`The Silo trilogy`), while every older follow shows `2026-07-30`.

The cause is in `maybeStartBackgroundReleaseCheck` (`app/lib/releases.server.ts:152-155`), which
gates on `isReleaseCheckStale` (`:139-142`). That predicate reads the last **job run**, not
per-follow state. Once any check completes, no check runs again for seven days — so a series
followed the next day waits up to a week before it is looked at even once. Following a series
appears to do nothing.

**2. There is no way to ask on demand, and no place to review the answer in series context.**
Even after a check runs, results land on the Releases tab under "New releases" — an odd home for
books from 1983 — and are added one at a time.

### What already exists

`checkFollow` (`app/lib/releases.server.ts:67-105`) is already the missing-books finder. It
searches providers by the series' own authors (`seriesAuthors`, up to 3), filters candidates,
skips anything already in the library via `findWorkByMatchKey`, and writes `release` rows. There
is deliberately no recency filter — PR #21 rejected one, because the catalog is mid-cleanup and an
age-based reject would hide exactly these older unread volumes. `addReleaseToLibrary` (`:158-175`)
already ingests a release and links it into the follow's series in one transaction.

So this is not a new pipeline. It needs a manual trigger, a review UI in series context, and one
filter improvement.

## Data findings

Established live against Open Library (`author=Steven+Brust`, 100 rows returned of 112 matched)
and against the real library, before any code was written.

### Filter stages

| stage | remaining |
|---|---|
| raw provider response | 100 |
| `<=2 authors` (existing) | 100 |
| `collectionRe` / `excerptRe` (existing) | 99 |
| drop already in this series or in the library (existing) | 77 |
| variant-title dedupe (**new**) | 39 |

The 39 survivors contain roughly 10 wanted Vlad Taltos novels and ~5 Khaavren romances. The rest
are genuine Brust books that simply are not Dragaera (To Reign in Hell, Agyar, Brokedown Palace,
Cowboy Feng's, Freedom and Necessity), plus corrupt Open Library records — literal titles
`Phoenix 27mxfl`, `Brokedown Palace27flc`, `To Reign In Hell27flc`.

### Two proposed filters were tested against the real library and rejected

An earlier draft added omnibus patterns `^(the )?book of ` and ` & `, motivated by Brust's
"The book of Jhereg" / "Dragon & Issola" omnibus editions. Running them over all 821 works:

- **` & ` would drop 14 of the user's own books**, including `Locke & Key` vols 2/4/5/6,
  `Pokémon Omega Ruby & Alpha Sapphire, Vol. 5`, `Pokémon Sun & Moon, Vol. 2`, `Sticks & stones`
  (Upside-down magic), `Legends & Lattes`, `Once & Future`. Locke & Key and Pokémon are the two
  largest ungrouped-series cleanups in the library — the precise workflow this feature serves.
- **`^(the )?book of ` would drop 2**: `The book of hidden things`, `The Book of Elsewhere`. Both
  genuine standalone books, proving the pattern matches real titles rather than only omnibuses.

By contrast the **existing** `collectionRe` drops 4 works, and all 4 are genuine omnibuses
(`The complete Doc Unknown`, `Ron Randalls Trekker Omnibus`, `Occultist Omnibus`,
`Bertie : the Complete Prince of Wales Mysteries`). The existing filter is well calibrated; the
proposed additions were not.

**Decisively: with the dedupe in place, the two omnibus filters would have saved exactly one row
of review (39 → 38).** The dedupe already collapses `The book of Jhereg` / `The book of Dzur` /
`Book of Dragon` variants among themselves. Fourteen real books risked to save one row.

A "foreign edition" title regex was proposed and rejected on the same grounds — PR #22 established
`resolveCandidateLanguage` as the validated language signal (ISBN registration group plus declared
provider language), and a title regex would relitigate that badly.

### The dedupe was tested the same way

Grouping all 821 works by `(author, normalizeSeriesName(stripParentheticals(title)))` collapses
exactly **one** pair: `Cursor's Fury` and `Cursor's Fury (Codex Alera, Book 3)` — the same book.
No distinct works are lost.

One caution recorded for whoever writes this: an early version of the probe used an ASCII-only
`[^a-z0-9 ]` and reported four Liu Cixin titles (三体, 球状闪电, 超新星纪元, 流浪地球) collapsing to
the empty string. That was the probe's bug, not the codebase's — the real `normalizeSeriesName`
(`app/lib/normalize.ts:40-47`) uses Unicode-aware `\p{L}\p{N}` with the `u` flag. **Any future
probe of normalization behaviour must import the real function rather than reimplement it.**

## Decisions

**Reuse `checkFollow`; do not build a parallel search path.** It already does author-scoped search,
filtering, library dedup, and release insertion. A second implementation would drift.

**The costs of over- and under-filtering are wildly asymmetric, so bias toward showing.** Dismissal
persists, so an unwanted candidate costs one click *once*. A wrongly filtered candidate is hidden
permanently and invisibly — the user cannot know to look for it. This is why only filters validated
against the real library survive, and why corrupt records like `Phoenix 27mxfl` get no regex: one
dismissal each, forever.

**Nothing is pre-ticked.** No provider gives reliable book-series membership (PR #21), so the app
cannot distinguish `Issola` (Dragaera) from `To Reign in Hell` (standalone) — both are Brust novels.
Pre-ticking would guess, and adding to a series has no undo yet (open ROADMAP item).

**Persist candidates as `release` rows** rather than fetching ephemerally. Roughly 25 of the 39
Dragaera candidates are permanent noise; without persistence they reappear on every run forever.
The `release` table already carries the `new`/`seen`/`added`/`dismissed` states this needs, and
`addReleaseToLibrary` already writes into the series.

*Accepted cost:* the table is named `release` while holding 1983 backlist books. Renaming it would
touch the schema, the releases route, the dashboard widgets, and the nav badge for no behavioural
gain. The name is inaccurate; the alternative is worse.

**Per-follow staleness, not global.** `runReleaseCheck` selects active follows where
`last_checked_at IS NULL OR last_checked_at < now - 7 days`, and `maybeStartBackgroundReleaseCheck`
fires when at least one such follow exists. This fixes the general defect rather than special-casing
newly-created follows, and it keeps the seven-day-per-series budget that limits provider load.

**"Find missing books" creates a follow only if one does not exist, and never changes an existing
follow's status.** `release.follow_id` is NOT NULL, so a release cannot exist without a follow;
wanting to fill a series' gaps and wanting to track it are the same intent, so a series with no
follow gets one created with status `active`. But an existing follow's status — `active`, `paused`,
or `dropped` — is left alone: an explicit "dropped" is an instruction from the user, not a default
to override, and `checkFollow` does not inspect `status` (only the background sweep does), so
finding on demand works the same regardless of it.

## Design

### `app/lib/releases.server.ts`

```ts
checkSeriesNow(db, seriesId: number, providers: MetadataProvider[]): Promise<number>
seriesCandidates(db, seriesId: number): CandidateRow[]
addReleasesToSeries(db, releaseIds: number[]): void
dismissReleases(db, releaseIds: number[]): void
```

`checkSeriesNow` finds or creates the series' follow, then calls the existing `checkFollow` and
returns the number of new rows. It runs synchronously — the user pressed a button and is waiting,
unlike the background sweep.

Provider failures must not 500 the page. `checkFollow` has no internal error handling; the
background sweep wraps each follow in a `try`/`catch` and counts failures (`:113-119`), and
`checkSeriesNow` needs the equivalent: catch, leave the follow's `last_checked_at` untouched so the
sweep retries, and let the route render a "couldn't reach the metadata provider" message rather
than an error page. A partial result is fine — `checkFollow` inserts as it goes, so candidates
found before a provider died are kept.

`seriesCandidates` returns `release` rows for the series' follow in state `new` or `seen`, ordered
by `publication_date` then `title`, each with `id`, `title`, `publicationDate`, `provider`,
`language`, `state`. Ordering by year matches how a series reads.

`addReleasesToSeries` and `dismissReleases` are batch forms of the existing single-row paths, each
wrapped in one `db.transaction`, validating every id before writing anything — the same
all-or-nothing contract as `addWorksToSeries` from PR #26. `addReleasesToSeries` delegates per row
to the existing `addReleaseToLibrary`, which already handles ingest, the series link, the
`want_to_read` default, and the state transition to `added`.

**Variant-title dedupe** goes inside `checkFollow`, alongside the existing
`seen.add(`${c.provider}|${c.externalId}`)` guard, keyed on
`normalizeSeriesName(stripParentheticals(c.title))`. Both helpers already exist in this file
(`:21-23`) and in `normalize.ts`. It must run *after* the existing per-ref dedupe, so that two
providers returning the same book still collapse.

**Staleness.** Replace `isReleaseCheckStale`'s job-run query with a follow-level one:

```sql
SELECT 1 FROM follow
WHERE target_type = 'series' AND status = 'active'
  AND (last_checked_at IS NULL OR last_checked_at < ?)
LIMIT 1
```

**The cutoff must be computed in JavaScript as `new Date(Date.now() - 7*24*60*60*1000).toISOString()`
and passed as a parameter — never SQLite's `datetime('now', '-7 days')`.** `last_checked_at` is
written with `new Date().toISOString()` (`releases.server.ts:103`), producing
`2026-07-30T16:29:46.814Z`, whereas `datetime()` produces `2026-07-30 16:29:46`. These are compared
as strings, and the `T`/space mismatch at index 10 makes the comparison wrong whenever the date
parts are equal. The existing `isReleaseCheckStale` (`:139-142`) already builds its cutoff in JS for
exactly this reason; keep that.

`runReleaseCheck` filters `active` by the same predicate, with the same JS-built cutoff. `lastReleaseCheckAt` keeps reading
`job_run` — the dashboard's "last checked" line is about the sweep, not about any one series.

### `app/routes/_app.series_.$id.tsx`

Three new intents beside the existing ones:

- `find_missing` — calls `checkSeriesNow`, redirects back to the series page preserving the
  existing `addAuthor`/`mergeQ` params via the `backToSeries` helper already there.
- `add_candidates` — reads repeated `releaseId` fields via `form.getAll`, validates each is a
  positive integer belonging to this series' follow, then `addReleasesToSeries`.
- `dismiss_candidates` — same validation, then `dismissReleases`.

Empty selection is a no-op redirect, matching `add_works`.

The loader gains `candidates: seriesCandidates(db, seriesId)`.

**Markup.** A "Find missing books" button near the existing follow controls. When candidates exist,
a section below the picker renders them as one POST form with checkboxes — nothing pre-ticked,
select-all with `indeterminate`, live count — and two submit buttons, "Add N selected to this
series" and "Dismiss N selected", distinguished by `name="intent"` on each button. Reuses the
selection-state shape from PR #26, including pruning selection to the ids currently on screen.

Neither submit button is ever `disabled`: without hydration the count is always zero, and the
empty-selection no-op covers the click.

Each row shows year, title, and provider. A row whose `language` resolves non-English is labelled,
not hidden — consistent with PR #22's flag-don't-drop rule.

## Testing

- `tests/releases.test.ts` — variant-title dedupe collapses `Dragon` / `Dragon (Vlad)` / `DRAGON`
  to one release while leaving genuinely distinct titles alone, with fixtures modelled on the real
  Brust response; the two rejected omnibus patterns get a regression test asserting `Locke & Key,
  Vol. 4` and `The book of hidden things` **survive** filtering, so nobody reintroduces them.
  Per-follow staleness: a follow with `last_checked_at = NULL` is selected even when a job run
  completed minutes ago (the exact Dragaera bug); one checked 3 days ago is skipped; one checked 8
  days ago is selected.
- `tests/routes.series.test.ts` — `find_missing` creates a follow when absent and reuses it when
  present; `add_candidates` links several releases into the series and marks them `added`;
  `dismiss_candidates` marks several `dismissed` and they stop appearing in `seriesCandidates`;
  both reject a release id belonging to another series' follow with 400 and write nothing; empty
  selection is a no-op.
- `e2e/` — find candidates for a fixture series, tick two, add them, assert both appear in the
  ordered list; tick another, dismiss it, assert it does not return after a second find.
- **Real-corpus acceptance** against a throwaway copy of `data/app.db` (copied, tested, deleted):
  running `checkSeriesNow` for series 160 yields the Vlad Taltos novels named above among its
  candidates, and the count after dedupe is close to the 39 measured here.

## Out of scope

- Renaming the `release` table or its route to something series-neutral. Discussed above.
- Creator/author follows — a separate ROADMAP line. This feature searches by the series' authors
  but does not introduce a followable creator.
- Movie/TV series. `seriesAuthors` relies on `work_creator` rows, and no metadata provider for
  movies/TV is wired up (separate ROADMAP line, e.g. TMDB).
- Undo for adding candidates to a series. The open ROADMAP undo item covers this; it is why
  nothing is pre-ticked.
- The global `unique(provider, provider_ref)` on `release`. A candidate already present under a
  different follow is silently skipped by `onConflictDoNothing`, so a book belonging to two series
  surfaces only under the first. Pre-existing, not introduced here, but this feature will hit it
  more often — worth a ROADMAP line if it shows up in practice.

## Amendments

Added after the whole-branch review (Task 6, Task 7, and the final review-fix pass). The sections
above are left as originally written; this section corrects them.

**The 39 figure's provenance.** It was measured with a raw `limit=100` curl straight against Open
Library, not through the app. The app's own author search capped `limit`/`maxResults` at the newest
25 results, so a real "Find missing books" run would only have surfaced **12** candidates (Task 6,
run against a real-corpus copy) — not 39. Task 7 added a `backlist` mode: the widened
`searchWorks({ title?, author?, backlist? })` requests `limit=100` (Open Library) / `maxResults=40`
(Google Books, its per-request cap) with no recency sort, but only when `checkSeriesNow` asks for
it — `runReleaseCheck`'s background sweep still requests the newest 25, since a weekly incremental
check has no reason to re-walk a prolific author's whole backlist. Re-measured with the fix in
place: **39**, matching this document's original baseline.

**Partial-provider semantics.** The claim above — "`checkFollow` inserts as it goes, so candidates
found before a provider died are kept" — was wrong. `checkFollow` gathered every provider's results
before inserting any of them, and in the shipped `[openLibrary, googleBooks]` list, Google Books
returned persistent 429s in both real-corpus runs (surviving the full retry ladder), so a throw
anywhere discarded Open Library's results too — a clean total failure, not a partial one. The fix
(final review pass) catches per `(provider, author)` call, counts attempts and failures, and
rethrows only when every attempt failed; the insertion loop still runs once, after all searches
settle, so "inserts as it goes" never described the real control flow. But the outcome the sentence
promised — a working provider's candidates survive another provider's failure — now holds.

**`releaseIdsForSeries(db, seriesId): number[]`** ships alongside the functions listed above. It
returns the same ids as `seriesCandidates` (new/seen release rows for the series' follow) without
the display columns, and is what `add_candidates`/`dismiss_candidates` validate submitted
`releaseId`s against.
