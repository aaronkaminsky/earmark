# Missing number check and Unpublished fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix three Unpublished bugs and add a "Missing number" data-gap list to Tidy for followed series.

**Architecture:** Unpublished fixes live in `app/lib/unpublished.server.ts`, the work page action and the release run's catch. The missing-number check is a new query plus ignore function in `app/lib/tidy.server.ts`, added to `DataGaps`, rendered as a new `GapList` in `app/routes/_app.tidy.tsx` with its own `ignore_missing_number` intent. Ignores reuse `gap_ignore` (kind `missing_number`, `work_id` = the missing number).

**Tech Stack:** React Router 7, better-sqlite3 + drizzle, vitest.

**Spec:** `docs/superpowers/specs/2026-12-20-missing-number-and-unpublished-fixes-design.md`

## Global Constraints

- No migration. `gap_ignore.kind` gains `"missing_number"` in the TypeScript enum only (`app/db/schema.ts:235`).
- For kind `missing_number`, `gap_ignore.work_id` holds the missing number and `series_id` the series; say so in the table's comment.
- Followed = a `follow` row with `target_type = 'series'` and `status = 'active'`.
- Main group = `series_work.kind IS NULL OR kind = 'main'`.
- No-date publish rule: `year < thisYear(now)` (was `<=`). A Hardcover date on or before today still publishes.
- Log copy: `console.error("unpublished check failed:", e)`.
- UI copy: list title `Missing number`; row text `<Series name>` (link to `/series/:id`) then `missing #8, 9, 17`.
- Run tests with `caffeinate -ims npx vitest run <file>` (host sleep causes spurious failures here).

## Review Focus

1. A series whose highest number is fractional (1, 2, 3.5): the top is the largest whole-number position (2), so nothing is missing (spec: fractional numbers neither create nor fill a gap). Test in Task 2.
2. A series starting at #2 (nothing at 1): 1 is missing. Test in Task 2.
3. A side story (`kind = 'spinoff'`) at the missing number doesn't fill it, and doesn't raise the highest number. Test in Task 2.
4. Ignoring, then a further number going missing: the row returns listing all numbers, including the ignored ones. Test in Task 2.
5. A book published (notice set) and then re-marked Unpublished by a future year from an import, not the form: the notice clears. Test in Task 1.

---

### Task 1: Unpublished fixes

**Files:**
- Modify: `app/lib/unpublished.server.ts` (bulk UPDATE at line ~31, no-date branch at line ~53, doc comment above `checkUnpublished`)
- Modify: `app/routes/_app.works.$id.tsx:101-106` (`edit_work` update)
- Modify: `app/lib/releases.server.ts:315` (catch around `checkUnpublished`)
- Test: `tests/unpublished.test.ts`, `tests/routes.works.test.ts`, `tests/releases-hardcover.test.ts`

**Interfaces:** no signature changes.

- [ ] **Step 1: Update and add tests in `tests/unpublished.test.ts`** (`now` is 2026-12-17)

Change the two existing due-path tests, whose year-2026 expectation is the bug:
- `"a linked book whose own year has arrived, with no Hardcover date, comes back as due"` → rename to `"a linked book whose own year is over, with no Hardcover date, comes back as due"`, use `year: 2025`, expect `{ year: 2025, unpublished: false, noticed: true }`.
- `"an unlinked book whose year has arrived comes back as due; one with a future year stays"` → rename `"an unlinked book whose year is over comes back as due; this year's and a future year's stay"`; books at 2025, 2026, 2027; expect 2025 published+noticed, 2026 and 2027 `unpublished: true, noticed: false` with years unchanged.

