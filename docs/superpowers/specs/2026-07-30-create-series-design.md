# Creating a series

Date: 2026-07-30
Motivating example: Dungeon Crawler Carl, which should contain "Carl's Doomsday Scenario"

## Problem

There is no way to create a series. Series are only ever born inside `ingestCandidate` when a
provider candidate happens to carry a `seriesName` (`app/lib/catalog.server.ts:71-85`). There
is no `createSeries` in `app/lib/series.server.ts`. Every series feature built so far — add
work to series, merge, follow, set position — presupposes a series that already exists.

Confirmed in the real corpus:

| work id | title                    | year | author         |
|---------|--------------------------|------|----------------|
| 779     | Dungeon Crawler Carl     | 2020 | Matt Dinniman  |
| 806     | Carl's Doomsday Scenario | 2021 | Matt Dinniman  |

Both books are already in the library, and no series row exists for them. So the series cannot
be followed, "next up" cannot work, and release detection has nothing to check. Neither
provider supplied a `seriesName` for either book.

This constrains the feature: PR #21 established that no metadata provider gives reliable
book-series membership, so this cannot be "search for a series and import it." The user names
the series and chooses which of their own works belong to it.

## Data findings

Established against a throwaway copy of the real database before designing.

- 805 works, 101 series, 678 authors.
- Only 132 authors have 2+ works.
- The existing "add existing work to series" control (`app/routes/_app.series_.$id.tsx:212`)
  is a plain `<Select>` listing every addable work — all ~805. This is the pain behind the
  existing backlog line about dropdowns needing search/typeahead.

**Consequence for the picker:** an author dropdown would relocate the same problem (678
entries). Restricting it to the 132 authors with 2+ works would block a legitimate case —
starting a series when only book 1 is owned and the point is to follow for the rest. So the
author field is a **search box, not a dropdown**.

## Decisions

**Name it and pick its books in one step.** Not "create empty, attach later" — that turns a
two-book series into three operations.

**Author-scoped picking, via search.** Series are usually one author. Typing `Dinniman`
narrows 805 works to 2.

**Positions prefill, and stay editable.** Ranked by first publication year, nulls last,
handed down as `1, 2, 3…`. Avoids the null-position ordering trap PR #16 fixed, while leaving
manual correction available in the same form.

**Follow on by default.** Creating a series you are actively reading almost always means you
want release checks on it — the whole point for Dungeon Crawler Carl.

**Server-rendered GET round-trip, not client-side filtering.** Decisive reason: this repo has
no jsdom or testing-library (a deliberate absence, confirmed across several sessions), and
every route is tested by calling its `loader`/`action` directly. A GET round-trip makes the
filtering loader logic, which is testable. Client-side filtering would be the one untestable
surface in the app. It also matches every existing filter here — `SortLink`, the search forms,
the `?lang=all` toggle.

**Duplicate detection on the normalized name.** The `series` table's unique index is on the
raw `(name, media_type)`, but the app's dedup uses `normalizeSeriesName`. Relying on the index
would let "Dungeon Crawler Carl" and "The Dungeon Crawler Carl" coexist while the rest of the
app treats them as one series.

## Design

### `app/lib/series.server.ts` (two new functions)

```ts
createSeries(db, { name, mediaType }): { seriesId: number; created: boolean }
worksByAuthorSearch(db, q, mediaType): { id, title, firstPublicationYear, authorName }[]
```

`createSeries` matches on the normalized name, reusing the exact rule `ingestCandidate`
already applies (`normalizeSeriesName` + `mediaType`, `catalog.server.ts:73-75`). It returns
`{ seriesId, created }` — mirroring `ingestCandidate`'s shape — rather than throwing, so the
route can re-render with a "already exists" message and a link. No exceptions for control flow.

