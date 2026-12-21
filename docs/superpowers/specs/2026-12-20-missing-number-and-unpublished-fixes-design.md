# Missing number check and Unpublished fixes — design

Date: 2026-12-20. Sources: audit 2026-12-14 item 4 ("missing number" check), PR #105 review (three Unpublished bugs).
Approved scope from the user: missing-number check, the three Unpublished fixes, a roadmap cleanup. The audit's item 3
("also in <series>" on the series page) is dropped: no book is in two series today; it goes to the roadmap's known
limits so it can come back if a misfile ever appears.

## Why

**Missing number.** A followed series numbered 1, 2, 4 has either a book missing from the library or a book with no
number. Tidy's "no position" list catches only the second, and only when the book is in the library. The audit wants a
check for followed series so these gaps surface. Live data today (read-only measure): Jack Reacher #30; Hellblazer #8,
9, 17, 18, 21, 26, 27 (some deliberate: volumes no provider has); Dresden Files Graphic Novels #2; The Losers #3.

**Unpublished.** The release run's "due" path publishes a book as soon as a year is on or before this year, whether the
year is Hardcover's (with no date) or the book's own. So marking a 2026 book Unpublished in December 2026 is undone by
the next release check. Separately, re-marking a published book Unpublished leaves its "Newly published" notice, so it
shows in both Newly published and Waiting. And the release run swallows any error from the Unpublished step silently.

## Goals

- A "Missing number" list in Tidy's Data gaps for followed series, with Ignore.
- Without a Hardcover release date, an Unpublished book publishes only once its year is over.
- Marking a book Unpublished clears any Newly published notice.
- An error from the Unpublished step is logged, and still never fails the run.
- ROADMAP.md: trim done items, record "also in" as a dropped/known limit, move this slice to done.

Non-goals: inline fixes for a missing number (the series page's Hardcover list and Add already cover adding a book;
Set number covers numbering); checks on unfollowed series; changes to "Same number twice".
Anti-goal: a list that's permanent noise. Ignore must quiet a deliberate gap for good, until a new number goes missing.

## Approaches

**Missing number**
- **Chosen: one Tidy row per series**, listing its missing numbers, linking to the series page, with one Ignore that
  covers the numbers missing now. Mirrors "Same number twice". Hellblazer is one row, not seven.
- One row per missing number: finer Ignore, but seven rows for Hellblazer and no gain in fixing.
- Marks on the series page instead of Tidy: the audit asks for Tidy, and Tidy is where gaps are worked.

**Unpublished bug 1** (user chose A)
- **A (chosen): with no Hardcover date, a year publishes only once it's over** (year < this year), whether the year came
  from Hardcover or the book. A Hardcover date on or before today still publishes at once. No book waits forever: its
  year ending publishes it. Manual publish already exists: untick Unpublished on the book's Details and save (no
  notice, since the user did it).
- B: only a Hardcover date publishes. A book Hardcover never dates would wait until changed by hand.
- C: fix only Hardcover's undated year; the book's own year would still undo a fresh flag.

## Design

**Missing number**
- **What counts:** series with an `active` series follow. Only main-group links (`kind` NULL or `main`) with a
  position. A missing number is a whole number from 1 to the largest whole-number position in that group that no
  main-group link holds. Fractional positions (e.g. 2.5) neither create nor fill a gap. A series with no whole-number
  positions has no gaps.
- **Tidy:** a "Missing number" list in Data gaps, one row per series: series name linking to `/series/:id`, then
  "missing #8, 9, 17" (all numbers, ascending), and Ignore. Series ordered by name, case-insensitive.
- **Ignore:** records each number missing now for that series in `gap_ignore` (kind `missing_number`, `series_id` = the
  series, `work_id` = the missing number; the column comment in `schema.ts` says so for this kind). No migration: the
  table has no CHECK on kind; `missing_number` is added to the TypeScript enum in `schema.ts`. Its own ignore function
  (like `ignoreSameNumber`); `GAP_KINDS` and `ignoreGap` stay as they are. A row shows only when at least one of its missing numbers isn't ignored; when shown, it
  lists all its missing numbers (like Same number twice lists every book).
- **Counts** toward the Data gaps count and the Tidy badge, one per shown row, in both places they're summed
  (`tidyCount` in `tidy.server.ts` and the route's `gapCount`).
- Unfollowing or archiving hides the row; ignores stay stored and apply again if re-followed.

**Unpublished**
1. In `checkUnpublished`, the no-date path publishes only when `year < thisYear(now)` (was `<=`). Dated paths unchanged:
   a date on or before today publishes; a later date fills the year and keeps the flag. A Hardcover year without a date
   still updates the stored year when it differs (existing "dated" branch), and keeps the flag.
2. Clearing the notice: the work page's Details save sets `publishedNoticeAt = null` whenever the saved `unpublished`
   is true. `checkUnpublished`'s opening bulk UPDATE (flagging future-year works) also clears `published_notice_at`.
3. The release run's `catch` around `checkUnpublished` logs with `console.error("unpublished check failed:", e)`,
   matching the module's other logs; the run still completes as `done`.

**Roadmap**
- Library maintenance item: remove "add a book no provider can find (manual entry on `/add`)" (done, PR #113).
- Remove the open "Say also in <series>" item; add a Known-limits entry saying it was dropped 2026-12-20 and why.
- Remove the missing-number and three Unpublished bug items; add a done entry for this slice.
- The "cleanup tools" item mentions the missing-number check only indirectly ("checks below"); update it if its text
  would otherwise point at removed items.

## Left to the builder

Query shape for missing numbers (SQL recursive CTE or JS over the main-group positions), exact copy beyond the above,
test fixtures.
