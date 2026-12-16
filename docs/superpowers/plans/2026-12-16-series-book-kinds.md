# Kinds of book in a series — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each book's membership of a series carries a kind (main series, side story, short story or novella, other book in this world); the series page, progress, Next up, Tidy and the Series list honour it; Tidy gains a per-book "Not a duplicate".

**Architecture:** A nullable `series_work.kind` column (migration 0019) using the existing group kinds `main | spinoff | stories | other`, plus a `duplicate_dismissal` pair table. A client-safe `app/lib/series-kinds.ts` holds the values and labels. Matched series apply kinds after Hardcover grouping (`applyKinds` in `series-standing.ts`); unmatched series group `seriesProgress`'s works by kind. Merges carry kinds; a reviewed one-off script sets kinds from Hardcover's cached grouping.

**Tech Stack:** React Router 8, Drizzle + better-sqlite3 (raw SQL where the code already uses it), Tailwind 4 Paper palette, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-series-book-kinds-design.md`

## Global Constraints

- Kinds stored as `"main" | "spinoff" | "stories" | "other"`; `NULL` = not set. Unset behaves as main everywhere except Hardcover-grouped placement (unset keeps Hardcover's group).
- UI labels, exactly: `Main series`, `Side story`, `Short story or novella`, `Other book in this world`. Group headings: `Main series`, `Spinoff: <name>` (Hardcover-named) or `Side stories` (no name), `Short stories & novellas`, `Other books in this world`.
- Only a membership whose kind is unset or `main` with no position is a "Series links with no position" gap.
- Setting a kind never changes the position; setting a position never changes the kind.
- Bound SQL parameters only. Paper palette (gray-*, orange-*), WCAG AA light and dark. Same-page forms use `preventScrollReset`.
- Page loads read only the Hardcover cache; no network on load. The one-off script reads only the cache too.
- e2e uses reserved fixture books in `app/providers/fixture.server.ts`; no dependence on other specs' data. Wait for hydration before keyboard or client-only interactions.
- Migration test style: `PRAGMA table_info` column list, like `tests/tidy.test.ts` "migration 0018 creates gap_ignore".

## Review Focus

- **A kind set on a book Hardcover groups elsewhere** must move it, and unsetting must put it back in Hardcover's group (Task 6 tests both directions).
- **A book in two series** keeps independent kinds per series (Task 1 test).
- **Merge collisions**: both memberships exist with different kinds → target's wins; target unset → source's (Task 2). Series-merge undo restores kinds (Task 2).
- **A three-book duplicate group** where one book is marked "Not a duplicate" still shows the other two (Task 3), and a group whose every pair is dismissed is gone.
- **Next up in an unmatched series** where the last-read book is a short story must still pick the next unread main-series book (Task 5).

---

### Task 1: Schema, kinds module, set-kind function

**Files:**
- Create: `drizzle/0019_series_kind.sql`, `app/lib/series-kinds.ts`
- Modify: `drizzle/meta/_journal.json` (entry idx 19, tag `0019_series_kind`, `when` greater than 0018's), `app/db/schema.ts` (`seriesWork.kind`, new `duplicateDismissal`), `app/lib/series.server.ts` (`setSeriesKind`)
- Test: `tests/series-kinds.test.ts` (new)

**Interfaces:**
- Produces: `SERIES_KINDS = ["main", "spinoff", "stories", "other"] as const`; `type SeriesKind`; `isSeriesKind(v: string): v is SeriesKind`; `KIND_LABEL: Record<SeriesKind, string>` (the four UI labels); `KIND_GROUP_LABEL` is not needed (use `groupLabel`).
- Produces: `setSeriesKind(db: Db, seriesId: number, workId: number, kind: SeriesKind | null): void` (updates the existing membership only).
- Produces: table `duplicate_dismissal(work_a integer not null, work_b integer not null, created_at text default now, primary key(work_a, work_b))`, always stored with `work_a < work_b`.

- [ ] **Step 1: Failing tests** — migration adds `kind` to `series_work` (column list `["series_id","work_id","position","kind"]`) and creates `duplicate_dismissal` (`["work_a","work_b","created_at"]`); `setSeriesKind` sets and clears a kind without touching `position`; a work in two series holds two different kinds; `isSeriesKind("stories")` true, `isSeriesKind("novella")` false; `KIND_LABEL.stories === "Short story or novella"`.
- [ ] **Step 2: Run** `npx vitest run tests/series-kinds.test.ts` → FAIL.
- [ ] **Step 3: Implement.** SQL: `ALTER TABLE series_work ADD kind text;` and the `CREATE TABLE`. Schema: `kind: text("kind", { enum: SERIES_KINDS })` (import the tuple from `series-kinds.ts`, which must not import anything server-side).
- [ ] **Step 4: Run** the test → PASS; `npm test`, `npm run typecheck` → green.
- [ ] **Step 5: Commit** `feat: series memberships can carry a kind`.

### Task 2: Merges and deletes carry kinds and dismissals

**Files:**
- Modify: `app/lib/catalog.server.ts` (`mergeWorks`, `deleteWork`), `app/lib/series.server.ts` (`mergeSeries`, `undoLastMerge`)
- Test: `tests/series-kinds.test.ts`

**Interfaces:**
- Consumes: Task 1's column and table.
- The series-merge undo snapshot's `movedWorkIds` JSON entries gain `kind: SeriesKind | null` (older snapshots without it restore `null`).

- [ ] **Step 1: Failing tests:**
  - `mergeWorks`: source in series S with kind `stories`, target not in S → target's new membership has `stories`.
  - `mergeWorks`, both in S: target `other` + source `stories` → `other`; target unset + source `stories` → `stories`.
  - `mergeSeries`: a moved membership keeps its kind; a collision applies the same rule; `undoLastMerge` puts the moved membership back with its kind.
  - Dismissals: after `mergeWorks(db, A, B)` with pair (B, C) dismissed → pair (A, C) dismissed, no (A, A) row; `deleteWork(db, C)` removes every pair holding C.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** in the existing `existing` / `!existing` branches (insert copies `kind`; collision sets `kind` when the target's is null). Dismissals: in `mergeWorks`, re-key the source's pairs to the target with `INSERT OR IGNORE` of `(min, max)` then delete the source's rows; in `deleteWork`, delete rows where either side is the work.
- [ ] **Step 4: Run** → PASS; `npm test`, typecheck → green.
- [ ] **Step 5: Commit** `feat: merges keep series kinds and duplicate dismissals`.

### Task 3: Tidy — gaps respect kinds, "Not a duplicate", "Set kind"

**Files:**
- Modify: `app/lib/tidy.server.ts` (gap query), `app/lib/catalog.server.ts` (`findDuplicateWorkGroups`, new `dismissDuplicate`), `app/routes/_app.tidy.tsx` (two actions, two controls)
- Test: `tests/tidy.test.ts`, `tests/routes.tidy.test.ts`

**Interfaces:**
- Produces: `dismissDuplicate(db: Db, workId: number, otherIds: number[]): void` (one pair per other id, stored `(min, max)`).
- `findDuplicateWorkGroups` drops from each group every work that is dismissed from all other works in its group, then drops groups left with fewer than two works.
- Tidy actions: intent `not_duplicate` (`workId`, `otherIds` comma list) and intent `set_series_kind` (`seriesId`, `workId`, `kind` one of `SERIES_KINDS`; anything else is a 400). Both redirect back to `/tidy`.

- [ ] **Step 1: Failing tests:**
  - Gap list: an unnumbered membership with kind `stories` is absent; `main` and unset are present (positive control in the same db).
  - Duplicates: a 2-book group disappears after `dismissDuplicate(a, [b])`; a 3-book group with `dismissDuplicate(c, [a, b])` still lists `a` and `b`, not `c`; a group stays when only one of its pairs is dismissed and both books still pair with a third.
  - Route: `not_duplicate` and `set_series_kind` redirect to `/tidy` and change the data; `set_series_kind` with `kind=novella` is a 400.
  - Render: each duplicate book has "Not a duplicate" beside "Keep this one"; each "no position" row has a kind `<select>` (aria-label `Kind of <title> in <series>`) with the four `KIND_LABEL` options and a Set button.
- [ ] **Step 2: Run** `npx vitest run tests/tidy.test.ts tests/routes.tidy.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Gap query adds `AND (sw.kind IS NULL OR sw.kind = 'main')`. Controls use `preventScrollReset`; "Not a duplicate" is `variant="secondary"` and visually distinct from "Keep this one".
- [ ] **Step 4: Run** → PASS; `npm test`, typecheck → green.
- [ ] **Step 5: Commit** `feat: Tidy answers "not a duplicate" per book and sets a series kind from a gap`.

