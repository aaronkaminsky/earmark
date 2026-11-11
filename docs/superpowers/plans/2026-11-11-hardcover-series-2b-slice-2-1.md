# Hardcover series 2b slice 2-1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A calmer series page: one title per row with a ⋯ menu, foldable collections, typed-in collection stories, "Keep only in <collection>", put-back for dismissed and hidden entries, and one "Manage series" panel.

**Architecture:** Two new tables (`collection_story`, `series_member_shown`). `groupSeries` gains a `shown` set threaded through the series source's list options. `applyContents` adds a `typed` comparison row kind. New server functions sit beside the existing ones in `series-compare.server.ts` and a new `collection-stories.server.ts`, behind new `compare_*` intents. The UI work is a rewrite of `SeriesComparison.tsx` around a small `RowMenu` component, plus a `ManageSeries` disclosure in the route.

**Tech Stack:** React Router 7 (framework mode), React 19, Drizzle + better-sqlite3, Tailwind, Vitest (SSR markup tests via `renderToStaticMarkup` + `createRoutesStub`), Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-11-11-hardcover-series-2b-slice-2-1-design.md`. Read it before any task. The plan argues from it and does not repeat its rationale.

## Global Constraints

- Every action available on a row today stays reachable from that row's ⋯ menu, posting the same intent and fields. `preventScrollReset` stays on every form.
- Every new mutating intent starts with `compare_`, so it runs inside the existing `compare_*` try/catch in `app/routes/_app.series_.$id.tsx`. A user-facing failure is a `CompareError(msg, true)`; a forged or invalid input is a `CompareError(msg, false)` (400).
- "Keep only in…" never deletes a work with read events unless `confirmHistory=1` is posted. The server enforces it, with the same message as the work page: "Tick the confirmation to delete read history".
- Put-back never changes any library status.
- Migration number: `0014`. Generate it with drizzle-kit from `app/db/schema.ts` (`npx drizzle-kit generate`), then rename the file to `0014_collection_story_member_shown.sql` and fix `drizzle/meta/_journal.json`'s tag to match. Follow what 0013 did.
- Tests that can fail: every expect-absent assertion has a positive control in the same test, and every ordering test feeds out-of-order input.
- e2e runs with `caffeinate -ims npx playwright test`; check `pmset -g batt` shows AC power first.
- Never write to `/Users/aaronkaminsky/code/did-I-read-that-already/data/app.db`. Real-data checks use a copy: `cp …/data/app.db /tmp/app-copy.db` and `DATABASE_PATH=/tmp/app-copy.db`.

## Review Focus

1. **A put-back hidden member must be actionable.** `memberOf` (Add, Dismiss, Link), `applyMemberPosition` and `saveCollectionContents` read the list through `listMembers`/`listGrouping`. Without `shown`, a put-back book is "not in this series' Hardcover list" and Add fails with a 400. That's pinned in Task 3.
2. **The weekly release check must offer a put-back book.** `releases.server.ts:114` calls `listMembers`. Pinned in Task 3.
3. **A typed story must not leak into Hardcover-only paths.** That means the checklist's candidates, the `pairable` "Same as…" list, the release check, and `addSeriesMember`. The checklist is pinned in Task 8. The rest are excluded by construction: `pairable` takes only missing/dismissed rows, and the release check and `addSeriesMember` read Hardcover's list, where a `typed:` id never appears. Task 6's `compare_add` with `bookId=typed:1` must give a 400; add that test there.
4. **"Keep only in…" on a work that is itself the only holder of the tick.** A collection can't hold itself; the server refuses when no *other* claimed collection holds the work's member. Pinned in Task 5.
5. **Open menus and folds survive revalidation.** Rows are keyed by member id, and fold state lives in `SeriesComparison` state, not in a key that changes after an action. Pinned in Task 10 (e2e: fold, act on another row, still folded).

---

### Task 1: Tables for typed stories and put-back members

**Files:**
- Modify: `app/db/schema.ts` (after `collectionContent`)
- Create: `drizzle/0014_collection_story_member_shown.sql` (+ `drizzle/meta` snapshot/journal from drizzle-kit)
- Modify: `app/lib/catalog.server.ts:159-208` (`mergeWorks`)
- Modify: `app/lib/series.server.ts:56-140` (`mergeSeries`)
- Test: `tests/catalog.test.ts`, `tests/series.test.ts`

**Interfaces:**
- Produces:
  - `collectionStory = sqliteTable("collection_story", { id: integer pk autoincrement, collectionWorkId: integer("collection_work_id") notNull → work.id onDelete cascade, seriesId: integer("series_id") notNull → series.id onDelete cascade, title: text notNull, position: real("position") (nullable), createdAt: text("created_at") notNull })`
  - `seriesMemberShown = sqliteTable("series_member_shown", { seriesId: integer("series_id") notNull → series.id onDelete cascade, hardcoverBookId: text("hardcover_book_id") notNull, createdAt: text("created_at") notNull }, pk (seriesId, hardcoverBookId))`

- [ ] **Step 1: Write failing tests**
  - `catalog.test.ts`: "mergeWorks moves the source's typed stories to the target". Create works A and B and a series S, and insert a `collection_story` for B in S. After `mergeWorks(db, A, B)`, the row has `collectionWorkId === A`, with the same title and position.
  - `catalog.test.ts`: "deleteWork removes the work's typed stories through the cascade". A story for collection A and a story for another collection C exist. After `deleteWork(db, A)`, only C's story remains. That's the positive control.
  - `series.test.ts`: "mergeSeries moves typed stories and put-back members to the target". The source has a story and shown ids `"1"` and `"2"`, and the target already has shown `"2"`. After the merge, the target has the story and shown `{"1","2"}`, with no error on the duplicate, and the source rows are gone.
- [ ] **Step 2:** Run `npx vitest run tests/catalog.test.ts tests/series.test.ts`. Expected: FAIL (the tables don't exist).
- [ ] **Step 3: Add the two tables to the schema and generate migration 0014** (see Global Constraints).
- [ ] **Step 4:** In `mergeWorks`, after the `collection_content` move: `UPDATE collection_story SET collection_work_id = target WHERE collection_work_id = source`. In `mergeSeries`, before `db.delete(series)`: `UPDATE collection_story SET series_id = target WHERE series_id = source`, then `INSERT OR IGNORE INTO series_member_shown … SELECT target, hardcover_book_id, created_at … WHERE series_id = source`, then delete the source's shown rows. Undo merge does not move either back (the same as `followSuppression`). Add a one-line comment saying so.
- [ ] **Step 5:** Run the same tests, then `npm test`. Expected: PASS; the full suite stays at 954+ passing.
- [ ] **Step 6:** Commit with `feat: collection_story and series_member_shown tables`.

### Task 2: `groupSeries` honours put-back members

**Files:**
- Modify: `app/lib/series-groups.ts`
- Modify: `app/providers/types.ts:47-50`, `app/providers/hardcover.server.ts:95-126`, `app/providers/fixture.server.ts:188-210`
- Test: `tests/series-groups.test.ts`

**Interfaces:**
- Produces:
  - `groupSeries(seriesId: string, entries: RawSeriesEntry[], mode: TrackMode, shown: ReadonlySet<string> = new Set()): SeriesGrouping`
  - `GroupedMember` gains `shown?: boolean`: true when the member's id is in `shown`, whatever group it lands in.
  - `export type ListOpts = CacheOpts & { mode?: TrackMode; shown?: ReadonlySet<string> }` in `app/providers/types.ts`, used by both `listMembers` and `listGrouping`. Both providers pass `opts.shown` to `groupSeries`.
  - **The cache must stay keyed by the request, not by `shown`.** `shown` is applied after the cached entries are parsed, as `mode` is today.

- [ ] **Step 1: Write failing tests** in `series-groups.test.ts`, reusing that file's entry builders:
  - "a few-readers story put back joins the stories group". Use entries 1, 2, a story at 1.5 with 3 readers, and a story at 1.7 with 40 readers. With `shown = {"<1.5 id>"}`, both stories are in the `stories` group, in order 1.5 then 1.7, with the 1.5 member having `shown: true`. Without `shown`, 1.5 is in `hidden` with reason `"few readers"` (positive control).
  - "a placeholder, a box set and an adaptation put back are not hidden". Each id in `shown` lands in a visible group, and `hidden` is empty. The same input without `shown` hides all three.
  - "a put-back duplicate stays". Two unnumbered entries share a title, so without `shown` the less-read one is `hidden` as `"duplicate"`. With its id in `shown`, both are in `other`.
  - "a put-back entry that loses its main number goes to Other tagged #N". Use two entries at number 3 (100 and 10 readers) and list the 10-reader one first in the input. With the 10-reader id in `shown`, `main` has the 100-reader one at 3, and `other` has the 10-reader one with tags `["#3"]`. Without `shown`, it is hidden as `"other edition"`.
  - "shown does not change the representative". Use two entries at number 3, with the shown one the most-read. It is the main row, and the other is still hidden as `"other edition"`.
- [ ] **Step 2:** Run `npx vitest run tests/series-groups.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - In rule 2, a shown entry skips the placeholder, box set and adaptation checks and goes straight to `live`.
  - In rule 4, a non-representative shown entry at a whole number goes to a `shownLosers` list, with `#${n}` as its tag. It is not hidden or tagged.
  - In rules 5 and 6, a shown entry skips the few-readers, compilation-other-edition and duplicate checks.
  - `shownLosers` rows are appended to `otherRows`.
  - `group()` sets `shown: true` for ids in `shown`.
