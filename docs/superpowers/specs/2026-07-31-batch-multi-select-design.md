# Batch multi-select when adding works to a series

Date: 2026-07-31
Motivating example: Pokémon Adventures — 39 books by one author, none of them in a series

## Problem

Adding existing works to a series is strictly one at a time. The "Add a book to this series"
section of `app/routes/_app.series_.$id.tsx:217-250` renders each search result with its own
`Add` button, and each click POSTs a single `add_work` intent.

Worse, that action redirects to `/series/:id` with no query string
(`_app.series_.$id.tsx:101`), so the `?addAuthor=` search term is dropped and the result list
disappears. Adding the second book means retyping the search. The cost is not N clicks, it is
N searches.

Confirmed against a consistent copy of the real database (via `sqlite3 .backup`, queried and
deleted — never the original):

- 820 works, 102 series, and **602 works in no series at all**.
- Authors with 4+ unlinked books, worst first:

  | author                    | unlinked books |
  |---------------------------|----------------|
  | 日下秀憲 (Hidenori Kusaka) | 39             |
  | Jeff Lemire               | 20             |
  | John Scalzi               | 13             |
  | Rick Remender             | 10             |
  | Neil Gaiman               | 8              |

The Kusaka rows are Pokémon Adventures / Omega Ruby & Alpha Sapphire volumes, and series named
`Pokemon Adventures`, `Pokémon XY` and `Pokémon adventures. Diamond and Pearl platinum` already
exist. So the single most valuable cleanup in the corpus is currently 39 add-clicks with 39
retyped searches in between.

## Decisions

**The series page, not the library table.** `worksNotInSeries` (`app/lib/series.server.ts:119`)
already scopes candidates to the series' own `media_type` and excludes works already linked, so
every row it returns is pre-validated for the series in front of you. Multi-select on the home
library table would mean building media-type validation over a mixed selection plus a series
picker from scratch, for a flow that starts further from the goal.

**Checkbox only — the per-row `Add` button goes away.** One way to add a work from this list.
Ticking one box and clicking once is barely more work than today's single click, and two
mechanisms for the same action on the same row is the kind of thing that ages badly.

**Preserve the search across the redirect.** The bulk add redirects to
`/series/:id?addAuthor=…&mergeQ=…`, keeping the result list on screen, via a small `backToSeries`
helper shared by `add_works` and the other POST intents on this page. The two GET forms on this
page already round-trip each other's params as hidden inputs (`:220`, `:255`), so preserving
both is the established convention here. The old single-add `add_work` intent got the same
redirect treatment when this slice shipped, but it was removed in a later fix-up pass once the
per-row `Add` button was gone and nothing could submit it any more — `backToSeries` now exists
solely for `add_works`, `remove_work` and `set_position`.

**All-or-nothing.** Validate every submitted id, then insert, inside one `db.transaction`.
A single bad id rejects the batch with a 400 and writes nothing. Partial application would
leave the user unable to tell what happened without re-reading the list, and since every
candidate comes from `worksNotInSeries`, a failure here means a stale or tampered form rather
than a mistake a user can make.

**No positions in the bulk add.** Consistent with today's single add from this page, which
passes no position. Positions are set afterward in the ordered list above, which already has a
per-work `Set` control (`:194-202`). A per-row position input in the picker was considered and
dropped: it doubles the width of every row to serve the second half of a task that has a
dedicated control ten lines up the page.

**A small amount of client state, and only for conveniences.** The checkboxes are real
`<input type="checkbox" name="workId" value={id}>` inside one POST form, so the feature works
with zero JavaScript. A `useState` set in the route component drives exactly two things: the
live count in the button label, and the select-all toggle. Without hydration the count label
goes static and select-all does nothing; adding still works.

This is a deliberate, bounded exception to how the rest of the app works. Every filter in this
codebase is a server-rendered GET round-trip, and route logic is tested by calling
`loader`/`action` directly because there is no jsdom or testing-library (a standing, deliberate
absence). A GET round-trip cannot express "which boxes are ticked" without putting selection
state in the URL, and the untestable surface here is limited to a number in a label — the
submitted data comes from the checkboxes themselves, which the action tests cover directly.

## Design

### `app/lib/series.server.ts`

```ts
addWorksToSeries(db, seriesId: number, workIds: number[]): void
```

Wraps the existing `addWorkToSeries` in a single transaction. `addWorkToSeries` already does
`onConflictDoNothing` (`:112`), so re-adding a work that slipped into the series in another tab
is a no-op rather than a constraint error. Position is `null` for every row.

