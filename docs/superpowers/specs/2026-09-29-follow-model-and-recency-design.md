# Split the follow model, and stop the inbox regrowing

Date: 2026-09-29
Motivating measurement: **1,095 candidates awaiting triage** across 26 active follows — up from
the 896 that motivated the triage inbox six weeks ago, and up from 1,065 during the two days this
design was discussed. Of those 1,095, **563 rows are exact-title duplicates of each other** and
**790 were first published before 2024**.

## Problem

The triage inbox shipped (PR #49) and works. The pile still won. The inbox grew 22% in six weeks
and grew 30 rows *during the conversation that produced this document*, which is the clearest
statement of the problem available: triage tooling addresses the symptom, and the queue is fed
faster than any human clears it.

Three measurements, taken 2026-09-29 against `data/app.db`, say why.

### The same book becomes many rows

`release_ref` is `unique(follow_id, provider, provider_ref)`. The same book from two providers, or
from one provider under several edition ids, is several rows. `checkFollow` dedupes within a single
run (`seen`, `seenTitles`) but nothing dedupes across runs or across providers, so every sweep adds
another copy.

Grouping the 1,095 rows by `matchKey(title, author)`:

| | groups | rows covered |
|---|---|---|
| exact-title duplicate groups | 205 | 563 |
| groups needing human judgement | **1** | 2 |

Jeff Lemire alone is 165 rows covering 65 distinct books — "Frogcatchers" ×4, "Roughneck" ×5,
"Robin & Batman" ×4. **Over half the inbox is the application failing to recognise a book it has
already seen.** This is not a duplicate-review problem; it is an ingest defect.

### The sweep asks for the catalogue, not for new books

| first published | rows |
|---|---|
| 2010–2019 | 342 |
| 2020–2023 | 301 |
| pre-2010 | 147 |
| 2025 | 110 |
| 2024 | 104 |
| 2026+ | 56 |
| unknown | 5 |

74% of the queue predates 2024. `publication_date` carries `firstPublicationYear`, so a 2005 novel
reissued in 2026 still reads as 2005 — the field already distinguishes a genuinely new book from a
reissue, and nothing uses it to decide what to enqueue.

### A series follow sweeps authors, not series

`checkFollow` searches providers by the series' top-three credited authors and filters the results
with `isSeriesEntry`. Neither provider exposes series membership at all — a candidate carries only
`provider, externalId, title, authors, firstPublicationYear, isbns, coverUrl, language` — so that
filter is guessing, which the 2026-09-13 measurement already established (only 6.7% of candidates
mention their series name; the 160 survivors of the tightest filter were still mostly wrong-series).

The consequence is authors being swept who have nothing to do with anything you read:

| author | inbox rows | works you have read |
|---|---|---|
| Jeff Lemire | 165 | 24 |
| Adrian Tchaikovsky | 108 | 18 |
| Alastair Reynolds | 78 | 10 |
| Jim Butcher | 75 | 23 |
| Lee Child | 60 | **2** |
| Frances Hardinge | 48 | **0** |
| Joss Whedon | 30 | **1** |

Hardinge is 48 rows of an author whose work has never been read, swept only because she is credited
on one work in a followed series.

## Approach

Separate three things the application currently conflates into one mechanism.

- **Series follow** — "has anything *new* come out here?" Recency-bounded, automatic, low volume.
- **Author follow** — "I read everything this person writes." Same bound by default; their
  catalogue only when explicitly requested.
- **Series page** — "where am I, and what is left to read?" A view over works already known. It
  makes no provider call and enqueues nothing.

Two mechanical changes then carry most of the benefit:

| | rows |
|---|---|
| today | 1,095 |
| dedupe by `(title, author)` alone | 734 |
| recency ≥ 2024 + dedupe | 131 |
| **recency ≥ 2025 + dedupe** | **81** |

### Rejected: filter harder at display time

Considered and rejected for the second time. The 2026-09-13 funnel (896 → 773 → 549 → 160) showed
no combination of author, recency and language decides series membership. This design does not
filter better; it enqueues less and deduplicates properly.

### Rejected: "newer than the newest book I have in this series"

Inverts under dormancy — a series whose last volume was 2015 would admit a decade of backlist, so
the most neglected series become the noisiest. A rolling window does not have this failure.

### Rejected: a duplicate-review phase

An earlier draft of this design had a two-phase backlist wizard that collapsed duplicates before
triage. The measurement above killed it: **one** group in 1,095 rows needs human judgement. Rows
that should never have existed get fixed at ingest, not reviewed by a person.

## Data model

Migration `0010`, on `release`:

- Add `match_key TEXT NOT NULL`, populated with `matchKey(title, authors[0])`.
- Replace `uniqueIndex release_ref (follow_id, provider, provider_ref)` with
  `uniqueIndex release_match (follow_id, match_key)`. `provider` and `provider_ref` stay as the
  provenance of whichever row won.
- Add `origin TEXT NOT NULL DEFAULT 'sweep'`, enum `sweep | backlist`.

`follow.target_type` already permits `creator`, and `follow_suppression` is already keyed
`(target_type, target_id)`. **Author follows need no schema change** — that was the point of the
2026-09-12 follow-state work.

Backfill: existing rows get `match_key` computed and `origin = 'sweep'`. Collisions are expected —
155 groups collapse — and the surviving row per `(follow_id, match_key)` is chosen as:

1. a row in state `added` or `dismissed`, if the group has one — a recorded decision outranks a
   queue entry;
2. otherwise the lowest `id`, which is the earliest-seen row.

Measured 2026-09-30: zero groups today would lose a decision under a naive lowest-id rule, because
decided rows happen to be the earliest in every colliding group. Rule 1 exists anyway — nothing
about `id` ordering guarantees that, and a migration that silently discards a dismissal is not
recoverable.

## The recency window

One exported helper, so the sweep and its tests cannot drift:

```ts
/** Books first published before this year are not enqueued by the routine sweep. */
export function recencyFloor(now = new Date()): number {
  return now.getFullYear() - 1;
}
```

Rules:

- **Applied at insert, never at display.** A row that entered the queue stays until it is acted on.
  Filtering the inbox query by year would mean that on 1 January 2027 every untriaged 2025 candidate
  silently disappeared — decisions never made, vanishing without a trace.
- **Unknown year fails open.** A candidate with no `firstPublicationYear` is enqueued. This matches
  the existing `ENGLISH_OR_UNKNOWN` precedent, where unknown language deliberately surfaces. Cost as
  measured: 5 rows.
- Applies to `origin = 'sweep'` only. A backlist pass is a deliberate request for old books.

## Author follows

A Follow / Archive / Resume watching button on `/creators/:id`, reusing the control already built
for series in the 2026-09-12 follow-state work, writing `follow.target_type = 'creator'`.

`listInboxCandidates` currently hard-filters `f.target_type = 'series'` and inner-joins `series` for
the group header. Both go: the header resolves to a series name or a creator name depending on the
follow's target, and the group links to `/series/:id` or `/creators/:id` accordingly.

A creator follow sweeps exactly as a series follow does — `searchWorks({ author })`, already the
provider call being made — but keeps every candidate that clears the recency window and is not
already in the library, rather than passing them through `isSeriesEntry`.

Following an author does **not** enqueue their backlist. That is the separate, deliberate action
below.

## The backlist workspace

Reached from a button on the follow's page — "Find their backlist" on `/creators/:id`, and the
existing "Find missing books" on `/series/:id`. Both run the deep pass (`backlist: true`) and insert
with `origin = 'backlist'`, so results never touch the triage inbox.

The workspace is **per follow**, at `/follows/:id/backlist`, and groups candidates by the series they
appear to belong to — matched against existing series by title prefix and volume-number pattern:

```
Black Hammer (existing series, 6)
  [x] Black Hammer Vol 3          [read         v]
  [x] Black Hammer: Age of Doom   [want_to_read v]
  [Confirm all into Black Hammer]   [Dismiss group]

Royal City — no series yet (4)
  [x] Royal City Vol 1            [status v]
  [Create series 'Royal City' from selected]

Standalone / unsorted (9)
  [ ] The Underwater Welder       [read v]   series [none v]

[Check all]  [Add selected]  [Dismiss selected]
```

Each row carries a library status, following the inbox's established rule that the status applies to
every action that adds a book, not only to "add to library only". Row and bulk actions reuse the
inbox's existing add / add-to-series / dismiss paths.

**This widens an existing type.** `addReleaseToLibrary` takes `AddStatus`, which is
`want_to_read | in_progress | read` — the three states a *new release* can sensibly have. A backlist
is retrospective, so it needs `abandoned` and `excluded` as well. The workspace offers the full
`LIBRARY_STATUSES` vocabulary from `app/lib/library-status.ts`, and `AddStatus` is replaced by
`LibraryStatus` at that call site rather than a second parallel status type being introduced. The
inbox keeps offering only the three, the way `SCAN_STATUSES` already narrows the same vocabulary for
a different context.

"Managed" is not a flag. A backlist is finished when its rows are all `added` or `dismissed`, at
which point the workspace is empty and only recency-bounded candidates arrive, in the inbox.

## Retiring the existing pile

A one-off script in the established non-idempotent style of `scripts/cleanup-*-2026-09.ts`, run once
against a fresh WAL-safe backup (`sqlite3 data/app.db ".backup <file>"` — a plain `cp` silently
omits the WAL, which cost a backup during the creator merge):

1. **Delete** every row in state `new` or `seen` (1,095 rows).
2. Keep every `added` and `dismissed` row (73 + 303 = 376) — those are the decision record.
3. Re-run the sweep under the new rules to repopulate.

Expected result: ~81 rows.

**Retirement must delete, not dismiss.** `checkFollow` inserts with `.onConflictDoNothing()`, so any
surviving row on the same `(follow_id, match_key)` blocks re-insert *regardless of its state*.
Marking the untriaged pile `dismissed` would therefore permanently suppress 1,095 books that were
never actually looked at — including from a later deliberate "Find their backlist" pass on the same
follow, which is precisely the operation meant to bring them back.

Dismissal has to keep meaning "I decided no", because that meaning is load-bearing: it is what stops
the sweep resurrecting rejected candidates, and re-keying `release` to make it stick was the point of
PR #49. A row nobody triaged carries no decision, so deleting it loses nothing but the fact that a
sweep once saw it — and leaves it free to return when it is asked for.

## What deliberately does not change

- `isSeriesEntry` keeps its current heuristic for series follows. It is guessing, but the recency
  window reduces what it guesses about from hundreds of rows to a handful per year.
- A new standalone by a followed series' author will still appear under that series' group. With no
  provider series metadata this is unavoidable; the window makes it a few rows a year rather than 60.
- The inbox's grouping, select-all, bulk dismissal and row actions are unchanged.
- `mergeSeries` and `mergeCreators` keep their existing release-repoint behaviour.

## Testing

- `recencyFloor` with an injected date, including the year boundary.
- The sweep enqueues a 2025 candidate, skips a 2019 one, and enqueues an unknown-year one — each
  proven by a deliberate RED that fails when the bound is removed.
- Two providers returning the same book under different `provider_ref`s produce **one** row; the
  same sweep run twice produces no second row.
- A creator follow surfaces a candidate that `isSeriesEntry` would have rejected.
- `listInboxCandidates` returns both series-headed and creator-headed groups.
- Backlist rows (`origin = 'backlist'`) never appear in `listInboxCandidates`.
- Migration `0010` collapses a known duplicate pair; and where a group holds one `dismissed` row and
  one lower-id `new` row, the **dismissed** row survives.
- A dismissed candidate is not re-enqueued by a later sweep *or* by a backlist pass on the same
  follow — the decision sticks.
- A candidate deleted by the retirement script **is** re-enqueued by a later backlist pass on the
  same follow. This is the invariant that forces retirement to delete rather than dismiss, so it
  gets its own test.
- e2e: follow an author, run a check, triage a row; and a backlist pass that creates a new series
  from selected rows.

Every test asserting a filter must be proven non-vacuous by stubbing the filter out and watching it
fail — six vacuous tests have shipped in this project, the most recent caught in PR #52.

## Out of scope

- Fuzzy duplicate review. One case in 1,095 rows does not justify a screen.
- Provider series metadata. It does not exist; this has now been measured twice.
- Undo for dismissals, and undo for a backlist pass.
- Changing how `isSeriesEntry` decides. A separate question, and a smaller one once volume drops.
- Suggested author follows on the dashboard. `suggestedFollows` is series-only today; extending it
  is worthwhile but independent.