- [ ] **Step 4:** Thread `ListOpts` through both providers and the `SeriesSource` interface.
- [ ] **Step 5:** Run `npx vitest run tests/series-groups.test.ts tests/series-groups-source.test.ts`, then `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Real-data review.** Copy the live DB, run a throwaway script that calls `loadComparison` for Dresden (series 58) with `shown` set to every hidden id, and print the groups. Each formerly hidden entry should appear in exactly one group, and no visible row should disappear. Paste the output into the task report. Don't commit the script.
- [ ] **Step 7:** Commit with `feat: groupSeries keeps put-back members visible`.

### Task 3: Put back hidden and dismissed entries (server)

**Files:**
- Create: `app/lib/series-shown.server.ts`
- Modify: `app/lib/series-compare.server.ts` (`loadComparison`, `memberOf`, `applyMemberPosition`, `saveCollectionContents`, new functions)
- Modify: `app/lib/releases.server.ts:114`
- Modify: `app/lib/series-standing.ts`: `GroupedComparison.hidden` becomes `{ bookId: string; title: string; reason: HiddenReason }[]`
- Test: `tests/series-compare-actions.test.ts`, `tests/series-compare-load.test.ts`, `tests/releases-hardcover.test.ts`

**Interfaces:**
- Consumes: `ListOpts.shown` (Task 2), `seriesMemberShown` (Task 1).
- Produces:
  - `shownBookIds(db: Db, seriesId: number): Set<string>` in `series-shown.server.ts`
  - `showSeriesMember(db, source, seriesId, bookId): Promise<void>`: throws `CompareError(…, false)` unless `bookId` is in the series' current `grouping.hidden`. Inserts with `onConflictDoNothing`.
  - `unshowSeriesMember(db, seriesId, bookId): void`: deletes the row. If there was no row, throws `CompareError("That book was not put back.", false)`.
  - `undismissSeriesMember(db, source, seriesId, bookId): Promise<void>`: requires a follow and a member of the list (`memberOf`). Updates the release `state` from `dismissed` to `seen` where `followId` and `matchKey` match and `state = 'dismissed'`. If no row changed, throws `CompareError("That book is not dismissed.", false)`.
  - Every `listMembers`/`listGrouping` call in `series-compare.server.ts` and `releases.server.ts` passes `shown: shownBookIds(db, s.id)`.

- [ ] **Step 1: Write failing tests.** Use the existing fixture/fake source pattern in these files.
  - `series-compare-actions.test.ts`:
    - "a put-back hidden member can be added". `showSeriesMember` for a few-readers id, then `addSeriesMember` for it, resolves and creates a work. Before `showSeriesMember`, the same `addSeriesMember` rejects (positive control).
    - "showSeriesMember refuses a visible member".
    - "unshowSeriesMember hides it again". After it, `loadComparison`'s `hidden` contains the id again.
    - "undismiss returns a dismissed member to missing with release state seen". Dismiss, then undismiss: the release is `seen`, and the comparison row's kind is `missing`.
    - "undismiss refuses a member that is not dismissed".
  - `series-compare-load.test.ts`: "hidden entries carry their book id".
  - `releases-hardcover.test.ts`: "a put-back few-readers member is offered by the release check". Run the check with and without the shown row: with it, a release for that member is inserted; without it, none is.
- [ ] **Step 2:** Run the three files with `npx vitest run`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement the functions above, add `bookId` to `groupComparison`'s hidden entries (`h.member.externalId`), and pass `shown` at every call site.
- [ ] **Step 4:** Run the same command, then `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: put back hidden and dismissed series members`.

### Task 4: Typed-in collection stories (data and comparison)

**Files:**
- Create: `app/lib/collection-stories.server.ts`
- Modify: `app/lib/series-compare.ts` (`CompareRow`), `app/lib/series-contents.ts` (`applyContents`), `app/lib/series-standing.ts` (`isDone`, `ref`), `app/lib/series-compare.server.ts` (`loadComparison`)
- Test: `tests/series-contents.test.ts`, `tests/collection-stories.test.ts` (new), `tests/series-standing.test.ts`

**Interfaces:**
- Consumes: `collectionStory` (Task 1).
- Produces:
  - `export type CollectionStory = { id: number; title: string; position: number | null }`
  - `export type CollectionStories = Readonly<Record<number, readonly CollectionStory[]>>`, keyed by collection workId, in `series-contents.ts`
  - `CompareRow` gains `| { kind: "typed"; member: SeriesMember; collection: LibraryWork; story: CollectionStory }`. `member` is synthetic: `externalId: "typed:<id>"`, `title`, `position: null`, `authors: []`, `releaseDate: null`, `releaseYear: null`. As a `GroupedMember` it has `group` (the collection's group), `groupPosition: story.position`, and `tags: []`.
  - `applyContents(gc, contents, stories: CollectionStories = {})`: typed rows nest after the collection's contained rows, sorted together by groupPosition then title, with nulls last. They only appear for a collection that is a claimed row outside the main group.
  - `isDone` for `typed` is the collection's done; `ref` for `typed` is the collection.
  - `GroupedComparison` gains `stories: CollectionStories`.
  - In `collection-stories.server.ts`:
    - `collectionStories(db, seriesId: number, workIds: readonly number[]): CollectionStories`
    - `saveCollectionStories(db, seriesId: number, workId: number, change: { remove: number[]; add: { title: string; position: number | null } | null }): void`. The added title is trimmed; blank adds nothing; a case-insensitive duplicate of this collection+series's stories adds nothing. Removal ids must belong to this collection and series, else `CompareError(…, false)`.
    - `removeCollectionStory(db, seriesId: number, storyId: number): void`. The story must belong to the series.

- [ ] **Step 1: Write failing tests.**
  - `series-contents.test.ts`:
    - "a typed story nests under its collection and counts". Use the stories group: a read collection C with ticked member T at 2.2, plus a typed story "Something Borrowed" with position 1.1, and a typed story "Zeta" with no position. Feed the typed stories in the order Zeta, Something Borrowed. Rows: `C`, `Something Borrowed` (typed), `T` (contained), `Zeta` (typed). read/total goes up by 2 versus the same input without stories.
    - "typed stories of a collection in the main group are not shown or counted". Positive control: the same collection outside main shows them.
    - "a typed story of an unread collection is not done".
  - `series-standing.test.ts`: "next up never names a typed story". The first unread outside main is a typed row of an unread collection, so `also.title` is the collection's title.
  - `collection-stories.test.ts`:
    - save adds one story, trims it, and skips blanks;
    - a duplicate title in a different case is not added twice;
    - removal of another collection's story throws;
    - `removeCollectionStory` refuses a story of another series;
    - `collectionStories` returns only the requested series' stories (positive control: the other series has a story).
- [ ] **Step 2:** Run the three files with `npx vitest run`. Expected: FAIL.
- [ ] **Step 3:** Implement the above, and load `collectionStories(db, seriesId, works.map(w => w.workId))` in `loadComparison`, passing it to `applyContents`.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS. Fix any exhaustive `switch` on `row.kind` that the new kind breaks; `RowCells` gets a temporary `typed` case rendering `✓ in <collection>`, which Task 7 replaces.
- [ ] **Step 5:** Commit with `feat: typed-in stories in a collection`.

### Task 5: Keep only in <collection> (server)

**Files:**
- Modify: `app/lib/series-contents.ts`, `app/lib/series-compare.server.ts`
- Test: `tests/series-contents.test.ts`, `tests/series-compare-actions.test.ts`

**Interfaces:**
- Consumes: `deleteWork` (`catalog.server.ts`), `workSnapshot` (`work-maintenance.server.ts`, its `eventCount`), `loadComparison`.
- Produces:
  - `holdingCollections(gc: GroupedComparison, row: CompareRow): LibraryWork[]` in `series-contents.ts`. For an owned or assumed row, these are the claimed collection works (outside the row's own work) whose `gc.contents` include `row.member.externalId`, in page order. Otherwise it returns `[]`.
  - `keepOnlyInCollection(db, source, seriesId: number, workId: number, confirmHistory: boolean): Promise<void>`. It loads the comparison with `cacheOnly: false` and finds the owned or assumed row whose `work.workId === workId`. If there's no such row, or `holdingCollections` is empty, it throws `CompareError("That book is not in a collection here.", false)`. If `eventCount > 0 && !confirmHistory`, it throws `CompareError("Tick the confirmation to delete read history", true)`. Otherwise it calls `deleteWork`.

- [ ] **Step 1: Write failing tests.**
  - `series-contents.test.ts`:
    - "holdingCollections names the other collections that hold the row's member, in page order". Use two collections, both holding the member, in reverse id order, plus a third that doesn't hold it.
    - "holdingCollections excludes the row's own work".
  - `series-compare-actions.test.ts`:
    - "keep only deletes the separate work and the story becomes contained". Use an owned story S (want_to_read, no events) ticked in a claimed read collection C. After the action, S's work is gone and the row for S's member is `contained`, `nested`, under C.
    - "keep only refuses without confirmation when the work has read events". The work still exists. Then, with `confirmHistory: true`, it is deleted.
    - "keep only refuses when no other collection holds it".
- [ ] **Step 2:** Run both files with `npx vitest run`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: keep a story only in its collection`.

