# Collection Override Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user say a book is or isn't a collection, overriding Hardcover, from a checkbox in the work page's Details.

**Architecture:** `work.treat_as_collection` (boolean, false = follow Hardcover) becomes a nullable `work.is_collection` (null = follow Hardcover, 1 = yes, 0 = no). One effective rule, `work.collection ?? (member.compilation || member.anthology)`, drives the Contents button, contained rows and the series-row toggle. The work page reads Hardcover's answer from cached series lists only.

**Tech Stack:** React Router 7, better-sqlite3 + drizzle, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-collection-override-design.md`

## Global Constraints

- Migration `drizzle/0023_collection_answer.sql` plus a journal entry (idx 23); no snapshot file (repo convention after 0015). It adds `is_collection integer` (nullable), copies `treat_as_collection = 1` to `is_collection = 1`, then drops `treat_as_collection`. Statements separated by `--> statement-breakpoint`.
- Drizzle field: `isCollection: integer("is_collection", { mode: "boolean" })` (nullable, no default). Nothing reads `treat_as_collection` afterwards.
- `LibraryWork.collection` becomes `boolean | null` (null = follow Hardcover).
- Copy, verbatim: checkbox label `Collection of stories`; note `(Hardcover says so)`; reset button `Use Hardcover's answer`; series-row toggle labels stay `Treat as a collection` / `Not a collection`.
- Saving Details writes `is_collection` only when the box differs from the effective answer at load.
- Run tests with `caffeinate -ims npx vitest run`, e2e with `caffeinate -ims npx playwright test`.

## Review Focus

1. Saving Details for another field (e.g. the year) with the box untouched leaves `is_collection` NULL — expected: still follows Hardcover. (Task 3 test.)
2. A work in two matched series, flagged outside main in one and in main in the other — expected: Hardcover's answer is yes. (Task 3 test.)
3. A work with no Hardcover link, or whose series list isn't cached — expected: no note, box shows the stored answer (unticked when NULL), no network call. (Task 3 test.)
4. Merge where the target says no and the source says yes — expected: target keeps no; target NULL takes the source's. (Task 1 test.)
5. A book set to no that has ticked contents — expected: its stories show as ordinary rows again (not "✓ in"), and ticks stay stored so yes brings them back. (Task 1 test.)

---

### Task 1: Tri-state answer and the effective rule

**Files:** Create `drizzle/0023_collection_answer.sql`; Modify `drizzle/meta/_journal.json`, `app/db/schema.ts`, `app/lib/series-compare.ts` (LibraryWork), `app/lib/series-compare.server.ts` (loader select, `setTreatAsCollection`, `saveCollectionContents`), `app/lib/series-contents.ts` (`isCollection`, `tagCollection`), `app/lib/catalog.server.ts` (mergeWorks), `app/lib/collection-contents.server.ts` (`containedBookIds` reads `is_collection = 1`), and every test referencing `treatAsCollection`/`collection: false` (rg them; `collection: false` in a LibraryWork factory becomes `collection: null` where it meant "follow Hardcover"). Test: `tests/series-contents.test.ts`, `tests/catalog.test.ts`, `tests/collection-answer-migration.test.ts`.

**Interfaces — produces:** `isCollection(work: LibraryWork, member: GroupedMember): boolean` = `work.collection ?? (member.compilation || member.anthology)` (exported from `series-contents.ts`); `setTreatAsCollection(db, seriesId, workId, on: boolean)` unchanged signature, now stores explicit yes/no.

- [ ] **Step 1: Failing tests.**
  - `series-contents`: "a book set to not a collection gets no Contents even when Hardcover flags it" — member `compilation: true`, group `stories`, work `collection: false`, with ticked contents → `contentsWork(row)` is null and the ticked missing member stays `kind: "missing"` (not `contained`). Same work with `collection: null` → `contentsWork(row)` returns the work (control).
  - `series-contents`: "a book set to a collection is one without Hardcover's flag" — `compilation: false, anthology: false`, `collection: true` → `contentsWork(row)` returns the work.
  - `catalog` (mergeWorks): target `is_collection = 0`, source `1` → target `0`; target NULL, source `1` → `1`; target NULL, source `0` → `0`.
  - `collection-answer-migration`: on `createTestDb()`, `PRAGMA table_info(work)` has `is_collection` and no `treat_as_collection`; and a raw-SQL check that the migration file contains the backfill `UPDATE work SET is_collection = 1 WHERE treat_as_collection = 1` before the DROP.