Add:
- `"a Hardcover year of this year with no date fills the year but keeps the book Unpublished"`: `book(db, { hardcover: "1" })`, stub `{ releaseDate: null, releaseYear: 2026 }` → `{ year: 2026, unpublished: true, noticed: false }`.
- `"a Hardcover year already over, with no date, publishes the book"`: stub `{ releaseDate: null, releaseYear: 2024 }` → `{ year: 2024, unpublished: false, noticed: true }`.
- `"a book flagged Unpublished with this year's year is not undone by the check"`: `book(db, { year: 2026 })`, `stub({})` → `{ year: 2026, unpublished: true, noticed: false }`.
- `"flagging a future-year book clears an old Newly published notice"`: insert a work with `unpublished: false, firstPublicationYear: 2027, publishedNoticeAt: "2026-01-01T00:00:00Z"`; run check with `stub({})`; expect `{ year: 2027, unpublished: true, noticed: false }`.

- [ ] **Step 2: Add tests to `tests/routes.works.test.ts`** next to the existing `saveDetails` tests

Extend `saveDetails` (or add a sibling helper) so the work can start with `publishedNoticeAt` set, and return `noticed: row.publishedNoticeAt != null`. Tests:
- `"edit_work re-marking a published book Unpublished clears its Newly published notice"`: start noticed, save `("", true)` → `unpublished: true, noticed: false`.
- `"edit_work with Unpublished unticked keeps a Newly published notice"`: start noticed, save `("2001", false)` → `unpublished: false, noticed: true`.

- [ ] **Step 3: Add a test to `tests/releases-hardcover.test.ts`**

`"a release check run logs an error from the Unpublished check and still finishes"`: seed an Unpublished work with a hardcover external id (as the neighbouring test does); make `booksById` a getter that throws, so the throw escapes `checkUnpublished`'s own try: `Object.defineProperty(s, "booksById", { get() { throw new Error("db boom"); } })`. Spy `vi.spyOn(console, "error").mockImplementation(() => {})`. After `runReleaseCheck`, expect the spy called with `"unpublished check failed:"` and an `Error` with message `"db boom"`, and the job_run status `[{ status: "done" }]`. Restore the spy.

- [ ] **Step 4: Run the three files; the new and changed tests fail**

Run: `caffeinate -ims npx vitest run tests/unpublished.test.ts tests/routes.works.test.ts tests/releases-hardcover.test.ts`
Expected: FAIL on the new/changed tests only.

- [ ] **Step 5: Implement**
- `checkUnpublished` no-date branch: `year < thisYear(now)`. Update the doc comment: without a date, a book publishes once its year is over.
- Bulk UPDATE: `SET unpublished = 1, published_notice_at = NULL`.
- `edit_work`: compute `unpublished` once; when true also set `publishedNoticeAt: null`; when false leave `publishedNoticeAt` out of the update.
- `releases.server.ts:315`: `catch (e) { console.error("unpublished check failed:", e); }`; keep the comment that the step never fails the run.

- [ ] **Step 6: Run the three files; all pass**

