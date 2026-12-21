# Series page problem panel (slice 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The series page's comparison list shows only number, title and status; rows with a data problem get a muted-gold ▲ that opens a side-by-side Hardcover / Your library panel with fixes; Tidy badges go grey at 0.

**Architecture:** Three small answer tables (Not this book, Keep #, It's fine) loaded into `LibraryWork`. `compareSeries` honours rejections. A pure `series-problems.ts` decides each row's problem. `applyKinds` folds every unpaired book into its group's `unlisted`. The UI gets a `ProblemPanel` component; ⋯ keeps the everyday edits.

**Tech Stack:** React Router 7, better-sqlite3 + drizzle (migrations via `npx drizzle-kit generate`), vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-series-page-problem-panel-design.md`

## Global Constraints

- Triangle: the character `▲`, muted gold (`text-amber-500` / dark `text-amber-400`), text size, a `<button type="button">` with `aria-label="Problem with <row title>"`, `aria-expanded`, and `title="Something here doesn't line up with Hardcover"`.
- Panel copy (meaning fixed; builder may polish wording):
  - numbers: `You have this at #A; Hardcover numbers it #B.`
  - guessed: `Paired by <title|ISBN|number> only, not confirmed.` plus, when the work links to a Hardcover book shown in this comparison's `hidden` list, ` Your book is linked to a different Hardcover record (<title>).`
  - duplicate: `Two books in your library both match this entry. Usually one is a duplicate.`
  - unlisted, not in list: `This book is in your series but not in Hardcover's list for it.`
  - unlisted, in list (`inHardcoverList`): `Hardcover lists this book in the series, but not as one of its numbered entries.`
- Button labels: `Use #B`, `Keep #A`, `Yes, same book`, `Not this book`, `Pair with…` (a select + `Pair` button), `It's fine, keep it`, `Remove from this series`.
- Column headings: `Hardcover`, `Your library` (duplicate: `Your book A`, `Your book B`, … one column per book).
- Hardcover's title in the panel is plain text (no book slug is stored, so no hardcover.app link — ruling). Your book's title links to `/works/:id`, same tab.
- "not in library" replaces "— missing" for a Hardcover entry you don't have.
- Run tests with `caffeinate -ims npx vitest run <file>`; e2e with `caffeinate -ims npx playwright test <file>`.
- No attribution lines in commits; never `--no-verify`.

## Review Focus

1. A work with "Not this book" against entry X must not re-pair with X by ISBN, title, number or fallback, but must still pair with entry Y by title. Test in Task 3.
2. Keep #2 on Book Two, then Hardcover renumbers that entry to 4: the triangle returns and the # column shows Hardcover's 4. Test in Task 4.
3. An unkinded unpaired book now counts in the main group's read/total and can be Next up. Test in Task 4 (and the e2e/standing tests that change).
4. Merging work S into T carries S's answers to T where T has none; deleting a work or series deletes its answers; series merge moves "It's fine" and "Keep #" rows. Test in Task 2.
5. The ⋯ menu on a flagged owned row no longer has "Use N"; the panel does. Test in Task 6.

---

### Task 1: Tidy badges grey at 0

**Files:** Modify `app/routes/_app.tidy.tsx` (`Section`, `GapList`). Test: `tests/routes.tidy.test.ts`.

- [ ] **Step 1: Failing test** `"a Tidy count badge is neutral at 0 and accent above 0"`: render with one duplicate group and every other list empty; assert the "Possible duplicates" heading's badge has the accent tone class and the "Suggested follows" badge the neutral class (read the class names from `app/components/Badge.tsx` `TONE_STYLES`); in Data gaps, a `GapList` with count 0 is neutral and one with count > 0 is accent; "Waiting to be published" stays neutral with a count > 0.
- [ ] **Step 2: Run, see it fail.**
- [ ] **Step 3: Implement**: `Section` badge `tone={count > 0 ? "accent" : "neutral"}`; `GapList` `tone` prop becomes the tone used when count > 0 (default accent), neutral at 0.
- [ ] **Step 4: Run; pass. Commit** `feat: Tidy badges are grey at 0`.

### Task 2: Answer tables and their lifecycle

**Files:** Modify `app/db/schema.ts`; generate `drizzle/0022_*.sql` with `npx drizzle-kit generate --name series_answers`; Create `app/lib/series-answers.server.ts`; Modify `app/lib/catalog.server.ts` (`mergeWorks`, `deleteWork`), `app/lib/series.server.ts` (`mergeSeries`, `deleteSeries`). Test: `tests/series-answers.test.ts`.

**Interfaces — produces:**
- Tables (all `created_at text not null default (datetime('now'))`):
  - `pairing_rejection` (`work_id` int, `hardcover_book_id` text; PK both) — Not this book.
  - `kept_position` (`series_id` int, `work_id` int, `hardcover_book_id` text, `hardcover_position` real; PK (series_id, work_id)) — Keep #.
  - `unlisted_ok` (`series_id` int, `work_id` int; PK both) — It's fine.
- `export function rejectPairing(db: Db, seriesId: number, workId: number, bookId: string): void` — in one transaction: delete the work's `external_id` row(s) provider `hardcover` with value `bookId`; insert `pairing_rejection` (ignore conflict); delete the work's `kept_position` and `unlisted_ok` rows for `seriesId`.
- `export function keepPosition(db: Db, seriesId: number, workId: number, bookId: string, hardcoverPosition: number): void` — upsert.
- `export function markUnlistedOk(db: Db, seriesId: number, workId: number): void` — insert, ignore conflict.
- `export function clearAnswers(db: Db, seriesId: number, workId: number): void` — deletes that work's `kept_position` and `unlisted_ok` rows for the series (used by Pair).
- `export function answersFor(db: Db, seriesId: number, workIds: number[]): { rejected: Map<number, Set<string>>; kept: Map<number, { bookId: string; position: number }>; ok: Set<number> }`.

- [ ] **Step 1: Failing tests** in `tests/series-answers.test.ts` (use `createTestDb()`):
  - `"rejectPairing deletes that link, keeps other links, records the rejection and clears the work's answers in the series"`.
  - `"answersFor returns rejections, kept positions and ok works for the series only"`.
  - `"keepPosition overwrites an earlier keep"`.
  - `"merging works carries the source's answers to the target where it has none, and drops the source's"` (target with its own kept_position keeps its own; source's rejection moves to target).
  - `"deleting a work deletes its answers"`; `"deleting a series deletes its kept positions and ok rows"`.
  - `"merging series moves kept positions and ok rows to the target, the target's own winning"`.
- [ ] **Step 2: Run; fail.**
- [ ] **Step 3: Implement** the tables, migration, functions, and the four lifecycle hooks (follow the `duplicate_dismissal` pattern in `mergeWorks`/`deleteWork` and the `series_member_shown` pattern in `mergeSeries`).
- [ ] **Step 4: Run the file, then `npm run typecheck`; pass. Commit** `feat: answer tables for series pairing problems`.

### Task 3: compareSeries honours Not this book

**Files:** Modify `app/lib/series-compare.ts`, `app/lib/series-compare.server.ts` (`loadComparison`). Test: `tests/series-compare.test.ts`, `tests/series-compare-load.test.ts`.

**Interfaces — produces:** `LibraryWork` gains optional fields (absent = none): `rejected?: readonly string[]`, `kept?: { bookId: string; position: number } | null`, `unlistedOk?: boolean`, `alsoIn?: { seriesId: number; name: string; position: number | null }[]`, `isbn?: string | null`. `loadComparison` fills all five (`answersFor`; `alsoIn` = the work's other `series_work` rows with series names).

- [ ] **Step 1: Failing tests** in `tests/series-compare.test.ts` (use the file's `m`/`w` helpers):
  - `"a rejected entry is never paired by ISBN, title, number or as a fallback, and the work stays free"`: work with `isbnBookId: "B1"`, same title as member B1, position 1, `rejected: ["B1"]` → B1 row `missing`, work in `extras`.
  - `"a work that rejected one entry still pairs with another by title"`: members B1 "Alpha", B2 "Beta"; work "Beta" with `rejected: ["B1"]` → B2 `assumed` via title.
  In `tests/series-compare-load.test.ts`: `"loadComparison fills rejected, kept, unlistedOk and alsoIn"` (seed the tables directly; mirror the file's existing setup).
- [ ] **Step 2: Run; fail.**
- [ ] **Step 3: Implement**: every pairing pass skips a member whose `externalId` is in `work.rejected` (identity: also skip `linkedBookId`/`isbnBookId` when rejected).
- [ ] **Step 4: Run both files; pass. Commit** `feat: Not this book stops re-pairing`.

### Task 4: Problems, kept numbers, and unpaired books in the list

**Files:** Create `app/lib/series-problems.ts`; Modify `app/lib/series-standing.ts` (`rowNumber`, `applyKinds`). Test: `tests/series-problems.test.ts`, `tests/series-standing.test.ts`.

**Interfaces — produces:**
```ts
export type Problem =
  | { kind: "numbers"; yours: number | null; theirs: number }
  | { kind: "guessed"; via: "isbn" | "title" | "position" }
  | { kind: "duplicate" }
  | { kind: "unlisted"; inList: boolean };
export function keptApplies(row: CompareRow): boolean;   // owned/assumed, work.kept matches member.externalId and member.position
export function rowProblem(row: CompareRow): Problem | null;
export function unlistedProblem(work: LibraryWork): Problem | null; // null when work.unlistedOk
```
`rowProblem`: owned with `positionDiffers`, not rescued (`member.rescued`), not `keptApplies` → numbers; assumed → guessed; duplicate → duplicate; anything else → null. Move `isRescued` from `SeriesComparison.tsx` into this module and export it.

- [ ] **Step 1: Failing tests** `tests/series-problems.test.ts`: one test per Problem kind; `"a kept number clears the numbers problem until Hardcover's number changes"` (kept position 3, member position 3 → null; member position 4 → numbers); `"a rescued row is never a numbers problem"`; `"an ok unlisted work has no problem; an inList one says so"`.
  In `tests/series-standing.test.ts`: `"a kept number is the row's number"` (`rowNumber` returns the work's position when `keptApplies`); `"an unpaired book with no kind joins the main group's unlisted and counts toward read/total"` (and `extras`/`inList` come back empty); `"an unpaired book can be Next up"`. Update existing tests that assert unkinded works stay in `extras`/`inList` to the new rule.
- [ ] **Step 2: Run; fail.**
- [ ] **Step 3: Implement**: `rowNumber` checks `keptApplies` before Hardcover's number; `applyKinds` sends unkinded `extras` and `inList` works to `target("main").unlisted` (kinded ones as today) and returns `extras: [], inList: []`.
- [ ] **Step 4: Run both files and the full suite once; fix expectation drift only where a test encodes the old separate-section rule. Commit** `feat: row problems; kept numbers; unpaired books join the list`.

### Task 5: Route intents

**Files:** Modify `app/routes/_app.series_.$id.tsx` (compare_ branch), `app/lib/series-compare.server.ts` (`linkWorkToMember` calls `clearAnswers`; new `keepMemberPosition`). Test: `tests/routes.series-compare.test.ts`.

**Interfaces — consumes** Task 2's functions. **Produces** intents (all need `workId`; 400 on bad input like siblings):
- `compare_reject` + `bookId` → `rejectPairing`.
- `compare_keep_position` → `keepMemberPosition(db, source, seriesId, workId)`: resolves the member the work is linked to exactly as `applyMemberPosition` does, requires it to have a position (else `CompareError`, not user-facing), then `keepPosition`.
- `compare_unlisted_ok` → `markUnlistedOk` (work must be in the series, else 400).
- `compare_pair` / `compare_link` (exist) now also `clearAnswers` for that work.

- [ ] **Step 1: Failing tests** (mirror the file's `seedCompare`/`act`/`load` helpers): one per intent asserting the table row and the loader's resulting comparison (rejected work lands in the main group's unlisted; kept row has no numbers problem via `rowProblem`; ok work's `unlistedProblem` is null), one bad-input 400 each, and `"pairing clears an earlier Keep # and It's fine"`.
- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass. Commit** `feat: Not this book, Keep #, It's fine intents`.

### Task 6: The page — clean rows, triangle, panel

**Files:** Create `app/components/ProblemPanel.tsx`; Modify `app/components/SeriesComparison.tsx`. Test: `tests/series-comparison.test.ts`, e2e `e2e/series-compare.spec.ts`, `e2e/series-declutter.spec.ts`, `e2e/series-contents.spec.ts`.

**Interfaces — consumes:** `rowProblem`, `unlistedProblem`, `keptApplies`, `isRescued` (Task 4); intents (Task 5); existing `PairForm` options (`pairable`), `RemoveForm`, `compare_position`, `compare_link`.

Behaviour:
- `TitleCell`: owned / assumed / duplicate show the member title link only (no grey `· your title`, no `position a → b`, no `⚠`, no `(matched by …)`). Typed rows unchanged.
- `StatusCell`: no `✓` before an owned status; contained/typed rows keep `✓ in <collection>`; missing → `not in library` (grey).
- A flagged row renders `▲` (Global Constraints) in a narrow cell between # and title; clicking toggles a `<tr>` directly below holding `ProblemPanel` (spanning all columns). At most one panel open on the page (state lifted to `SeriesComparison`).
- `ProblemPanel({ problem, row | work, compare, pairable, seriesWorks })`: sentence, then a two-column grid (`sm:grid-cols-2`, stacked on narrow) — Hardcover: title (plain), number, release year; Your library: title (link), number, status badge, ISBN (read-only, `work.isbn` from Task 3), "Paired by" (`your link` / `title (a guess)` / `ISBN (a guess)` / `number (a guess)`), and `Also in <name> #N` lines. Duplicate: one column per work, each with its own Not this book / Pair with….
- Fixes per problem (forms post with `preventScrollReset`):
  - numbers: `Use #B` (`compare_position`), `Keep #A` (`compare_keep_position`), `Pair with…`, `Not this book` (`compare_reject` with the row's member id).
  - guessed: `Yes, same book` (`compare_link`), `Not this book`, `Pair with…`.
  - duplicate: per work `Not this book`, `Pair with…`.
  - unlisted: `Pair with…`, `It's fine, keep it` (`compare_unlisted_ok`), `Remove from this series` (`remove_work`, as `RemoveForm`).
- ⋯ menu: remove `Use N` (owned) and `Link` (assumed); everything else stays. `UnlistedRow` gets the triangle/panel and keeps its ⋯ (number, kind, remove).
- Delete `WorkList` and its two section renders ("Not in Hardcover's list", "In Hardcover's list, not a numbered entry").

- [ ] **Step 1: Failing render tests** in `tests/series-comparison.test.ts` (use its `render` and builders): `"a clean owned row shows no inline diagnostics"` (no `→`, `matched by`, `⚠`, `✓ ` before the status, no grey your-title); `"a flagged row has a Problem button and a numbers panel with Use, Keep, Pair with and Not this book"` (render with the panel open via a test-only `initialOpen` prop or by asserting the closed button and testing `ProblemPanel` directly — builder's choice, but assert the four labels and both column headings); `"a guessed row's panel offers Yes, same book"`; `"an unlisted book is in the main list with a triangle and It's fine"`; `"⋯ on a numbers row no longer offers Use"`; `"a missing entry reads not in library"`; `"the two unpaired-book sections are gone"`. Update the existing tests at lines ~98-99 and ~153/176 that assert `position 9 → 2`, `Use 2 for Main Two` in the menu, and `— missing`.
- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run the file; pass.**
- [ ] **Step 5: e2e**: update `e2e/series-compare.spec.ts` (Use 2 now via the row's Problem button → panel), and `missing` → `not in library` assertions in the three specs. Add one e2e: open a flagged row's panel, click `Keep #…`, the triangle disappears. Run `caffeinate -ims npx playwright test e2e/series-compare.spec.ts e2e/series-declutter.spec.ts e2e/series-contents.spec.ts`; pass.
- [ ] **Step 6: Typecheck + full vitest; commit** `feat: series page shows problems behind a triangle`.

### Task 7: Roadmap

- [ ] In `ROADMAP.md` open Features: add `**Edit a book's ISBN and editions.** The series page's problem panel shows the ISBN read-only; a wrong ISBN can still pair a book with the wrong Hardcover entry (The Losers Book One carried Double Down's, 2026-12-21).` and `**Series problem panel, slice 2: Merge inside the "two books on one entry" panel**, using the work page's merge preview.` Add to the top of done: `- 2026-12-21 — **Series page problem panel:** the comparison list shows number, title and status only; a ▲ on rows that don't line up opens Hardcover vs. your library side by side with fixes (Use #, Keep #, Yes same book, Not this book, Pair with…, It's fine, Remove); books Hardcover doesn't list sit in the list at your number; Tidy badges are grey at 0. Spec \`docs/superpowers/specs/2026-12-21-series-page-problem-panel-design.md\`.`
- [ ] Commit `docs: roadmap for the series problem panel`.