`worksByAuthorSearch` matches creator names where `role = 'author'`, case-insensitive
substring, in the style of the existing library search, scoped to the given media type (the
`work.media_type` column) so a book series cannot pick up a movie. It returns `authorName` so
the form can show which author each result came from when a query like "John" matches several,
and `firstPublicationYear` because the position prefill needs it.

An empty or whitespace-only query returns `[]`, never the whole library. Otherwise landing on
`/series/new` with no query typed would render 805 checkboxes — the exact problem this design
exists to avoid.

Position prefill is computed **in the loader**, not the browser: rank the returned works by
`firstPublicationYear` with nulls last, and hand down `1, 2, 3…` as the default values of the
number inputs.

The create action runs in a transaction: insert the series, insert each `series_work` link
with its position, set the follow status if ticked. Either the whole series exists or none of
it does.

### `app/routes/_app.series_.new.tsx` (new)

Naming matches `_app.series_.$id.tsx`, which opts out of nesting under the series list.

**Route precedence needs a test.** `/series/new` must resolve here and not be captured by
`/series/:id`, whose loader does `Number(params.id)` and would misbehave on `"new"`. Static
segments outrank dynamic ones in React Router's ranking, so this should hold — but it is
exactly the kind of assumption worth pinning.

**Two forms, with the URL as the single source of truth.** HTML forms cannot nest, and both
the author search (GET) and the create (POST) need the series name. So the GET form owns the
name, media type, and author query inputs; searching puts all three in the URL; the POST form
carries them as hidden inputs read back from the loader. This reads as "name your series, pick
its type, find its books by author" → tick → create. Using HTML's `form="..."` attribute to
let one visual input drive both forms was considered and rejected: harder-to-follow markup for
no real gain.

The create form lists each matched work with a checkbox, title, author, year, and a prefilled
position input. Ticking is what includes a work; an unchecked row's position is ignored. A
"Follow this series" checkbox sits at the bottom, checked by default.

A ticked work whose position input has been cleared is stored with a `null` position, not
rejected and not renumbered. `series_work.position` is nullable, and `seriesProgress` already
handles nulls by falling back to publication year (PR #16), so this degrades exactly as an
untouched series does.

### Entry points

- `/series` — a "New series" button beside the existing search form.
- `/add` — a link across to `/series/new`.

One route, two doors.

### Error handling

Re-render the form, rather than throwing, wherever the user can fix the problem:

- Duplicate normalized name → "A series named that already exists", with a link to it.
- Blank name → inline error.

Throw a 400 for malformed input a normal user cannot produce — unknown media type, non-integer
work id or position — matching how `_app.add.tsx:68` and the series detail action already
validate.

Creating a series with **zero** books checked is allowed, not an error. It is the reasonable
fallback when the author search finds nothing.

## Testing

- `tests/series.test.ts` — `createSeries`: the new case; the duplicate-normalized case ("The
  Dungeon Crawler Carl" colliding with "Dungeon Crawler Carl"); same name under a different
  media type staying distinct. `worksByAuthorSearch`: substring and case-insensitive matching,
  media-type scoping, and `authorName` in the result.
- `tests/routes.series-new.test.ts` — loader with and without an author query; position
  prefill ordering with a null year sorting last; the action creating series, links, positions
  and follow together; the duplicate-name error path; zero-works creation; and the route
  precedence check above.
- **Real-corpus acceptance** against a throwaway copy of `data/app.db` (copied, tested,
  deleted — never the original): searching `Dinniman` returns exactly works 779 and 806 with
  positions prefilled 1 and 2 by year, and creating the series makes "next up" work for
  Dungeon Crawler Carl — impossible today.

## Out of scope

- Replacing the ~805-item `<select>` on the series detail page. Separate backlog line, though
  `worksByAuthorSearch` will be directly reusable for it.
- Any provider lookup for series membership — PR #21 established it does not exist.
- Editing an existing series' membership in bulk; the series page already has per-work
  controls, and batch multi-select is its own backlog line.
