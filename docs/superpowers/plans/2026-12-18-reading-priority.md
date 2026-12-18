# Reading Priority Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each library book gets a priority (High, blank, Low, Snoozed) that reshapes Now's Up next. Just-released books move up, series-less books can appear, and priority is settable from Up next and the book page and filterable in the Library.

**Architecture:**
- A `library_entry.priority` column plus a shared `app/lib/priority.ts` holding the values and labels, safe for client code.
- `nextUpWidget` keeps building today's series rows, then merges in High and just-released books and orders the result in four bands: high, new, default, low.
- Now gains a row menu and an in-place "Show all".

**Tech Stack:** React Router 8, Drizzle on better-sqlite3, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-reading-priority-design.md`

## Global Constraints

- Priority values are exactly `high`, `low`, `snoozed`, or null. The labels are exactly `High`, `Low`, `Snoozed`, and blank shows as `Normal` in selects.
- Up next bands, in order: High, then just released, then default, then Low. Snoozed never appears. A book appears once, in its highest band.
- A snoozed series next-book hides that series' row. Up next never skips ahead to a later volume.
- "Just released" means the most specific known date is within the last 90 days and not after today. Dates come from the release tracker (`release.publication_date` of an `added` release whose `match_key` matches the work) or `work.published_notice_at`. With only a year equal to this UTC year, the book counts from January to March. A work with `unpublished = 1` never counts. Only want-to-read books count.
- Done books (`read`, `abandoned`, `excluded`) never appear, whatever their priority.
- `.server` modules are never imported by components. Client code imports labels from `app/lib/priority.ts`.
- Paper palette (gray/orange), AA contrast, dark mode.

## Review Focus

- A High book that is also its series' next book appears once, in High (Task 2 test).
- Setting High on a read book does not bring it back (Task 2 test).
- A snoozed next-book with later unread volumes in its series: there is no row for that series (Task 2 test).
- A release year only, in June of that year: not "just released" (Task 2 test).
- Clearing priority from the Up next menu returns the book to its default place (Task 3 test).

---

### Task 1: Store priority; set it on the book page; filter by it in the Library

**Files:**
- Create: `drizzle/0021_priority.sql`, `app/lib/priority.ts`
- Modify: `drizzle/meta/_journal.json` (idx 21, tag `0021_priority`), `app/db/schema.ts` (`libraryEntry`), `app/lib/catalog.server.ts` (the `upsertLibraryEntry` patch type), `app/routes/_app.works.$id.tsx` (new intent `set_priority`), `app/components/YourCopy.tsx`, `app/lib/search.server.ts` (`searchLibrary` opts and `LibraryRow`), `app/routes/_app.library.tsx`, `app/routes/_app._index.tsx` (`LIBRARY_QUERY_PARAMS` gains `"priority"`)
- Test: `tests/routes.works.test.ts`, `tests/search.test.ts` (or the file that tests `searchLibrary`), `tests/your-copy.test.ts` if one exists, otherwise `tests/work-page-render.test.ts`

**Interfaces:**
- Produces:
  - In `app/lib/priority.ts`: `PRIORITIES = ["high", "low", "snoozed"] as const`, `type Priority`, `isPriority(v: string): v is Priority`, `PRIORITY_LABEL: Record<Priority, string>`.
  - The column `libraryEntry.priority: text("priority", { enum: PRIORITIES })`, nullable.
  - `upsertLibraryEntry` accepts `priority?: Priority | null`.
  - `searchLibrary` opts accept `priority?: string`. `"none"` means null, and anything else matches exactly.
  - `LibraryRow.priority: Priority | null`.

- [ ] **Step 1: Failing tests:**
  - `set_priority stores high, then an empty value clears it`, reading `libraryEntry.priority` back.
  - `set_priority with an unknown value is a 400`.
  - `searchLibrary with priority snoozed returns only snoozed books`.
  - A render of the book page for a book with an entry contains `aria-label="Priority"` with options `Normal`, `High`, `Low`, `Snoozed`, and the current one selected.
- [ ] **Step 2: Run** `npx vitest run tests/routes.works.test.ts tests/search.test.ts tests/work-page-render.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Migration: ``ALTER TABLE `library_entry` ADD `priority` text;``.
  - Action: `set_priority` reads `priority`. `""` means null, and anything else must pass `isPriority`, or it returns `data({ error: "That isn't a priority." }, { status: 400 })` like `set_status`. On success it calls `upsertLibraryEntry(db, id, { priority })` and returns `{ ok: true }`.
  - `YourCopy`: when `entry` exists, add a `priority` fetcher form with a `Select` (`aria-label="Priority"`, `name="priority"`) that submits on change, plus the existing `SaveFeedback`.
  - Library: add a third `Select name="priority"` with options `any priority` (""), `High`, `Low`, `Snoozed`, `Normal` ("none"). Pass it to `searchLibrary`.
- [ ] **Step 4: Run.** Expected: PASS. Then `npm run typecheck`.
- [ ] **Step 5: Commit** `feat: a priority setting on library books, set on the book page, filtered in the Library`.

### Task 2: Up next ordering

**Files:**
- Modify: `app/lib/dashboard.server.ts`
- Create: `app/lib/recent-release.server.ts`
- Test: `tests/dashboard.test.ts`, `tests/recent-release.test.ts` (new)

