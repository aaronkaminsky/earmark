# Hardcover series 2b, slice 2-2: acting in bulk from the grouped page

This builds on 2b slice 2-1 (`2026-11-11-hardcover-series-2b-slice-2-1-design.md`, PR #75) and its follow-ups (PR #76 Contents dialog, PR #77 Treat as a collection). The behaviour was decided by the user in the 2b design (`2026-11-05-hardcover-series-2b-design.md`, items 5-7 and the "Mark everything up to here" call). The user approved this short design on 2026-11-20.

## Intent

Bringing a matched series up to date today takes one trip to the work page per book. Examples: marking six Dresden books read, or adding a dozen missing short stories. The grouped page already shows what's owned, read and missing. This slice lets the user act on that from the page itself, a row or a whole group at a time. It also adds two quick links to outside lists, which the user uses to check what a series really contains.

## Goals

1. **Change status in place.** Every row backed by one library work gets a status control in its ⋯ menu that saves without leaving the page. The page keeps its scroll position.
2. **Mark read up to here.** In the same menu, this sets every owned book from the top of the row's group down to this row to `read`.
3. **Add all missing as….** Each group heading with at least one missing row offers "Add all N missing as [status]…".
4. **Quick links.** A Wikipedia search for the series name, and a web search for "<series name> reading order". The Hardcover series link already exists in the status line under the title (`app/routes/_app.series_.$id.tsx:412`) and stays as is.

## Non-goals

- Editing rating, notes or read dates from the series page. Those stay on the work page.
- Adding missing books in "Mark read up to here". Missing books above that point are left to "Add all missing as…" (2b design).
- Bulk status changes beyond "up to here", such as "mark whole group" or multi-select checkboxes.
- Any change to unmatched series' list. They keep their old list; only the quick links (below) appear there too.
- Showing a work's collection status on the work page. That is a separate backlog item (`ROADMAP.md`, raised 2026-11-20).

## Anti-goals

- **Silently changing data.** "Mark read up to here" and "Add all missing" each show a confirmation listing exactly which titles will change, and they do nothing else. A single row's status save changes exactly that row, so it needs no confirmation.
- **Network calls on page load.** Quick links are plain links built from the series name, with no fetch. Bulk add uses the cached member list (one `listMembers` call per action, like the existing add), never one request per book.
- **Overwriting the user's record by accident.** "Mark read up to here" never touches `abandoned` or `excluded`, and never touches a book already `read`. "Add all missing" keeps 2a ruling (d): a book that turns out to be already owned keeps its status.

## Constraints

- **The ⋯ menu already holds per-row actions.** One menu is open at a time, and it closes on Escape or a click outside. New controls go inside it.
- **The group heading** is the `<h3>` in `GroupTable` (`app/components/SeriesComparison.tsx`), showing the label and `read/total`. "Add all" goes beside it.
- **Hardcover limits:** 60 requests/min, burst 10. The existing `addSeriesMember` (`app/lib/series-compare.server.ts:131`) re-reads the cached member list per call. Bulk add must read it once and then add every book in one transaction.
- **Status values:** `LIBRARY_STATUSES` (`app/lib/library-status.ts`). A single row's in-place control offers all five. "Add all" offers what the existing Add does (`want_to_read`, `in_progress`, `read`), the same as `compare_add`'s validation.
- **Status writes** use `upsertLibraryEntry` with `statusOverridden: true`, like the work page's `update_status` (`app/routes/_app.works.$id.tsx:182`). A manual status choice is a deliberate override.

## Approaches considered

1. **Chosen: controls in the existing ⋯ menu and group heading, with a confirmation for bulk actions.** This reuses 2-1's structure, and the page stays calm.
2. **A status dropdown visible on every owned row** (the 2b design's first wording). Rejected because 2-1 deliberately moved per-row controls into the menu to declutter, and a dropdown per row brings the clutter back.
3. **Checkbox multi-select with a bulk action bar.** More flexible, but it adds a mode the user didn't ask for. "Up to here" and "all missing" cover the cases the user named.

## Design

### 1. Status in the ⋯ menu

- **Which rows:** `owned` and `assumed` rows, plus each work inside a `duplicate` row's menu (next to its existing `WorkControls`). These are the rows that hold a `LibraryWork`.
- **Not:** `contained` and `typed` rows. Their status is the collection's; you change it on the collection's row.
- **Control:** a labelled select of all five statuses, defaulting to the work's current status, with a Save button. Intent `compare_status` with `workId` and `status`.
- **Server check:** the work must be in this series (`inSeries`). Then upsert the status with `statusOverridden: true`.
- **No read event is recorded.** This matches the work page. An undated event wouldn't move "last read" anyway (2a finding (c)).
- **After saving,** the page revalidates in place (`preventScrollReset`) and the menu closes, as other row actions already do (PR #75).

### 2. Mark read up to here

- **Where:** on the same rows as the status control. It is offered only when at least one owned book from the group's top through this row is not yet read, and not abandoned or excluded.
- **"Up to here":** the rows of this row's group, in the order shown, from the first row through this one, inclusive. Nested rows count where they're shown.
- **What changes:** every distinct work on those rows that is `owned`, `assumed` or `duplicate`, and whose status is `want_to_read`, `in_progress` or has no entry. Each becomes `read`, with `statusOverridden: true`.
- **What doesn't change:**
  - missing, dismissed, contained and typed rows;
  - `read`, `abandoned` and `excluded` works.
  - Contained stories follow their collection: they count as read when the collection is read (slice 1b).
- **Confirmation:** a disclosure in the menu, "Mark read up to here…". It expands to "These N books will be marked read:", lists the titles, and has a Confirm button. This follows the existing `KeepOnly` pattern.
- **The server recomputes the set.** The form sends the anchor row's Hardcover book id (`bookId`) and the group key. The server rebuilds the grouped comparison from the cache, finds the same set, and applies it in one transaction. It doesn't trust a client-sent list of work ids, so a stale page can't change books that are no longer above the anchor. If the recomputed set is empty, it does nothing and returns no error.

### 3. Add all missing as…

- **Where:** in a group heading, shown only when the group has at least one `missing` row. Not for `dismissed`, `contained`, `typed` or hidden rows.
- **Control:** "Add all N missing as [status]…" opens a confirmation that lists the N titles, then [status select] and Add. It works like the Mark read confirmation.
- **Server:** intent `compare_add_all` with the group key and `status`. The server rebuilds the grouped comparison from the cache and takes that group's `missing` rows at this moment. It then calls `listMembers` once and adds each one in a single transaction, with the same per-book logic as `addSeriesMember`:
  - `ingestCandidate`;
  - the `seriesWork` insert;
  - a status only when there was no entry;
  - `recordManualRead`;
  - `markRelease(…, "added")`.

  Refactor: split `addSeriesMember`'s per-book body into a synchronous helper that takes an already-loaded `member`, so both intents share it.
- **The count can drift.** If the server's set differs from what the page showed (e.g. a book was added in another tab), it adds the server's set. The page then revalidates and shows the result.

### 4. Quick links

In the existing status line under the title, after the Hardcover link where there is one: "· Wikipedia · Reading order". Both open in a new tab with `rel="noreferrer"`. The query uses the library series name.

- **Wikipedia:** `https://en.wikipedia.org/w/index.php?search=<encodeURIComponent(name)>`
- **Reading order:** `https://www.google.com/search?q=<encodeURIComponent(name + " reading order")>`, matching the existing web-search links on `/releases` and the work page.

Unmatched series get the two links too. They cost nothing, and the reason to want them (checking what a series contains) applies even more there.

## Testing expectations

The project's dominant defect is tests that can't fail (absence assertions, pre-sorted input). Every rule test needs a positive control, and every ordering test needs out-of-order input. For example:

- "up to here" must include a row positioned above the anchor whose work id sorts after it;
- "skips abandoned" must sit alongside a `want_to_read` row that does change.

For the rule-heavy part, the set-builders for "up to here" and "all missing", run a task-level review against a copy of the real DB. Dresden and Criminal are good cases: nested collections and odd numbering.

## Calls made while writing (not chosen by the user)

- **No read events.** Neither the status save nor "Mark read up to here" records a read event, matching the work page's `update_status`.
- **Group key.** Bulk forms identify the group by its kind and, for a spinoff, its sub-series name (e.g. `spinoff:Khaavren Romances`). Whatever key `groupLabel` already derives from is acceptable.
- **Cold cache.** If a bulk action finds no cached member list, it throws a `CompareError` (shown above the table, like other compare errors) and changes nothing. **The user asked (2026-11-20) that the error say what to do next**, e.g. "Hardcover's list for this series isn't loaded, so nothing was changed. Open Manage series, choose Load Hardcover comparison, then try again." The builder should confirm that button's actual name and location (`compare_load`, `app/routes/_app.series_.$id.tsx:534`) and word the message to match. A test asserts the message names that next step.
- **Quick links on unmatched series too** (see section 4).

## Left to the builder

- Exact wording and styling of the confirmations, within the existing `KeepOnly` / `details` pattern.
- Whether "Mark read up to here" and the status control share one menu section.
- Where the pure set-builder functions live. `app/lib/series-compare.ts` or a new client-safe module both fit, provided UI and server use the same function, so the confirmation list and the applied set agree.