### Task 6: Route intents

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx:252-296`
- Test: `tests/routes.series-compare.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 4 and 5.
- Produces these intents and fields:
  - `compare_show {bookId}`
  - `compare_unshow {bookId}`
  - `compare_undismiss {bookId}`
  - `compare_story_remove {storyId}`
  - `compare_keep_in_collection {workId, confirmHistory: "1"?}`
  - `compare_contents` additionally reads `storyRemove` (repeated story ids), `storyTitle` and `storyPosition` (blank means null; non-finite gives a 400). It calls `saveCollectionStories` after `saveCollectionContents`. Before the save, it requires `workId` to be in the series (as today).

- [ ] **Step 1: Write failing tests** in `routes.series-compare.test.ts`, following its existing action-call pattern. One test per intent covers the success redirect and the effect in the DB. Also:
  - `compare_story_remove` with a non-integer id gives a 400;
  - `compare_contents` with `storyPosition=abc` gives a 400, and with a blank `storyTitle` adds nothing;
  - `compare_add` with `bookId=typed:1` gives a 400;
  - `compare_keep_in_collection` without confirmation on a work with events redirects with `compareError=Tick%20the%20confirmation…`, and the work still exists.
- [ ] **Step 2:** Run `npx vitest run tests/routes.series-compare.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: series page intents for put-back, typed stories and keep only`.