Media-type and existence validation stays in the route action's `add_works` branch
(`_app.series_.$id.tsx:86-102`) rather than being duplicated into the helper.

### `app/routes/_app.series_.$id.tsx`

**New `add_works` intent.** Reads `form.getAll("workId")`. Each entry must parse to a positive
integer, or 400. An empty selection redirects back to the series page with the search preserved
and nothing written — clicking a button with nothing ticked is a no-op, not malformed input. Every work is then loaded and checked against the
series' `mediaType`; any miss throws 400 before a single insert runs.

The existing `remove_work` and `set_position` branch (`:75-102`) keeps its shape; `add_works` is
added alongside it because its `form.getAll` handling and batch validation do not fit that
branch's single-`workId` structure. (This branch originally covered `add_work` too, but that
intent was removed once the per-row `Add` button went away and nothing could submit it.)

**Redirect helper.** A small function builds `/series/:id` plus whichever of `addAuthor` and
`mergeQ` were submitted, used by `add_works` and by `remove_work`/`set_position`. The hidden
inputs that carry those two params into the POST form follow the pattern already used by the GET
forms on this page.

**Picker markup.** The result list becomes one POST form:

```
Add a book to this series
[ Kusaka                    ] (Find books)

[x] all
────────────────────────────────────────
[x] Pokémon Omega Ruby Alpha Sapphire, Vol. 1 — 日下秀憲 (2016)
[x] Pokémon Omega Ruby Alpha Sapphire, Vol. 3 — 日下秀憲 (2017)
[ ] Pokemon Adventures Black & White, Vol. 7 — 日下秀憲 (2015)

( Add 2 selected )
```

The select-all checkbox is `checked` when every row is ticked and `indeterminate` when some are.
The submit button reads "Add selected" at zero and "Add N selected" otherwise. It is **not**
disabled at zero: without hydration the count is always zero, so a disabled button would be
permanently dead in the no-JS case. The empty-selection no-op covers the click instead. Each
row's checkbox gets an accessible label naming the work, matching how the position inputs
already do it (`:199`).

Selection state is pruned to the ids currently on screen on every render, not just filtered for
counting. A GET search or a completed add replaces the result list while the component stays
mounted, so without pruning, an id could linger in state after its row leaves the screen and
still be ticked if that same id's row reappears later (e.g. add a work, then remove it from the
series below, then search for it again) — and because it would then be a genuinely rendered
checkbox, it *could* be submitted that way. Dropping ids from state as soon as their row
disappears, rather than only filtering the count, closes that off.

This stays inline in the route rather than becoming a component: it adds roughly twenty lines to
a file that already holds five forms, and `app/components/` currently holds generic primitives
(Badge, Button, Card, Input, Select…), not feature sections.

## Testing

- `tests/routes.series.test.ts` — `add_works` links several works in one call; a batch
  containing a different-media-type work throws 400 and leaves **nothing** inserted (the
  all-or-nothing guarantee, asserted by counting `series_work` rows after); a batch containing
  an unknown work id throws 404; an empty selection redirects without changing anything; a
  non-integer `workId` throws 400; a repeated `workId` in one batch dedupes to a single insert.
  Redirect assertions cover `addAuthor` and `mergeQ` surviving `add_works`.
- `tests/series.test.ts` — `addWorksToSeries` inserts each link, and re-adding an
  already-linked work is a no-op rather than an error.
- `e2e/series-pickers.spec.ts` — search the picker, tick two results, assert the button reads
  "Add 2 selected", then check the select-all box and assert the label updates to the full
  visible count. Submit and assert both books appear in the ordered list, and that the search
  term is still in the box afterward. Select-all is exercised here, since it is the one
  behaviour the unit tests cannot reach.

## Out of scope

- Multi-select on the home library table. If the series-page flow proves insufficient it can be
  revisited; the `add_works` action would be reusable.
- Bulk *remove* from a series. The backlog line is about building a series up, and removal has
  an open undo question of its own (see the undo backlog item).
- Adding or editing a work's author/creator. Moved to the ROADMAP backlog in this slice — the
  comment at `app/lib/series.server.ts:115-118` records why it matters: works with no creator
  row exist in the corpus and there is no UI to give them one.
- The ROADMAP line about bulk-adding books to a series that were never in the original import
  (e.g. searching for all Dragaera books by Steven Brust and adding them). `worksNotInSeries`
  only queries the local `work` table, so a book that was never imported is unreachable from
  this picker regardless of how many boxes it lets you tick; that needs a metadata-provider
  search, not a better checkbox. Stays open as a separate backlog item.