**Interfaces:**
- Consumes: Task 1's column and `Priority`.
- Produces:
  - `recentReleases(db: Db, workIds: number[], now?: Date): Set<number>`, which returns the want-to-read, non-unpublished works that are "just released" per Global Constraints.
  - `NextUpRow` changes:
    - `seriesId: number | null` and `seriesName: string | null`, both null for a book shown outside a followed series row.
    - New `band: "high" | "new" | "default" | "low"`.
    - New `priority: Priority | null`.
    - `read` and `total` become 0 when `seriesId` is null.
  - `nextUpWidget(db, source, limit)` keeps its signature.

- [ ] **Step 1: Failing tests in `tests/recent-release.test.ts`**, with `now = 2026-06-15T12:00:00Z`:
  - A `published_notice_at` of `2026-05-01` is recent, and `2026-01-01` is not.
  - An added release dated `2026-04-20` with a matching key is recent.
  - A year-only release `2026` is not recent in June, but is with `now = 2026-02-10`.
  - An unpublished work and a read work are never recent.
- [ ] **Step 2: Failing tests in `tests/dashboard.test.ts`**, built with `seedSeries` and follows:
  - `a High book with no series leads Up next, with band high and no series`
  - `a High book that is its series' next book appears once, in high`
  - `a High book that is already read does not appear`
  - `a Low series next-book moves after the default rows`
  - `a snoozed next-book hides its series row; later volumes are not shown`
  - `a just-released standalone want-to-read book appears in band new, after High and before default`
  - `a just-released series book that is not the series' next book does not move up`
  - `the default rows keep today's most-recently-read order`: the existing tests still pass unchanged apart from the new fields.
- [ ] **Step 3: Run** `npx vitest run tests/recent-release.test.ts tests/dashboard.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - `recentReleases` matches releases to works with `matchKey(work.title, firstCreator)` against `release.match_key`.
  - In `nextUpWidget`:
    - Build today's series rows. Read each row's work priority. A row whose work is snoozed is dropped, along with its series.
    - Add rows for High works not already present, of any series or none, skipping done works. Each gets `seriesId`/`seriesName` from its first series if that series is followed, else null.
    - Add rows for `recentReleases` works that are standalone (in no series) and not already present.
    - A series row whose work is in `recentReleases` gets band `new`.
    - Assign bands (high > new > default, and low overrides default and new).
    - Sort by band order. Within high, most recent `library_entry.updated_at` first. Within new, newest date first. Within default and low, today's sortKey.
    - Apply `limit`.
- [ ] **Step 5: Run.** Expected: PASS. Then `npm run typecheck`.
- [ ] **Step 6: Commit** `feat: Up next follows reading priority and moves just-released books up`.

### Task 3: Now page controls, Show all, and the roadmap

**Files:**
- Modify: `app/components/UpNextList.tsx`, `app/routes/_app._index.tsx` (loader returns all rows; new action intent `set_priority`), `ROADMAP.md`
- Test: `tests/routes.index.test.ts` (or whichever file renders Now and posts to its action), `tests/up-next-list.test.ts` if present
- E2E: `e2e/up-next-priority.spec.ts` (new)

**Interfaces:**
- Consumes: Task 2's `NextUpRow` and Task 1's `PRIORITY_LABEL`.
- Produces: the Now action intent `set_priority` (fields `workId`, `priority`, where `""` clears), which redirects to `/` with `preventScrollReset`-friendly behaviour, like `want_series_member`.

- [ ] **Step 1: Failing tests:**
  - `Now's set_priority sets and clears a book's priority`.
  - `UpNextList shows 5 rows and a "Show all 7" button that reveals the rest`. Render with 7 rows; the hidden rows sit in a `<details>` or behind a toggle whose button text is exactly `Show all 7`.
  - `a row with a work has an actions menu labelled "Priority for <title>" offering High, Low, Snooze and Clear`.
  - `a row outside a followed series shows no series link or progress bar`.
  - `a High row shows the hint "High" and a new row shows "New"`.
- [ ] **Step 2: Run** those tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The loader passes every row (not `slice(0, 5)`), and the list shows 5, then a `Show all N` toggle.
  - Rows are keyed by `workId ?? \`s${seriesId}\``.
  - The menu uses the existing `RowMenu` component, with each item a small `Form` posting `set_priority`.
  - Remove the `/series?follow=next` link.
  - `ROADMAP.md`:
    - Keep the user's want-to-read priority note and mark it done by this PR, in the style of neighbouring items.
    - Add backlog items for the PR #105 deferred minors: a year-only Hardcover answer publishes at once; re-flagging keeps the Newly published notice; the release run's catch hides DB errors.
    - Add "Add a book by hand when no source has it (Black Science Vol. 5)".
- [ ] **Step 4: E2E** `up-next-priority.spec.ts`, seeded through the fixture providers: set a book to High from its page, see it first on Now, then Snooze it from the Up next menu and see it gone and listed under the Library filter `priority=snoozed`.
- [ ] **Step 5: Full checks:** `npm test`, `npm run typecheck` and `caffeinate -ims npx playwright test`. Expected: all pass.
- [ ] **Step 6: Commit** `feat: priority controls and Show all on Now's Up next; roadmap follow-ups`.