### Task 7: One title per row, the ⋯ menu, compact rows

**Files:**
- Create: `app/components/RowMenu.tsx`
- Modify: `app/components/SeriesComparison.tsx`
- Test: `tests/series-comparison.test.ts`, `tests/row-menu.test.tsx` (new, only if a client behaviour is testable without a DOM; otherwise leave it to e2e)
- Modify e2e: `e2e/series-compare.spec.ts`, `e2e/series-groups.spec.ts`, `e2e/series-contents.spec.ts`, `e2e/releases-groups.spec.ts`, `e2e/hardcover.spec.ts`, wherever they click a row control that is now inside a menu

**Interfaces:**
- Produces:
  - `RowMenu({ label, children }: { label: string; children: ReactNode })`. It renders `<details data-row-menu>` with `<summary aria-label={label}>⋯</summary>` and an absolutely positioned panel.
    - In a `useEffect`: opening one closes any other `details[data-row-menu][open]`; Escape closes it; a pointerdown outside closes it.
    - The label is `Actions for <title>`.
  - The row layout is four cells: `#` (groupPosition), title, status, menu.
    - The `<thead>` keeps only `#` and three `sr-only` headings.
    - Cells use `py-1`.
- Content rules (spec "Rows in detail"):
  - The title links to `/works/:id` for owned and assumed rows (the first work for duplicates).
  - "· <work title>" in grey shows when it differs case-insensitively after trimming.
  - The status cell shows the badge, "— missing", or "✓ in <collection>".
  - The menu items follow the spec's table, with the same forms and aria-labels as today: `Add <title>`, `Dismiss <title>`, `Link <title>`, `Use N for <title>`, `Position of <title>`, `Set position of <title>`, `Remove <title> from series`.
  - **Contents…** is a `<details>` in the menu whose checklist renders in a full-width `<tr>` after the row, keyed `${externalId}:contents`.
  - Nested rows (contained or typed with `nested`) render inside a left rule: `border-l-2 border-orange-300 pl-2` on the title cell. Nested contained rows show no menu.