Same command. Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add app/lib/unpublished.server.ts app/routes/_app.works.\$id.tsx app/lib/releases.server.ts tests/unpublished.test.ts tests/routes.works.test.ts tests/releases-hardcover.test.ts
git commit -m "fix: Unpublished waits for its year to end; re-flagging clears the notice; log check errors"
```

### Task 2: Missing-number query and ignore

**Files:**
- Modify: `app/db/schema.ts:233-235` (enum + comment)
- Modify: `app/lib/tidy.server.ts` (`DataGaps`, `listDataGaps`, new functions, `tidyCount`)
- Test: `tests/tidy.test.ts`

**Interfaces:**
- Produces: `DataGaps["missingNumber"]: { seriesId: number; seriesName: string; numbers: number[] }[]` — numbers ascending; rows ordered by series name, case-insensitive.
- Produces: `export function ignoreMissingNumbers(db: Db, seriesId: number): void` — records each number missing now for that series.

- [ ] **Step 1: Write failing tests in `tests/tidy.test.ts`**

Add a helper `followSeries(db, id)` using `setSeriesFollowStatus(db, id, "active")` (already imported). Use existing `addSeries`, `addWork`, `placeKind`. Tests:
- `"a followed series with 1, 2, 4 is missing 3"` → `listDataGaps(db).missingNumber` equals `[{ seriesId: s, seriesName: "Gappy", numbers: [3] }]`.
- `"an unfollowed or archived series is not checked"`: one series never followed, one followed then `setSeriesFollowStatus(db, id, "archived")`, both 1, 3 → `[]`.
- `"a series starting at 2 is missing 1"`: 2, 3 → `numbers: [1]`.
- `"a fractional number neither fills nor raises the top"`: series "A" at 1, 2.5, 4 → `[2, 3]`; series "B" at 1, 2, 3.5 → no row; series "C" at 1, 2.5 → no row.
- `"a side story doesn't fill a gap or raise the top; no kind counts as main"`: 1 (`null`), 2 (`"spinoff"`), 3 (`"main"`), 5 (`"spinoff"`) → `[2]`.
- `"a series with no numbers has no gap"`: two books at `null` → `[]`.
- `"rows are ordered by series name, ignoring case"`: followed "beta" and "Alpha", each 1, 3 → names `["Alpha", "beta"]`.
- `"ignoring hides the row until a further number goes missing, then lists them all"`: 1, 3 → ignore (covers 2) → `[]`; add a book at 5 → row shows `numbers: [2, 4]`.
- `"filling an ignored number doesn't bring the row back"`: 1, 4 → ignore (2, 3) → add at 2 → `[]`.
- `"tidyCount counts one per series with missing numbers"`: `before = tidyCount(db)`; followed series 1, 4 (missing 2, 3) → `tidyCount(db) === before + 1`.
- Update `"listDataGaps lists the three kinds and nothing else"` to also expect `gaps.missingNumber` toEqual `[]` (follow its `sameNumber` line).

- [ ] **Step 2: Run; new tests fail**

Run: `caffeinate -ims npx vitest run tests/tidy.test.ts`
Expected: FAIL (`missingNumber` undefined / `ignoreMissingNumbers` not exported).

- [ ] **Step 3: Implement**
- `schema.ts`: add `"missing_number"` to the `gap_ignore.kind` enum; extend the comment: "For `missing_number`, work_id holds the missing number."
- `tidy.server.ts`: a private `missingNumbersNow(db, seriesId?)` returning `{ seriesId, seriesName, numbers }[]` (all missing, ignored or not). Query main-group positions of actively followed series, compute in JS: `top = max(Number.isInteger(p) ? p : -inf)`; missing = integers 1..top not in the set of integer positions. Skip series with no missing numbers.
- `listDataGaps`: `missingNumber` = rows where some number has no `gap_ignore` row `(kind 'missing_number', work_id = n, series_id = seriesId)`; keep all numbers in the row.
- `ignoreMissingNumbers`: insert one `gap_ignore` per number from `missingNumbersNow(db, seriesId)`, `onConflictDoNothing`.
- `tidyCount`: add `+ gaps.missingNumber.length`.

- [ ] **Step 4: Run; all pass**

Run: `caffeinate -ims npx vitest run tests/tidy.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/db/schema.ts app/lib/tidy.server.ts tests/tidy.test.ts
git commit -m "feat: missing-number check for followed series"
```

### Task 3: Tidy list, Ignore action, roadmap

**Files:**
- Modify: `app/routes/_app.tidy.tsx` (action, `gapCount` at ~147, new `GapList` after "Same number twice")
- Modify: `ROADMAP.md`
- Test: `tests/routes.tidy.test.ts`

**Interfaces:**
- Consumes: `DataGaps["missingNumber"]`, `ignoreMissingNumbers(db, seriesId)` from Task 2.

- [ ] **Step 1: Write failing tests in `tests/routes.tidy.test.ts`**

Every existing `render({ gaps: {...} })` fixture needs `missingNumber: []` added (typecheck). New tests, modelled on the same-number pair at ~377-405:
- `"the page lists a series' missing numbers with a link to the series and an Ignore"`: render with `missingNumber: [{ seriesId: 31, seriesName: "Hellblazer", numbers: [8, 9, 17] }]`. In the Data gaps section: `<summary...>Missing number\s`; the row has `href="/series/31"` with text `Hellblazer`, contains `missing #8, 9, 17`, `name="intent" value="ignore_missing_number"`, `name="seriesId" value="31"`.
- `"ignore_missing_number hides the row and redirects; a bad series is a 400"`: seed a series with `follow` active (use `setSeriesFollowStatus` from `../app/lib/follows.server`) and books at 1 and 3; assert present in `listDataGaps(db).missingNumber`; post `{ intent: "ignore_missing_number", seriesId }` → 302 to `/tidy`, row gone; post `seriesId: "x"` rejects with status 400.
- `"the Data gaps count includes missing-number rows"`: render with one `missingNumber` row and other gaps empty; the Data gaps heading's count shows 1 (match however the existing count tests assert it — find the existing test for the Data gaps count and mirror it).

