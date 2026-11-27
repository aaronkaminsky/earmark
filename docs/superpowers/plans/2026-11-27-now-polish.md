# Now page polish (phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Now easier to scan: drop On your list, give Up next a book-first stacked row with a cover, and have Recently changed say what changed and when.

**Architecture:**
- SQLite triggers on `library_entry` write a `library_entry_change` row for every add, and for every real status, rating or note change. `recentlyChanged` reads each book's latest change, falling back to the old timestamp rule for books with no rows yet.
- The UI work is confined to `_app._index.tsx` and `UpNextList.tsx`, plus a small pure helper module.

**Tech Stack:**
- React Router 8, Tailwind 4 (Paper theme via the remapped gray/orange ramps);
- better-sqlite3 and Drizzle migrations (hand-written SQL plus a `_journal.json` entry);
- Vitest and Playwright.

**Spec:** `docs/superpowers/specs/2026-11-27-now-polish-design.md`

## Global Constraints

- Now sections, in order: Reading, Up next, Recently changed. No "On your list".
- **Up next row (layout A):**
  - cover on the left;
  - the next book's title (serif) first;
  - one small line with series link, "N of M read", progress bar and "N new";
  - then the action (Start, Reading, or Add to want to read) and Borrow ↗.
  - Long titles wrap, never truncate.
  - A book that only Hardcover lists gets the blank cover placeholder.
- **Recently changed copy:**
  - "<From> → [new status badge]";
  - "added as [badge]";
  - "rated ★★★★" or "rating cleared";
  - "note edited";
  - legacy rows: "added as [badge]", or "changed, now [badge]".
  - Status words come from `STATUS_LABEL` in `app/lib/merge-entries.ts`, so in_progress reads "In progress".
- **Date:** short form "Nov 22". The hover (`title`) shows e.g. "Sat, Nov 22, 2026, 3:14 PM" in the browser's local time.
- One row per book (its latest change), 8 rows max. A removed work never shows.
- New UI uses existing gray-*/orange-* classes; dark variants on every color class.
- **Workflow:**
  - Wrap long vitest/e2e runs in `caffeinate -ims`.
  - Never commit with Claude attribution.

## Review Focus

1. **A note saved as blank when it was already empty** (`set_notes` stores `null` for blank) must not log "note edited". Test: Task 1, "a blank note over no note writes no row".
2. **A merge** that moves the dropped work's entry onto the kept work (UPDATE of `work_id`) must keep that history on the kept work, and must not fail the merge. Test: Task 1, "moving an entry to another work carries its changes".
3. **Removing a work** (`deleteWork`) must still succeed with change rows present (foreign_keys is ON), and leave none behind. Test: Task 1, "deleting an entry deletes its changes".
4. **Rows recorded in the same second:** the latest must be the last one written, not an arbitrary one. Test: Task 2, "latest change is the last written within the same second".
5. **Books changed before the migration** must keep appearing, interleaved with logged ones by real time. Test: Task 2, "books with no change rows fall back to the entry timestamps".

---

### Task 1: Change log table and triggers

