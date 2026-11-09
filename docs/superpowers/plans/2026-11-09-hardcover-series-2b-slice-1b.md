# Hardcover series 2b slice 1b Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The user ticks by hand which of a series' books an owned collection contains. Ticked stories count as owned, take the collection's status, and are listed indented under the collection. Hardcover's "Untitled…" placeholders are hidden.

**Architecture:** A new `collection_content` table (collection work id → Hardcover book id) is read on page load. A new pure step, `applyContents`, runs after `groupComparison`. It turns unclaimed rows into a new `contained` row kind, tags owned rows "also in …", moves contained rows under their collection, and re-tallies the groups. `seriesStanding` treats a contained row as its collection. A save action replaces a collection's ticks for one series and marks pending releases as added. The weekly Hardcover sweep skips ticked books. The placeholder rule is one new hide rule at the top of `groupSeries`.

**Tech Stack:** TypeScript, React Router 7 (framework mode), drizzle-orm + better-sqlite3, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-08-hardcover-series-2b-slice-1b-design.md`. Read it before any task.

## Global Constraints

- Placeholder rule: title matches `/^untitled\b/i`; the new `HiddenReason` value is exactly `"placeholder"`.
- Table: `collection_content(collection_work_id integer NOT NULL → work.id ON DELETE CASCADE, hardcover_book_id text NOT NULL, created_at text NOT NULL)`, with primary key `(collection_work_id, hardcover_book_id)`. Generate the migration with `npx drizzle-kit generate --name collection_content`; it must be `0013_*`.
- Done statuses stay `read`, `abandoned` and `excluded` (`DONE` in `series-standing.ts`).
- Copy:
  - row cell: `✓ in <collection title>`, followed by the collection's status badge;
  - tag: `also in <collection title>`;
  - button: `Contents… (<n>)`;
  - checklist prompt: `Which of this series' books does <collection title> contain?`;
  - save button: `Save contents`.
- The "Contents…" button appears only on rows of kind `owned` or `assumed` whose member is grouped and **not** in the main group, and is a compilation or an anthology.
- **Test-writing rules** (1a's lesson: most defects were tests that couldn't fail):
  - every expect-empty or absence test has a positive control in the same test;
  - every ordering test uses out-of-order input;
  - every "picks one of several" test has at least two candidates.
- Long e2e or full-suite runs go through `caffeinate -ims` on AC power.
- Don't commit `.superpowers/`.

## Review Focus

1. **A dismissed story that is then ticked shows as contained, not dismissed.** Containment wins over dismissal. Test in Task 3.
2. **Removing the collection from the series (its work stays in the library) turns its stories back to missing on that page.** Containment needs the collection claimed in this comparison. Test in Task 3.
3. **An unread owned collection holding the stories group's first unread story: "also" names the collection, not the story.** Test in Task 3.
4. **Saving ticks on one series' page must not delete the same collection's ticks for books outside that series' list.** Test in Task 4.
5. **A forged save:** a bookId not in the series' visible list, a workId not in the series, or the collection's own id. It returns 400 and stores nothing. Test in Task 4.

---

### Task 1: Placeholder rule

**Files:**
- Modify: `app/lib/series-groups.ts` (the `HiddenReason` type and the top of `groupSeries`, before rule 2)
- Test: `tests/series-groups.test.ts`

**Interfaces:**
- Produces: `HiddenReason` now includes `"placeholder"`, and `export const PLACEHOLDER = /^untitled\b/i`.