### Task 4: Series list badge — "N unread (M total)"

**Files:**
- Modify: `app/lib/series.server.ts` (`listAllSeries`), `app/routes/_app.series.tsx:137-138`
- Test: the existing series-list test file (find with `rg -l listAllSeries tests`), plus its route render test

**Interfaces:**
- `listAllSeries` rows gain `mainUnreadCount` (unfinished where `sw.kind IS NULL OR sw.kind = 'main'`); `unreadCount` keeps meaning all unfinished.

- [ ] **Step 1: Failing tests:** a followed series with 1 unread main and 2 unread `stories` → `mainUnreadCount 1`, `unreadCount 3`; renders `1 unread (3 total)`. A series with only unset/main unread → renders `2 unread` with no "(… total)". A series whose only unread books are stories → renders `0 unread (2 total)`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the extra `count(CASE …)` and the badge text: show when `unreadCount > 0`; text `${mainUnreadCount} unread` plus ` (${unreadCount} total)` when they differ.
- [ ] **Step 4: Run** → PASS; suite and typecheck → green.
- [ ] **Step 5: Commit** `feat: series list counts main-series unread, with the total when it differs`.

### Task 5: Progress and Next up for unmatched series

**Files:**
- Modify: `app/lib/series.server.ts` (`seriesProgress`), `app/lib/dashboard.server.ts:61-68` (unmatched branch)
- Test: the existing `seriesProgress` tests (`rg -l seriesProgress tests`), `tests/dashboard*.test.ts`