- [ ] **Step 1: Update and add SSR tests** in `series-comparison.test.ts`:
  - Fix the exact-class assertion at line 84 to the new cell class.
  - "an owned row shows one title, linked to its work, with no second title when they match". Positive control: a differing work title shows "· Small favor".
  - "row actions live in the row menu". Every existing aria-label still appears exactly once per row, and inside `data-row-menu` (assert via a regex on the `<details data-row-menu` … `</details>` slice).
  - "a missing row has no link". Positive control: an owned row in the same render has one.
  - "a nested contained row has no menu, an owned row in the same group does".
- [ ] **Step 2:** Run `npx vitest run tests/series-comparison.test.ts`. Expected: the new and changed tests FAIL.
- [ ] **Step 3:** Implement `RowMenu` and the new row rendering. Keep `WorkList` (extras / inList) as is, except that its buttons move into a `RowMenu` too.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Update the e2e specs** so that each click on a row control first opens that row's menu: `row.getByRole("button"…)` becomes `row.getByLabel("Actions for X").click()` followed by the control. Run `caffeinate -ims npx playwright test`. Expected: all specs pass.
- [ ] **Step 6:** Commit with `feat: one title and a menu per series row`.

### Task 8: Folds and put-back lists in the UI

**Files:**
- Modify: `app/components/SeriesComparison.tsx`
- Test: `tests/series-comparison.test.ts`