**Files:**
- Create: `drizzle/0016_library_entry_change.sql`
- Modify: `drizzle/meta/_journal.json` (append idx 16, tag `0016_library_entry_change`, `breakpoints: true`, `when` greater than 0015's)
- Test: `tests/entry-change.test.ts`

**Interfaces:**
- Produces:
  - table `library_entry_change(id INTEGER PK AUTOINCREMENT, work_id INTEGER NOT NULL, kind TEXT NOT NULL, from_status TEXT, to_status TEXT, rating INTEGER, at TEXT NOT NULL DEFAULT (datetime('now')))`;
  - index `library_entry_change_work` on `(work_id, id)`;
  - `kind` ∈ `'added' | 'status' | 'rating' | 'note'`.
- There's no foreign key: the triggers own its lifecycle. There's no Drizzle schema entry either; it's read with raw SQL, like the fts tables in `0001_fts.sql`.

The triggers (separate statements with `--> statement-breakpoint` between them, as in `0001_fts.sql`):

| Trigger | Fires | Writes |
|---|---|---|
| `library_entry_change_ai` | AFTER INSERT | kind 'added', to_status NEW.status |
| `library_entry_change_status` | AFTER UPDATE OF status WHEN OLD.status IS NOT NEW.status | 'status', from OLD.status, to NEW.status |
| `library_entry_change_rating` | AFTER UPDATE OF rating WHEN OLD.rating IS NOT NEW.rating | 'rating', rating NEW.rating |
| `library_entry_change_notes` | AFTER UPDATE OF notes WHEN OLD.notes IS NOT NEW.notes | 'note' |
| `library_entry_change_move` | AFTER UPDATE OF work_id WHEN OLD.work_id IS NOT NEW.work_id | UPDATE change rows' work_id to NEW.work_id |
| `library_entry_change_ad` | AFTER DELETE | DELETE change rows for OLD.work_id |

- [ ] **Step 1: Write the failing tests** in `tests/entry-change.test.ts`. Use `createTestDb()` and `upsertLibraryEntry` from `app/lib/catalog.server`, `deleteWork` and `mergeWorks` (`mergeWorks(db, targetId, sourceId)`) on works made the way `tests/dashboard.test.ts`'s `plainWork` does. Add a `changes(db, workId)` helper selecting `kind, from_status, to_status, rating` ordered by id.
  - "adding an entry writes added with its status": insert with want_to_read gives `[{kind:"added", to_status:"want_to_read"}]`.
  - "a status change writes from and to": want_to_read then in_progress appends `{kind:"status", from_status:"want_to_read", to_status:"in_progress"}`.
  - "re-saving the same status writes nothing": the row count is unchanged.
  - "rating set and cleared": 4, then null, gives `[...,{kind:"rating",rating:4},{kind:"rating",rating:null}]`.
  - "a note edit writes note": `notes:"hi"` gives `{kind:"note"}`.
  - "a blank note over no note writes no row": `notes:null` on an entry whose notes are null; the count is unchanged.
  - "moving an entry to another work carries its changes": merge a work with an entry into one without. The kept work's `changes()` holds the dropped work's rows, and the dropped id has none.
  - "deleting an entry deletes its changes": `deleteWork` succeeds and no rows remain for that work id.

- [ ] **Step 2: Run to verify they fail**
  Run: `npx vitest run tests/entry-change.test.ts`
  Expected: FAIL with "no such table: library_entry_change".

- [ ] **Step 3: Write the migration and journal entry.**

- [ ] **Step 4: Run to verify they pass**
  Run: `npx vitest run tests/entry-change.test.ts`
  Expected: PASS (8 tests).

- [ ] **Step 5: Run the full unit suite.** The migration runs on every test DB.
  Run: `caffeinate -ims npx vitest run`
  Expected: all pass.

- [ ] **Step 6: Commit**
  ```bash
  git add drizzle/0016_library_entry_change.sql drizzle/meta/_journal.json tests/entry-change.test.ts
  git commit -m "feat: record library entry adds and status, rating and note changes with triggers"
  ```

### Task 2: Now data — latest change per book, Up next covers, drop On your list's query

**Files:**
- Modify: `app/lib/dashboard.server.ts` (`RecentRow`, `recentlyChanged`, `NextUpRow`, `nextUpWidget`, remove `recentWantToRead`)
- Create: `app/lib/when.ts`
- Modify: `app/lib/now.ts` (add `describeChange`)
- Test: `tests/dashboard.test.ts`, `tests/now.test.ts`, `tests/when.test.ts`

**Interfaces:**
- Consumes: Task 1's table.
- Produces:
  - `type ChangeKind = "added" | "status" | "rating" | "note" | "changed"`
  - `type RecentRow = { workId: number; title: string; status: LibraryStatus; kind: ChangeKind; fromStatus: LibraryStatus | null; rating: number | null; at: string }`. Here `at` is always UTC `"YYYY-MM-DD HH:MM:SS"`, normalised with `datetime()`. `LibraryStatus` comes from `app/lib/merge-entries.ts`.
  - `recentlyChanged(db: Db, limit = 8): RecentRow[]`
  - `NextUpRow` gains `coverUrl: string | null`: the next work's `MIN(edition.cover_url)`, or null when `workId` is null.
  - `formatWhen(at: string, timeZone?: string): { iso: string; short: string; full: string }` in `app/lib/when.ts`, where:
    - `at` is parsed as UTC;
    - `short` uses `en-US` `{month:"short", day:"numeric"}`;
    - `full` uses `en-US` `{weekday:"short", year:"numeric", month:"short", day:"numeric", hour:"numeric", minute:"2-digit"}`;
    - `iso` is the ISO string.
  - `describeChange(row: RecentRow): { text: string; badge: boolean }` in `app/lib/now.ts`. The badge, when true, is the row's current status and is rendered after the text:

    | kind | text | badge |
    |---|---|---|
    | added | "added as" | true |
    | status | `${STATUS_LABEL[fromStatus]} →` | true |
    | rating | "rated " + "★".repeat(rating), or "rating cleared" when null | false |
    | note | "note edited" | false |
    | changed | "changed, now" | true |

**`recentlyChanged` algorithm:**
- Each entry's latest change is its change row with the greatest `id`.
- When an entry has a change row, use that row's `kind`, `from_status`, `rating` and `at`.
- When it has none, use `kind` = 'added' if `datetime(created_at) = datetime(updated_at)`, else 'changed', with `at = datetime(updated_at)`.
- Order by `datetime(at) DESC`, then the change id DESC (NULLs last), then `le.id DESC`.
- Join `work` and `library_entry`, so removed works can't appear.

- [ ] **Step 1: Write the failing tests**
  - **`tests/dashboard.test.ts`:**
    - Delete both `recentWantToRead` tests and the import.
    - Rewrite "recentlyChanged orders mixed timestamp formats by real time". After `setStamps`, also `DELETE FROM library_entry_change` so both books take the fallback path. Expect `[["Added Late","added","want_to_read"],["Updated Early","changed","read"]]` via `[r.title, r.kind, r.status]`, and `rows[0].at` `"2026-11-22 23:00:00"`.
    - Add "recentlyChanged shows each book's latest change": a status want_to_read→in_progress, then rating 4 on another book. Pin both books' change `at` to fixed stamps with UPDATE. Expect the rating book first with `{kind:"rating", rating:4}`, and the other book `{kind:"status", fromStatus:"want_to_read", status:"in_progress"}`, one row per book.
    - Add "latest change is the last written within the same second": status then note on one book, both `at` set to the same stamp. Expect kind "note".
    - Add "books with no change rows fall back to the entry timestamps": one logged book at `2026-11-20 10:00:00`, and one book with its change rows deleted and `updated_at` `2026-11-21T10:00:00.000Z`. The fallback book comes first, with kind "changed".
    - Add "a removed work never shows": `deleteWork` on a logged book; its title is absent.
    - Add "nextUpWidget gives a library next book its cover": seed via the existing `seedSeries`, set an edition `cover_url` on the next work, and expect `coverUrl` to be that URL. A comparison row with `workId` null has `coverUrl` null; use the existing comparison-path test's setup if one exists, otherwise assert only the library path.
  - **`tests/when.test.ts`:**
    - "formats short and full in the given zone": `formatWhen("2026-11-22 23:14:00","America/Los_Angeles")` gives `{short:"Nov 22", full:"Sun, Nov 22, 2026, 3:14 PM"}`.
    - "parses as UTC": `formatWhen("2026-11-22 23:14:00","UTC").short` is `"Nov 22"`, and `formatWhen("2026-11-23 01:00:00","America/Los_Angeles").short` is `"Nov 22"`.
    - Verify the weekday against a calendar when writing it.
  - **`tests/now.test.ts`:** one test per `describeChange` table row, including rating null → "rating cleared" and status in_progress→read giving "In progress →".

- [ ] **Step 2: Run to verify they fail**
  Run: `npx vitest run tests/dashboard.test.ts tests/when.test.ts tests/now.test.ts`
  Expected: FAIL. The new imports don't exist yet, and the kind assertions get `undefined`.

- [ ] **Step 3: Implement** `recentlyChanged`, `coverUrl`, `formatWhen` and `describeChange`, and remove `recentWantToRead`. Remove `onYourList` from the Now loader in `app/routes/_app._index.tsx` too, so typecheck stays green; Task 3 deletes its markup.

- [ ] **Step 4: Run to verify they pass**
  Run: `npx vitest run tests/dashboard.test.ts tests/when.test.ts tests/now.test.ts && npm run typecheck`
  Expected: PASS and no type errors. The On your list markup still references `onYourList`, so delete that block from the component in this step too, if typecheck needs it.

- [ ] **Step 5: Commit**
  ```bash
  git add app/lib/dashboard.server.ts app/lib/when.ts app/lib/now.ts app/routes/_app._index.tsx tests/dashboard.test.ts tests/when.test.ts tests/now.test.ts
  git commit -m "feat: Now data says what changed per book, gives Up next covers, and drops On your list"
  ```

### Task 3: Now UI — Up next layout A, Recently changed in words, roadmap

**Files:**
- Modify: `app/components/UpNextList.tsx`, `app/routes/_app._index.tsx`, `ROADMAP.md`
- Test: `tests/now-render.test.ts`, `e2e/now.spec.ts`

**Interfaces:**
- Consumes: `RecentRow`, `formatWhen`, `describeChange`, `NextUpRow.coverUrl` (Task 2), and `CoverThumb({coverUrl, mediaType:"book"})`.

**Up next row markup:**
- An `li` holding: `CoverThumb`, then a `min-w-0 flex-1` column with:
  1. the title (the existing `/works/:id` link or a span, `font-serif`, wrapping), plus `groupName` in parentheses as today;
  2. a `text-xs` gray line with the series link, `{read} of {total} read`, the existing progress `role="img"` bar (narrower, about `w-16`), and the "N new" accent badge;
  3. the action and Borrow ↗ and SaveFeedback, with the existing forms unchanged, left-aligned under the title.
- No "Next:" label.

**Recently changed row:**
- The title link (serif), the `describeChange` text in `text-xs` gray, then the `Badge tone={status}` with the `STATUS_LABEL` text when `badge` is set.
- At the right: `<time dateTime={iso} title={full} suppressHydrationWarning>{short}</time>`.

- [ ] **Step 1: Write the failing tests** in `tests/now-render.test.ts`:
  - Delete both On your list tests. Add "Now has no On your list section", asserting `render({})` doesn't contain `">On your list</h2>"`.
  - Replace "Recently changed shows title, status and date" with:
    - "Recently changed says a status change in words": the row is `{workId:4,title:"Dune",status:"in_progress",kind:"status",fromStatus:"want_to_read",rating:null,at:"2026-11-22 23:14:00"}`. The section contains `href="/works/4"`, "Want to read →" and ">In progress<", and matches `/<time[^>]*dateTime="2026-11-22T23:14:00.000Z"/`, and `/<time[^>]*title="[^"]*2026[^"]*"/`.
    - "Recently changed rating and note rows have no badge": a rating 3 row contains "rated ★★★"; neither that row nor a note row contains `>In progress<`. Give both `status:"in_progress"`.
  - Up next:
    - Update `next()` to include `coverUrl: null`.
    - Add "an Up next row puts the title first and its actions right under it": in `rowOf(html,1)` for `next(1,{workId:5})`, the index of "Next 1" is less than the index of `href="/series/1"`, which is less than the index of ">Start</button>"; and no "Next:" text.
    - Add "an Up next row shows the library cover, else the placeholder": `next(1,{workId:5,coverUrl:"https://img/x.jpg"})` contains `src="https://img/x.jpg"`; `next(2,{bookId:"HC-1"})` contains no `<img`.
    - `rowOf` keys off the series link, which is no longer first in the `li`. Keep its `lastIndexOf("<li", at)` lookup, which still works.

- [ ] **Step 2: Run to verify they fail**
  Run: `npx vitest run tests/now-render.test.ts`
  Expected: FAIL on the order, cover, wording and time assertions.

- [ ] **Step 3: Implement** the two layouts above.

- [ ] **Step 4: Run to verify they pass**
  Run: `npx vitest run tests/now-render.test.ts`
  Expected: PASS.

- [ ] **Step 5: e2e.**
  - In `e2e/now.spec.ts`, after the Finished reload, assert the Recently changed row for Dune Messiah contains "In progress →".
  - Grep `e2e/` for "On your list" and remove any references.
  Run: `caffeinate -ims npx playwright test`
  Expected: all pass.

- [ ] **Step 6: ROADMAP.**
  - Under the UI/UX refresh item, note "Now polish phase 1 done (2026-11-27)".
  - Add two items:
    - "Phase 2 of Now polish: fetch Hardcover cover images for next books only Hardcover lists". Fold it into the existing "Add a way to add or edit a book's cover image" item, as one combined phase.
    - "Possible: record book-detail edits (title, author, series, merges) in `library_entry_change`'s history, if Recently changed wants them after living with phase 1".

- [ ] **Step 7: Full verification and commit**
  Run: `caffeinate -ims npx vitest run && npm run typecheck`
  Expected: all pass.
  ```bash
  git add app/components/UpNextList.tsx app/routes/_app._index.tsx ROADMAP.md tests/now-render.test.ts e2e/now.spec.ts
  git commit -m "feat: Up next rows lead with the book and its cover, and Recently changed says what changed and when"
  ```