**Interfaces:**
- `seriesProgress` works gain `kind: SeriesKind | null`; returns `nextUnreadWorkId` (main-series only, from the last-read *main* book), and `alsoNext: { workId: number; kind: SeriesKind } | null` (set only when no main book is unread: first unread in order spinoff → stories → other, each group ordered position, year, title). Works stay ordered position, year, title within their kind.
- Unmatched Up next: when `nextUnreadWorkId` is null and `alsoNext` exists, push it with `kind: "also"`, `groupName: groupLabel({ kind: alsoNext.kind, name: null })`, and `read/total` of that kind's works; main rows use main-kind `read/total`.

- [ ] **Step 1: Failing tests:** last-read book is a `stories` book → Next up is the next unread main book (out-of-order input: the story has a higher position than the next main); all main read, one unread `other` and one unread `stories` → `alsoNext` is the stories book; Up next row for that series has `kind "also"` and `groupName "Short stories & novellas"`; main `read/total` excludes stories.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; suite, typecheck → green.
- [ ] **Step 5: Commit** `feat: unmatched series progress and Next up follow kinds`.

### Task 6: Matched series — kinds override Hardcover's grouping

**Files:**
- Modify: `app/lib/series-compare.ts` (`LibraryWork.kind`), `app/lib/series-compare.server.ts` (load `sw.kind`), `app/lib/series-standing.ts` (`GroupedRows.unlisted`, `applyKinds`, `groupLabel`, `tally`, `standingRows`)
- Test: `tests/series-standing.test.ts` (or the existing groupComparison test file: `rg -l groupComparison tests`)