**Interfaces:**
- Consumes: the intents from Task 6, `holdingCollections` (Task 5), and `GroupedComparison.stories` / `hidden[].bookId` (Tasks 3 and 4).
- Produces these UI pieces:
  - **Collection fold:** a collection row with nested rows shows a button `▾ N stories` / `▸ N stories`, with `aria-expanded` and `aria-controls`. State is `useState<ReadonlySet<number>>` of folded collection work ids in `SeriesComparison`. Folded rows aren't rendered.
  - **Dismissed rows** are removed from the group tables and listed in `<details>` "Show N dismissed" after the groups. Each entry shows its number, title and group label, with a form `compare_undismiss`, button "Put back", and aria-label `Put back <title>`.
  - **Hidden list:** each entry has a form `compare_show`, button "Put back", and aria-label `Put back <title>`.
  - **Hide again:** a row whose member has `shown: true` gets a menu item, form `compare_unshow`, with aria-label `Hide <title> again`.
  - **Typed rows:** title, "· not in Hardcover's list", and the collection's status. Their menu holds `compare_story_remove`, with aria-label `Remove <title> from <collection>`.
  - **The checklist** gains a "Stories not in Hardcover's list" fieldset. Each saved typed story has a checkbox `storyRemove` (label `Remove <title>`). One empty row has `storyTitle` (aria-label `New story title`) and `storyPosition` (aria-label `New story number`). Typed rows never appear as tick candidates.
  - **Keep only in <collection>…** is a menu item, one per `holdingCollections` entry. It's a `<details>` with a confirm form `compare_keep_in_collection`, showing:
    - the text "Remove <title> as a separate book? It will stay listed under <collection>.";
    - when the work is done (read/abandoned/excluded) and the collection isn't: "<title> will show as <collection status>, like <collection>.";
    - a `confirmHistory` checkbox, "This book has read history; delete it", shown when the work's status is not null. The server is the real check; the UI shows the box whenever a status exists, because the comparison has no event count;
    - the button "Keep only in <collection>".