- [ ] **Step 1: Write the failing tests** in `tests/series-groups.test.ts`. Use the file's existing raw-entry helper:
  - `"an Untitled placeholder is hidden as placeholder, before any other rule"`
    - Entries: #1 "Alpha" (100 readers), #2 "Beta" (90), #3 "Untitled" (14 readers, a whole main number), and an unnumbered "Untitled Hill 3 Of 3" (40 readers).
    - Assert `hidden` contains both Untitled titles with reason `"placeholder"`.
    - Assert the main group's titles are exactly `["Alpha", "Beta"]`.
    - Assert no visible member's title starts with "Untitled".
  - `"only a leading Untitled word is a placeholder"`, the positive and negative control:
    - "The Untitled Project" (60 readers, #2.5) and "Untitledness" (60 readers, #2.6) stay visible in the stories group;
    - "untitled" in lower case (#4, 20 readers) is hidden as `"placeholder"`.
- [ ] **Step 2: Run them and confirm they fail.** `npx vitest run tests/series-groups.test.ts`. Expect FAIL: Untitled shows as #3.
- [ ] **Step 3: Implement.** Add `"placeholder"` to `HiddenReason`. Export `PLACEHOLDER`. In `groupSeries`'s rule-2 loop, test `PLACEHOLDER` first: `if (PLACEHOLDER.test(e.title)) hide(e, "placeholder"); else if (BOX_SET…)`.
- [ ] **Step 4: Run the file again, then the full suite.** `npx vitest run`. Everything passes.
- [ ] **Step 5: Commit.** `git commit -m "feat: hide Hardcover's Untitled placeholders"`

### Task 2: Contents table, merge carry-over, delete cascade, release-check skip

**Files:**
- Modify: `app/db/schema.ts` (new `collectionContent` table after `seriesWork`)
- Create: `drizzle/0013_collection_content.sql` and its snapshot and journal entry, via drizzle-kit
- Create: `app/lib/collection-contents.server.ts`
- Modify: `app/lib/catalog.server.ts` (`mergeWorks`, before `db.delete(work)…`; `deleteWork` only if the cascade doesn't cover it, so check its explicit FK-ordered deletes)
- Modify: `app/lib/releases.server.ts` (the Hardcover member loop, around lines 122-130)
- Test: `tests/collection-contents.test.ts` (new), `tests/releases-hardcover.test.ts`

**Interfaces:**
- Produces:
  - `export const collectionContent` (drizzle table): `{ collectionWorkId: number; hardcoverBookId: string; createdAt: string }`.
  - `export type CollectionContents = Readonly<Record<number, readonly string[]>>`, in `app/lib/series-contents.ts`. Create that file in this task with only this type; Task 3 adds the logic.
  - `collectionContents(db: Db, workIds: readonly number[]): CollectionContents`. Every requested id that has rows gets a key, with book ids sorted ascending. Ids without rows are absent.
  - `containedBookIds(db: Db): Set<string>`: every `hardcover_book_id` in the table.

- [ ] **Step 1: Write the failing tests** in `tests/collection-contents.test.ts`. Use `createTestDb`, and seed works with `ingestCandidate`:
  - `"collectionContents returns each requested collection's ticks, sorted"`:
    - Insert W1 → ["HB9", "HB2"] and W2 → ["HB5"]. Query `[W1]`.
    - Expect `{ [W1]: ["HB2", "HB9"] }`. W2 must be absent: the positive control is that W2's rows exist in the table.
  - `"mergeWorks moves the source's ticks to the target, ignoring duplicates"`:
    - Target ticks ["HB1"]; source ticks ["HB1", "HB2"].
    - After `mergeWorks(db, target, source)`, `collectionContents(db, [target])` is `{ [target]: ["HB1", "HB2"] }`, and the source has no rows.
  - `"deleteWork removes the work's ticks and leaves others"`: W1 and W2 both ticked; delete W1; only W2's rows remain.
  - `"containedBookIds lists every ticked book"`: W1 ["HB1"] and W2 ["HB2"] give `new Set(["HB1", "HB2"])`.
- [ ] **Step 2: Write the failing sweep test** in `tests/releases-hardcover.test.ts`. Follow that file's matched-series setup:
  - Name: `"a book ticked in a library collection is not inserted as a release; an unticked sibling is"`.
  - Two missing members, HB-A and HB-B. Add a library work (the collection) and tick HB-A in it.
  - Run the check. Expect a release row for HB-B only.
- [ ] **Step 3: Run them and confirm they fail.** `npx vitest run tests/collection-contents.test.ts tests/releases-hardcover.test.ts`. Expect FAIL on the missing table or export.
- [ ] **Step 4: Add the table to `schema.ts` and generate the migration.** Run `npx drizzle-kit generate --name collection_content` and check that the SQL has `ON DELETE cascade` and the composite primary key.
- [ ] **Step 5: Implement the code.**
  - Write `collection-contents.server.ts`.
  - In `mergeWorks`, carry ticks with `INSERT OR IGNORE … SELECT … WHERE collection_work_id = source`, then delete the source's rows, before the work delete.
  - In the sweep, load `containedBookIds(db)` next to `hardcoverBookIdsInLibrary`, and `continue` for a member in it.
- [ ] **Step 6: Run the touched files, then everything.** `npx vitest run` and `npm run typecheck`. Both pass.
- [ ] **Step 7: Commit.** `git commit -m "feat: collection_content table; merge, delete and the release sweep respect it"`

### Task 3: Contained rows, nesting, tallies and next up (pure)

**Files:**
- Modify: `app/lib/series-groups.ts` (`GroupedMember` gains flags, set in the final `group()` mapper)
- Modify: `app/lib/series-compare.ts` (the `CompareRow` union)
- Modify: `app/lib/series-standing.ts`:
  - export `tally`;
  - `isDone` and `ref` handle `contained`;
  - `GroupedComparison` gains `contents`;
  - `groupComparison` sets `contents: {}`;
  - `asOther` sets the flags.
- Modify: `app/lib/series-contents.ts` (add `applyContents` and `contentsWork`)
- Modify: `app/components/SeriesComparison.tsx`. Only the minimal `case "contained"` in `RowCells`, so typecheck passes: the cell `✓ in {collection}` plus the badge, and an empty actions cell.
- Test: `tests/series-contents.test.ts` (new), `tests/series-standing.test.ts`

**Interfaces:**
- Consumes: `CollectionContents` (Task 2).
- Produces:
  - `GroupedMember` gains `compilation: boolean; anthology: boolean`. In `groupSeries`, from `Entry.compilation` and `Entry.anthology`. In `asOther` (rescued), `compilation: false`, and `anthology: tag === "anthology"`. In `ungrouped()` (`series-compare.server.ts`), both `false`.
  - `CompareRow` gains `{ kind: "contained"; member: SeriesMember; collection: LibraryWork; nested: boolean }`.
  - `GroupedComparison` gains `contents: CollectionContents`.
  - `applyContents(gc: GroupedComparison, contents: CollectionContents): GroupedComparison`. It returns a new comparison, with `contents` set to the argument.
  - `contentsWork(row: CompareRow): LibraryWork | null`: the row's work when the row gets a Contents button (see Global Constraints), else null.

**How `applyContents` works.** This algorithm is pinned, because the signature leaves it open:

1. Collections, in page order: walk `gc.groups` and then their rows. For each row of kind owned, assumed or duplicate, take each work (the duplicate's works too) whose `workId` is in `contents`. Remember each work's row and group.
2. For each row in page order whose kind is missing or dismissed, and whose `member.externalId` is in the ticks of one or more collections from step 1:
   - it becomes `contained`;
   - `collection` is the first of those collections in page order;
   - each other one becomes an `also in <title>` tag on the member.
3. For each owned or assumed row whose member is ticked in collections from step 1, add an `also in <title>` tag for each, de-duplicated.
4. **Nesting.** A contained row is `nested: true` when the collection's row is outside the main group **and** the contained row is outside the main group. A nested row:
   - is removed from its group;
   - is inserted directly after its collection's row (after any earlier-nested siblings), in the collection's group;
   - the siblings are sorted by `groupPosition`, then title;
   - its member's `group`, `groupName` and `groupPosition` stay as they were, so the number still shows.

   Any other contained row stays in place with `nested: false`.
5. Re-tally every group with `tally`. Drop groups left empty.

**`series-standing.ts` changes:**
- `isDone(contained) = isDoneWork(row.collection)`.
- `ref(contained) = { title: row.collection.title, workId: row.collection.workId }`.
- Nothing else changes in `seriesStanding`: walking rows in page order already names the collection.

- [ ] **Step 1: Write the failing tests** in `tests/series-contents.test.ts`. Build `GroupedComparison`s with the `compare()` helper pattern from `tests/series-standing.test.ts`, either on the fixture `GROUP_SERIES_ID` or on a hand-built `SeriesGrouping` with:
  - a stories group of S1 (#1.5), S2 (#2.2) and S3 (#2.4);
  - a collection C (#2.5, `compilation: true`);
  - a second collection D (#3.5, compilation);
  - a main group of M1 and M2.

  Tests:
  - `"a ticked missing story becomes contained by the owned collection; an unticked one stays missing"`. C is owned and read, with ticks [S2]. S2 is `contained` with `collection.workId` = C's. S3 stays `missing`.
  - `"a dismissed story that is ticked is contained, not dismissed"` (Review Focus 1). Give S1 a dismissed release and tick it in C; S1 is `contained`.
  - `"a collection not in this comparison contains nothing"` (Review Focus 2). Ticks exist for a workId that isn't among the comparison's works, and S2 stays `missing`. Positive control: the same ticks on C's workId make S2 `contained`.
  - `"an owned story also in a collection keeps its row and gets an also-in tag"`. S1 is owned as its own work and ticked in C. S1 stays `owned`, with the tag `also in <C title>`.
  - `"two collections: the first in page order takes the story, the other becomes a tag"`. Tick S2 in both C and D, and pass the contents object with D's key **before** C's. S2 is contained by C, with the tag `also in <D title>`.
  - `"nested rows sit directly under their collection, ordered by number"`. Tick [S3, S1] (out of order). The stories group's row titles read `[S2, C, S1, S3, …]`: S1 and S3 come right after C, in number order, `nested: true`. S1 keeps `groupPosition` 1.5.
  - `"a contained main-series member stays in place, not nested"`. Tick M2 in C. M2 is contained, `nested: false`, still second in the main group.
  - `"tallies count contained rows as done only when the collection is done"`. C is read with ticks [S1, S2], so the stories read count is 3 (C, S1, S2). With C as want_to_read, it's 0.
  - `"contentsWork: owned compilation outside main yes; main-group, missing, duplicate, and non-compilation rows no"`. Four rows: one positive and three negatives.
- [ ] **Step 2: Add the failing standing tests** to `tests/series-standing.test.ts`:
  - `"next up never names a contained story; an unread collection is named instead"` (Review Focus 3). The main series is all read. C is owned as want_to_read and holds the first stories-group story. Expect `also.title` to be C's title, with C's workId.
  - `"a contained main member that's next unread names its collection in main"`. M1 is read; M2 is contained in an unread C. Expect `main` to be `{ title: C, workId: C }` and `also` to be null.
- [ ] **Step 3: Run them and confirm they fail.** `npx vitest run tests/series-contents.test.ts tests/series-standing.test.ts`.
- [ ] **Step 4: Implement, as specified above.**
- [ ] **Step 5: Run everything.** `npx vitest run` and `npm run typecheck`. Both pass.
- [ ] **Step 6: Review against real data.** Copy the live DB:
  ```bash
  sqlite3 /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db ".backup /tmp/sb1b-task3.db"
  ```
  Using a `tsx` script in `/tmp`, not committed:
  1. Apply the migrations (`getDb` with `DATABASE_PATH=/tmp/sb1b-task3.db`).
  2. Tick Dresden's real stories, looking up the Hardcover ids by title in the cached Dresden list:
     - Side Jobs (work 430): Restoration of Faith, Vignette, It's My Birthday Too, Heorot, Day Off, Backup, The Warrior, Last Call, Love Hurts, Aftermath;
     - Brief Cases (work 275): A Fistful of Warlocks, AAAA Wizardry, I Was A Teenage Bigfoot, Curses, Even Hand, Bigfoot on Campus, Bombshells, Jury Duty, Day One, Zoo Day.
  3. Run `loadComparison(…, { cacheOnly: true })` for series 58 and 154. Use the Hardcover source; it serves expired cache rows.

  Report:
  - Dresden's stories group read/total before and after;
  - the nested order under each collection;
  - which rows got "also in" tags;
  - Dresden's next up;
  - that Thursday Murder Club's next up isn't "Untitled".
- [ ] **Step 7: Commit.** `git commit -m "feat: contained rows nest under their collection and count as it does"`

### Task 4: Load and save contents (server + route)

**Files:**
- Modify: `app/lib/series-compare.server.ts`:
  - `loadComparison` reads the contents for the series' works and returns `applyContents(...)`;
  - new `saveCollectionContents`.
- Modify: `app/routes/_app.series_.$id.tsx`: a new `compare_contents` branch in the `compare_` block. The form fields are `workId` and repeated `bookId`, read with `form.getAll("bookId")`.
- Test: `tests/series-compare-actions.test.ts`, `tests/routes.series-compare.test.ts`

**Interfaces:**
- Consumes: `collectionContents` (Task 2), `applyContents` (Task 3).
- Produces: `saveCollectionContents(db: Db, source: SeriesSource, seriesId: number, workId: number, bookIds: readonly string[]): Promise<void>`. It throws `CompareError(…, false)` when:
  - the series isn't matched (message as `memberOf`'s, user-facing);
  - the work isn't in the series;
  - a bookId isn't a visible member;
  - a bookId is the collection's own Hardcover link.

  In one transaction it:
  1. deletes the work's rows whose book id is one of this series' visible member ids;
  2. inserts `bookIds`;
  3. if the series is followed, sets every `new` or `seen` release of the follow whose `matchKey` is `matchKey(m.title, m.authors[0])` for a **newly** ticked member to `added`.

- [ ] **Step 1: Write the failing tests** in `tests/series-compare-actions.test.ts`, with that file's stub source and seed:
  - `"saveCollectionContents stores the ticks and loadComparison shows them contained"`. Seed with the "Act One" work as the collection (any work in the series works; the rule needs no compilation flag server-side). Save [HB2] on it. `allRows(await loadComparison(...))` has the HB2 row of kind `contained`, and HB3 stays `missing`.
  - `"saving replaces this series' ticks but keeps ticks for books outside its list"` (Review Focus 4). Insert a row for "HB-OTHER" directly, then save [HB2] and then save [HB3]. The stored rows are exactly `["HB-OTHER", "HB3"]`.
  - `"saving marks the newly ticked members' pending releases added and leaves others"`. Follow the series, with `new` releases for Act Two and Act Three. Save [HB2]: Act Two is `added`, Act Three stays `new`. Then a dismissed release for Act Three, saved with [HB2, HB3], stays `dismissed`: only new or seen rows change.
  - `"an unfollowed series stores ticks and skips the inbox"`. No follow; save succeeds and the rows are stored.
  - `"forged saves are rejected and store nothing"` (Review Focus 5). Three cases: an unknown bookId, a work not in the series, and the collection's own linked id. Each rejects with `CompareError` with `userFacing` false, and the table is empty afterwards.
- [ ] **Step 2: Write the failing route test** in `tests/routes.series-compare.test.ts`, following that file's action-call pattern. POST `intent=compare_contents` with `workId`, `bookId` and `bookId`. It redirects to `/series/:id`, and the rows are stored. A non-integer workId returns 400.
- [ ] **Step 3: Run them and confirm they fail.**
- [ ] **Step 4: Implement.** In the route, reuse `needWork()`. An empty `bookId` list is valid: it clears the series' ticks.
- [ ] **Step 5: Run everything.** `npx vitest run` and `npm run typecheck`. Both pass.
- [ ] **Step 6: Commit.** `git commit -m "feat: load and save a collection's contents"`

### Task 5: The page — Contents… checklist, nested rows, e2e

**Files:**
- Modify: `app/components/SeriesComparison.tsx`
- Modify: `app/providers/fixture.server.ts`: a new reserved series, "Tales Saga"
- Create: `e2e/series-contents.spec.ts`

**Interfaces:**
- Consumes: `contentsWork`, `GroupedComparison.contents`, and the `contained` rows' `nested` (Task 3); the `compare_contents` intent (Task 4).

**UI as mocked up** (spec, "The page as mocked up"):
- **On a row where `contentsWork(row)` is non-null:**
  - a `<details>` whose summary is `Contents… (<n>)`, where n is the length of `compare.contents[workId] ?? []`;
  - inside, a `Form` with `intent=compare_contents`, `workId`, the prompt, and one checkbox per candidate (`name="bookId"`, value = externalId, label `<groupPosition ?? position ?? "—"> <title>`), checked when already ticked;
  - candidates come from every row's member in `compare.groups` except rescued members and the collection's own member, under group headings: outside-main groups first in page order, then the main series inside its own nested `<details>` (collapsed);
  - then the `Save contents` submit button.
- **A `nested` contained row:** the title cell is indented (e.g. `pl-6`), and the number cell still shows its `groupPosition`.
- **Contained rows** show `✓ in <collection title>` plus the badge, and no actions.

- [ ] **Step 1: Add the fixture series.** Reserve "Tales Saga", `TALES_SERIES_ID = "9005"`, `TALES_ISBN = "9780000000349"`, author "Tales Testauthor". Entries:
  - main: Tales One (#1, 100 readers), Tales Two (#2, 90);
  - stories: Tale Alpha (#1.5, 40), Tale Beta (#1.7, 35), Tale Gamma (#2.2, 30);
  - a collection, Tales Collected (#2.5, 50 readers, `compilation: true`, single author);
  - Untitled (#3, 14 readers).

  Wire it into `seriesEntries`, `seriesMatches`, `booksByIsbn` (TALES_ISBN → bookId of Tales Collected) and `searchWorks`/`lookupByIsbn`, like Group Saga. Run `npx vitest run` to confirm no existing fixture test changed.
- [ ] **Step 2: Write the e2e spec** `e2e/series-contents.spec.ts`. Model it on `e2e/series-groups.spec.ts`:
  1. Import Tales Collected (series "Tales Saga ; bk. 2.5").
  2. Open Tales Saga, click Match now, then Load Hardcover comparison.
  3. Assert:
     - "Show 1 hidden", once expanded, contains `Untitled — placeholder`;
     - Tale Gamma's row shows "missing";
     - the Tales Collected row has the summary `Contents… (0)`, and the stories heading count is `1/4` (imports land as read, as Group Dawn does in `series-groups.spec.ts`).
  4. Open it, tick Tale Gamma and Tale Alpha, and click Save contents.
  5. Assert:
     - the row now says `Contents… (2)`;
     - the stories table's row order is Tale Beta, Tales Collected, Tale Alpha, Tale Gamma;
     - Tale Alpha's and Tale Gamma's rows contain `in Tales Collected`;
     - Tale Beta still shows missing;
     - the stories heading count is `3/4`.
- [ ] **Step 3: Run it and confirm it fails.** `caffeinate -ims npx playwright test e2e/series-contents.spec.ts`. Expect FAIL: there's no Contents… button yet.
- [ ] **Step 4: Implement the UI.**
- [ ] **Step 5: Run the e2e file, then the whole e2e suite, unit tests and typecheck.**
  ```bash
  caffeinate -ims npx playwright test
  npx vitest run
  npm run typecheck
  ```
  All pass.
- [ ] **Step 6: Commit.** `git commit -m "feat: Contents… checklist and nested collection rows on the series page"`

### Task 6: Roadmap and README

**Files:**
- Modify: `ROADMAP.md`
- Modify: `README.md`, only if it describes the grouped page: add one sentence on Contents…

- [ ] **Step 1: Update ROADMAP.**
  - Replace the "slice 1b: collection contents" line with a "(Resolved 2026-11-09, 2b slice 1b)" entry, in the style of the 1a entry. It covers:
    - hand-ticked contents;
    - the measurement result (Open Library had Brief Cases only, on another edition; ISFDB is behind Cloudflare);
    - nesting under the collection;
    - placeholders hidden.
  - In the "Parked from slice 1a" line, drop the "Untitled" clause.
  - Add a parked item: "Fill from Open Library: pre-tick a collection's checklist from an Open Library `table_of_contents` when one exists, for review — worth it once the library has more story collections."
- [ ] **Step 2: Commit.** `git commit -m "docs: resolve 2b slice 1b in the roadmap; park Fill from Open Library"`