- [ ] **Step 2:** Run them; expect failures (column missing / Contents shown).
- [ ] **Step 3:** Implement per the Global Constraints. `saveCollectionContents` sets `isCollection: true` when ticks are saved (as today). `tagCollection` keeps adding the `collection` tag only when `work.collection === true`.
- [ ] **Step 4:** Full vitest + typecheck green.
- [ ] **Step 5:** Commit `feat: a book's collection answer can say no`.

### Task 2: Series-row toggle works both ways

**Files:** Modify `app/components/SeriesComparison.tsx` (`CollectionToggle`), `e2e/series-collection-flag.spec.ts`. Test: `tests/series-comparison.test.ts`.

**Interfaces — consumes:** `isCollection` (Task 1).

- [ ] **Step 1: Failing test** "the collection toggle offers Not a collection on a Hardcover-flagged row": an owned row in group `stories` with member `compilation: true`, work `collection: null` → markup contains `Not a collection` and a hidden `on` value `0`. Control: member `compilation: false`, `collection: null` → `Treat as a collection`, `on` = `1`. Main-group row → no toggle.
- [ ] **Step 2:** Run; expect failure (toggle hidden for compilation rows).
- [ ] **Step 3:** `CollectionToggle` shows for owned/assumed grouped rows outside main regardless of Hardcover's flags; `on` = the effective answer (`isCollection`); label `Not a collection` when on, else `Treat as a collection`; posts `on` = the opposite.
- [ ] **Step 4:** Update `e2e/series-collection-flag.spec.ts` if its assertions assumed the old hiding; add a step that turns a Hardcover-flagged collection off and checks its Contents button disappears, if the fixture has such a row (otherwise say so in the report). Run vitest file + that e2e file.
- [ ] **Step 5:** Commit `feat: Not a collection works on Hardcover-flagged rows`.

### Task 3: Work page checkbox

**Files:** Create `app/lib/collection-answer.server.ts`; Modify `app/routes/_app.works.$id.tsx` (loader, `edit_work`, new intent `reset_collection`, Details form), `ROADMAP.md`. Test: `tests/collection-answer.test.ts`, `tests/routes.works.test.ts`, `tests/work-page-render.test.ts`.

**Interfaces — produces:** `hardcoverSaysCollection(db: Db, source: SeriesSource | null, workId: number): Promise<boolean>` — yes when, in any matched series the work is in, the cached grouping (`listGrouping`/`listMembers` with `cacheOnly: true`, the series' `trackMode` and shown ids, as `loadComparison` does) has one of the work's `hardcover` external ids as a visible member outside the main group with `compilation || anthology`. Null source, no link, nothing cached → false. Never calls the network.

- [ ] **Step 1: Failing tests.**
  - `collection-answer`: flagged member in `stories` → true; same member in `main` → false; work in two series, flagged-outside-main in one and main in the other → true; no hardcover link → false; uncached series (a fixture/source stub returning null under cacheOnly) → false and the stub saw `cacheOnly: true`.
  - `routes.works` (action): `edit_work` with `collection=on` and `collectionWas=1` leaves `is_collection` NULL; `collectionWas=1` and no `collection` → `0`; `collectionWas=0` and `collection=on` → `1`; `edit_work` without either field (an old form) leaves it untouched; `reset_collection` → NULL.
  - `work-page-render`: effective yes from Hardcover with NULL answer → checkbox checked and `(Hardcover says so)` shown, no `Use Hardcover's answer`; answer `0` while Hardcover says yes → unchecked, `Use Hardcover's answer` shown, no note; answer `1` while Hardcover says no → checked, reset shown; NULL and Hardcover no → unchecked, neither shown.
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Loader returns `collectionAnswer: boolean | null` and `hardcoverSaysCollection`. Details form: checkbox `name="collection"` labelled `Collection of stories`, checked = `collectionAnswer ?? hardcoverSaysCollection`, plus hidden `collectionWas` (`1`/`0`) = that same value; the note and reset follow the render rules above. The reset is its own small form (forms can't nest) posting `intent=reset_collection`, styled like the Details form's secondary controls. `edit_work` writes `isCollection` only when `collectionWas` is present and differs from the box.
- [ ] **Step 4:** ROADMAP: done entry `- 2026-12-21 — **Collection override:** a "Collection of stories" checkbox in a book's Details overrides Hardcover's compilation flag either way; the series-row toggle works on Hardcover-flagged rows too. Spec \`docs/superpowers/specs/2026-12-21-collection-override-design.md\`.` and a Known limits line `- Release alerts' contained-story check counts only books marked as collections by hand, not Hardcover-flagged ones.`
- [ ] **Step 5:** Full vitest, typecheck, `caffeinate -ims npx playwright test e2e/work-page.spec.ts e2e/series-collection-flag.spec.ts`.
- [ ] **Step 6:** Commit `feat: Collection of stories checkbox on the work page`.