- [ ] **Step 1: Write failing SSR tests:**
  - "dismissed rows are listed under Show N dismissed, not in the group". The positive control is the missing row still in the group, and the count in the summary.
  - "a hidden entry has Put back".
  - "a shown member has Hide again; a normal row does not".
  - "a typed story row shows not in Hardcover's list and a remove action".
  - "the checklist lists typed stories with remove boxes and a new-story row, and no typed row as a candidate".
  - "keep only warns when the story is read and the collection is not". Positive control: no warning when both are read.
  - "a collection with nested rows has a stories toggle; one without does not".
- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: fold collections, put back dismissed and hidden, typed stories in the checklist`.

### Task 9: Manage series panel

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` (JSX from about line 380 to the end, plus `ComparisonSummary`)
- Test: `tests/routes.series.test.ts` (or whichever file renders the page; follow the existing pattern)
- Modify e2e: `e2e/series-management.spec.ts`, `e2e/series-pickers.spec.ts`, `e2e/hardcover.spec.ts`, `e2e/series-compare.spec.ts`, `e2e/series-contents.spec.ts`, `e2e/series-groups.spec.ts`, `e2e/releases-groups.spec.ts`, wherever they use a control that moved into the panel

**Interfaces:**
- Produces: `<details id="manage-series" open={openManage}>` with `<summary>Manage series</summary>`.
  - **`openManage`** is `!!(p.addAuthor || p.mergeQ || p.pendingUndo || p.hardcoverError || p.findError || p.nowWatching)`.
  - **Inside the panel:**
    - follow/archive/resume;
    - Find missing books;
    - Rename;
    - Undo merge;
    - Delete series;
    - the Hardcover match controls, including "Load Hardcover comparison";
    - the Track Volumes/Issues form, moved out of `ComparisonSummary`;
    - "Add a book to this series";
    - "Merge this series into another".
  - **Outside it:**
    - the header, with follow state as text: "Following" / "Archived" / "Not followed";
    - the Hardcover series name, linked when it has a slug;
    - the summary and next up;
    - the comparison, or the flat list on an unmatched series;
    - the find-missing candidates;
    - every error and notice. `hardcoverError` and `findError` also show above the panel, so they're seen when it's closed.
  - **Uncontrolled `open`:** it's the initial value only. Keep it uncontrolled so a user's open/close survives revalidation: pass `open` only through `key={String(openManage)}`. A change in the reason remounts the panel open; otherwise its state is the user's.