- [ ] **Step 2: Run; new tests fail**

Run: `caffeinate -ims npx vitest run tests/routes.tidy.test.ts`
Expected: FAIL on new tests.

- [ ] **Step 3: Implement in `_app.tidy.tsx`**
- Action: `intent === "ignore_missing_number"`: `seriesId = positiveInt(form.get("seriesId"))`; null → `400 "bad series"`; `ignoreMissingNumbers(db, seriesId)`; `redirect("/tidy")`.
- `gapCount`: add `+ gaps.missingNumber.length`.
- `<GapList title="Missing number" count={gaps.missingNumber.length}>` directly after "Same number twice", same row layout: series link (`font-medium ${LINK}`), then ` missing #` + `numbers.join(", ")`, then a POST form with `intent`, `seriesId` and an `Ignore` button (`variant="secondary" size="sm"`, `preventScrollReset`). Key rows by `seriesId`.

- [ ] **Step 4: Run route tests; pass**

Run: `caffeinate -ims npx vitest run tests/routes.tidy.test.ts`
Expected: PASS.

- [ ] **Step 5: Update `ROADMAP.md`**
- Library maintenance bullet: delete "add a book no provider can find (manual entry on `/add`);".
- Delete the open "Say "also in <series> (#N)"" bullet. Add to "Known limits and deliberate choices", as the first bullet: `**No "also in <series>" on the series page's "Not in Hardcover's list" rows** (dropped 2026-12-20). No book was in two series when measured, so it would have shown nothing; add it if a misfile turns up.`
- Delete the open "Missing-number check" bullet, and the three "Unpublished: …" / "The release run's catch around `checkUnpublished`…" bug bullets.
- In the "Hardcover series 2b, slice 3" bullet, nothing points at removed items except "the checks below"; leave as is unless the wording now dangles, in which case change "driven by the checks below" to "driven by Tidy's data-gap checks".
- Add to the top of "Backlog — done": `- 2026-12-20 — **Missing number, Unpublished fixes:** Tidy's data gaps list followed series with a missing number (1, 2, _, 4; main books only), one row per series with an Ignore that holds until another number goes missing; without a Hardcover date an Unpublished book now waits until its year is over; re-marking a book Unpublished clears its Newly published notice; errors in the Unpublished step are logged. Spec \`docs/superpowers/specs/2026-12-20-missing-number-and-unpublished-fixes-design.md\`.`

- [ ] **Step 6: Typecheck and full suite**

Run: `npm run typecheck && caffeinate -ims npx vitest run`
Expected: no tsc errors; all tests pass.

- [ ] **Step 7: Commit**

```bash
git add app/routes/_app.tidy.tsx tests/routes.tidy.test.ts ROADMAP.md
git commit -m "feat: Missing number list in Tidy with Ignore; roadmap"
```