**Interfaces:**
- `LibraryWork` gains `kind: SeriesKind | null`.
- `GroupedRows` gains `unlisted: LibraryWork[]` (books not in Hardcover's list, or in it but not a numbered entry, that the user gave a kind).
- `applyKinds(gc: GroupedComparison): GroupedComparison` — pure. For each `owned` / `assumed` row (and rescued strays in Other) whose `work.kind` is set and differs from its group's kind, move it to the group of that kind; a user `spinoff` goes to an unnamed group (`name: null`) placed after Hardcover-named spinoff groups. Extras and inList works with a kind move to that group's `unlisted` and leave `extras` / `inList`. Missing groups are created in order main, spinoffs, stories, other. Re-sort moved rows into the target by position, then year, then title; re-tally.
- `groupLabel({ kind: "spinoff", name: null })` → `"Side stories"`.
- `tally` counts `unlisted` works in `read/total`; `standingRows` considers `unlisted` after a group's rows.
- `loadComparison` calls `applyKinds` last (after `applyContents`).

- [ ] **Step 1: Failing tests** (fixture comparisons, no network): an owned row in Hardcover's main with kind `stories` moves to "Short stories & novellas"; setting it back to null leaves it in main (positive control); a `spinoff`-kind row lands in "Side stories" after an existing "Spinoff: Khaavren"; an extra with kind `other` leaves `extras` and appears in Other's `unlisted`; tallies change accordingly; `standingRows` picks an unlisted unread main book when it's the only unread one.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; suite, typecheck → green.
- [ ] **Step 5: Commit** `feat: a book's kind places it in the series page's groups`.

### Task 7: Series page — set the kind, show unlisted books, group the unmatched list

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` (intent `set_kind`; unmatched Books summary and edit list grouped by kind), `app/components/SeriesComparison.tsx` (Kind form in the owned/assumed row menu, in `WorkList` menus, and on `unlisted` rows rendered inside `GroupTable` with a `not in Hardcover's list` tag)
- Test: `tests/routes.series*.test.ts` (route action + render), source-scan test for `preventScrollReset` like the existing ones

**Interfaces:**
- Consumes: `setSeriesKind`, `KIND_LABEL`, `applyKinds` output, `seriesProgress` kinds.
- Action `set_kind`: `workId`, `kind` (`""` clears; otherwise must be in `SERIES_KINDS`, else 400); redirects back like `set_position`.
- A shared `KindForm({ work, seriesTitle })` component: `<Select name="kind" aria-label="Kind of <title>">` with an empty "Not set" option plus the four labels, and a `Set` button; `preventScrollReset`.

- [ ] **Step 1: Failing tests:** `set_kind` stores and clears; bad kind 400; matched render: the owned row menu has the kind select with the current kind selected; an `unlisted` book renders inside its group with the tag; unmatched render: books appear under group headings in order (Main series first), each edit row has the kind select; the new form carries `preventScrollReset`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; suite, typecheck → green.
- [ ] **Step 5: Commit** `feat: set a book's kind from the series page`.

### Task 8: Book page — number and kind per series

**Files:**
- Modify: `app/routes/_app.works.$id.tsx` (intent `set_series_membership`; Series section edit list), loader's `seriesRows` gains `kind`
- Test: `tests/routes.works.test.ts`, `tests/work-page-render.test.ts`

**Interfaces:**
- Action `set_series_membership`: `seriesId`, `position` (`""` clears), `kind` (`""` clears, else in `SERIES_KINDS`, else 400). One form per series, saving both.
- The read-only Series summary shows a non-main kind after the series link, e.g. `Dungeon Crawler Carl · Side story`.

- [ ] **Step 1: Failing tests:** the action sets both fields and clears both; bad kind 400; render shows one form per series with the current number and kind; the summary shows `· Side story` for a spinoff kind and nothing extra for main/unset.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** (`preventScrollReset` on the form).
- [ ] **Step 4: Run** → PASS; suite, typecheck → green.
- [ ] **Step 5: Commit** `feat: set a book's number and kind per series on its page`.

### Task 9: One-off script — kinds from Hardcover's grouping

**Files:**
- Create: `scripts/set-series-kinds-2026-12.ts`

**Interfaces:**
- Consumes: `loadComparison(db, source, id, { cacheOnly: true })` **before** `applyKinds` matters (only unset memberships are touched, so the override is a no-op for them), `setSeriesKind`.
- Usage: `DATABASE_PATH=… npx tsx scripts/set-series-kinds-2026-12.ts` (dry run) prints one line per proposed change `seriesId workId kind "series" "title" [reason]` and a skipped list (series whose list isn't cached); `--apply --exclude=workId:seriesId,…` applies all but the excluded.
- Rules (spec "My calls"): only memberships with `position IS NULL AND kind IS NULL` in matched/manual series; Hardcover group `stories` → `stories`, `other` → `other`, `spinoff` → `spinoff`, rescued hidden/anthology in Other → `other` with its reason; Hardcover main → no change.

- [ ] **Step 1: Dry run against a backup copy** of `data/app.db` (with `node --env-file-if-exists=.env --import tsx`, `DATABASE_PATH` pointing at the copy). Expected: roughly 72 proposals (≈55 stories, 11 other, 6 spinoff), including Black Science Vol. 6 and Baltimore *The Plague Ships* (to be excluded by the user).
- [ ] **Step 2: Apply on the same copy** with two exclusions; re-run dry run → 0 proposals except excluded ones; Tidy's gap list on the copy drops by the applied count.
- [ ] **Step 3: Commit** `chore: one-off script setting series kinds from Hardcover's grouping`. (Not run on the live library by the agent; the user reviews the list after merge.)

### Task 10: End to end, ROADMAP

**Files:**
- Modify: `app/providers/fixture.server.ts` (reserved fixture: a series with a main book and a side-story book whose title duplicates the main one up to the colon, e.g. "Fixture Saga" and "Fixture Saga: Sidestep, Vol. 1"), `ROADMAP.md`
- Create: `e2e/series-kinds.spec.ts`

- [ ] **Step 1: e2e:** add both fixture books into one series; on Tidy, the pair shows under Possible duplicates; "Not a duplicate" on the side story removes the group; on the series page, set the side story's kind to Side story via its row menu → it appears under "Side stories" and no longer under Tidy's "no position" list.
- [ ] **Step 2: Run** `npx playwright test e2e/series-kinds.spec.ts` → PASS (controller runs the full suite).
- [ ] **Step 3: ROADMAP:** add a Done line dated the merge day; add to `### Features`: "**(Possible) Side series with their own name and numbering** (Crocodile #1, #2 under Dungeon Crawler Carl). Deferred 2026-12-16: just the group for now."
- [ ] **Step 4: Commit** `test: series kinds end to end; roadmap`.