- [ ] **Step 1: Write failing tests:**
  - "the Manage series panel is closed by default and holds Rename and Delete series";
  - "the panel opens when addAuthor is set";
  - "a Hardcover error shows outside the panel".
- [ ] **Step 2:** Run the test file. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck`, and `caffeinate -ims npx playwright test` after updating the e2e specs to open the panel first (`page.getByText("Manage series").click()`). Expected: all pass.
- [ ] **Step 5:** Commit with `feat: Manage series panel`.

### Task 10: End-to-end for slice 2-1, and the roadmap

**Files:**
- Modify: `app/providers/fixture.server.ts`: a new reserved series, "Fold Saga", following the "Tales Saga" pattern
- Create: `e2e/series-declutter.spec.ts`
- Modify: `ROADMAP.md` (resolve the slice-2 line as "2-1"; add "2-2: acting in bulk" with the four items)

**Interfaces:**
- **The Fold Saga fixture:**
  - mains `Fold One` (1) and `Fold Two` (2);
  - stories `Fold Alpha` (1.5, 40 readers), `Fold Beta` (1.7, 35) and `Fold Faint` (1.8, 3 readers, so hidden as few readers);
  - collection `Fold Collected` (2.5, compilation, 50), importable by ISBN `9780000000400`. Pick an unused ISBN in the file's 978000000xxxx range and check that it's unused.

- [ ] **Step 1: Write `e2e/series-declutter.spec.ts`** as one test, in this order, asserting after each step:
  1. Log in, import Fold Collected, open the series, follow it and Match now via Manage series. That panel was closed on arrival; assert `Rename` is not visible before opening it.
  2. From Fold Alpha's menu, Add as read. Its row shows a `read` badge and its title links to `/works/`.
  3. Open Contents… on Fold Collected, tick Fold Alpha and Fold Beta, and type "Fold Typed" with number 1.6. Save. The stories heading's total is 4 (Fold Alpha, Fold Beta, Fold Collected, Fold Typed; Fold Faint is hidden). Fold Typed shows "not in Hardcover's list" under Fold Collected. Fold Alpha keeps its own row, tagged "also in Fold Collected".
  4. Click `▾ 2 stories` (Fold Beta and Fold Typed are nested; Fold Alpha is not). Fold Beta and Fold Typed are no longer visible. Then dismiss Fold One from its menu. The stories are still folded (Review Focus 5). Unfold.
  5. Keep only in Fold Collected on Fold Alpha. The read-history checkbox is required, so submit once without it and expect the error, then tick it. Fold Alpha now shows "✓ in Fold Collected" nested, and its separate work is gone.
  6. Open "Show 1 dismissed" and Put back Fold One. It shows "missing" in the main group again.
  7. Open "Show N hidden" and Put back Fold Faint. It appears in the stories group. Then Hide Fold Faint again from its menu, and it's back under hidden.
  8. Reload the page: Manage series is closed. Search "Fold" in "Add a book to this series" inside it. After the GET reload, the panel is open.
- [ ] **Step 2:** Run `caffeinate -ims npx playwright test e2e/series-declutter.spec.ts`. Expected: it FAILs until the fixture exists, then PASSes.
- [ ] **Step 3:** Run the full e2e suite and `npm test`. Expected: all pass.
- [ ] **Step 4:** Update `ROADMAP.md`, then commit with `test: e2e for slice 2-1; roadmap`.
