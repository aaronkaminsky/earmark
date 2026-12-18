# Unpublished Books Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Books can be Unpublished (by a checkbox or a future year). They leave Tidy's "No year" list, wait in a "Waiting to be published" list, and come back under "Newly published" when Hardcover shows a past release date or their own year arrives.

**Architecture:** Two new `work` columns, `unpublished` and `published_notice_at`, plus a migration that flags future-year works. Rules live in a new `app/lib/unpublished.server.ts`. The background release check calls `checkUnpublished` at the end of each run, through an optional `booksById` on `SeriesSource`. Tidy gains two lists and a "Seen" action.

**Tech Stack:** React Router 8, Drizzle on better-sqlite3, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-17-unpublished-books-design.md`

## Global Constraints

- "This year" is the UTC year (`now.getUTCFullYear()`), as in `app/lib/recency.ts`. "Today" is the UTC date `now.toISOString().slice(0, 10)`, compared as `YYYY-MM-DD` strings.
- A year later than this year makes a book Unpublished. Saving one sets `unpublished`.
- Hardcover failures fail soft. A throw from `booksById`, including a missing token, leaves every work unchanged and never fails the release check run.
- Copy, exactly: checkbox label `Unpublished`; Tidy lists `Newly published` and `Waiting to be published`; button `Seen`; the summary shows `Unpublished` (or `Unpublished · expected 2027`) where it shows `No year` today.
- `Waiting to be published` does not count toward Tidy's badge. `Newly published` does.
- Paper palette only (gray/orange), AA contrast, dark mode, matching the existing Tidy `GapList` markup.

## Review Focus

- Unticking Unpublished while the year is still in the future: the book stays Unpublished (Task 1 test).
- A Hardcover date in the future for a no-year book: the year gets filled in and the book stays Unpublished, with no notice (Task 3 test).
- A Hardcover-linked book whose own year has arrived while Hardcover still has no date: it comes back through the "due" path (Task 3 test).
- Hardcover down during a release check: the run still finishes `done` and no work changes (Task 3 test).
- A newly published book that is also in "No year": impossible, since its year is set when the notice is (Task 3 asserts the year).

---

### Task 1: The Unpublished state and editing it

**Files:**
- Create: `drizzle/0020_unpublished.sql`, `app/lib/unpublished.server.ts`
- Modify: `drizzle/meta/_journal.json` (entry idx 20, tag `0020_unpublished`), `app/db/schema.ts` (`work`), `app/routes/_app.works.$id.tsx` (the `edit_work` action and the Details form/summary at ~L477-498, plus the header line ~L360)
- Test: `tests/unpublished.test.ts` (new), `tests/routes.works.test.ts`

**Interfaces:**
- Produces: the `work.unpublished` column (`integer("unpublished", { mode: "boolean" }).notNull().default(false)`) and the `work.publishedNoticeAt` column (`text("published_notice_at")`); `thisYear(now?: Date): number`; `isUnpublished(w: { unpublished: boolean; firstPublicationYear: number | null }, now?: Date): boolean`, which is true when the flag is set or the year is greater than `thisYear`; `unpublishedOnSave(checked: boolean, year: number | null, now?: Date): boolean`, which returns `checked || (year != null && year > thisYear(now))`.

- [ ] **Step 1: Failing tests.** In `tests/unpublished.test.ts`, pass `now = new Date("2026-12-17T12:00:00Z")` to:
  - `unpublishedOnSave(false, 2027, now) === true`
  - `unpublishedOnSave(false, 2026, now) === false`
  - `unpublishedOnSave(true, null, now) === true`
  - `isUnpublished({ unpublished: false, firstPublicationYear: 2027 }, now) === true`

  In `tests/routes.works.test.ts`, add `edit_work with unpublished=on and no year stores unpublished true and year null`, then `edit_work without unpublished but year 2999 stores unpublished true` (the Review Focus case), then `edit_work without unpublished and year 2001 stores unpublished false`. Read the row back with `getDb()`.
- [ ] **Step 2: Run** `npx vitest run tests/unpublished.test.ts tests/routes.works.test.ts`. Expected: FAIL, because the module is missing and the column is unknown.
- [ ] **Step 3: Migration.**
  ```sql
  ALTER TABLE `work` ADD `unpublished` integer DEFAULT false NOT NULL;
  --> statement-breakpoint
  ALTER TABLE `work` ADD `published_notice_at` text;
  --> statement-breakpoint
  UPDATE `work` SET `unpublished` = 1 WHERE `first_publication_year` > CAST(strftime('%Y', 'now') AS integer);
  ```
  Add the schema columns, then the helpers.
  - The action reads `form.get("unpublished") === "on"` and sets `unpublished: unpublishedOnSave(...)`.
  - The Details form gets a checkbox `name="unpublished"` labelled `Unpublished` beside First published, `defaultChecked={w.unpublished}`.
  - The header line (~L360) and the Details summary show `Unpublished` / `Unpublished · expected {year}` when `isUnpublished(w)`, otherwise today's text.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then `npm run typecheck`, clean.
- [ ] **Step 5: Commit** `feat: books can be marked Unpublished; a future year marks them too`.

### Task 2: Tidy lists and "Seen"

**Files:**
- Modify: `app/lib/tidy.server.ts`, `app/routes/_app.tidy.tsx`
- Test: `tests/routes.tidy.test.ts`

**Interfaces:**
- Consumes: Task 1's columns.
- Produces: `DataGaps.noYear`, which now excludes `unpublished = 1`. `DataGaps.newlyPublished: { workId: number; title: string; year: number | null }[]` lists rows with `published_notice_at IS NOT NULL`, newest notice first. `DataGaps.waiting: { workId: number; title: string; year: number | null }[]` lists rows with `unpublished = 1`, ordered by title NOCASE. `markPublishedSeen(db: Db, workId: number): void` sets `published_notice_at = NULL`. `tidyCount` adds `newlyPublished.length` and not `waiting`. A Tidy action intent `published_seen` with field `workId` calls `markPublishedSeen` and redirects to `/tidy`.

- [ ] **Step 1: Failing tests:**
  - `an unpublished work with no year is in waiting, not noYear`
  - `a work with published_notice_at is in newlyPublished and counts in tidyCount; a waiting one does not count`: compare `tidyCount` before and after inserting each.
  - `published_seen clears the notice and redirects to /tidy`
  - Render `/tidy` and assert the markup contains `Newly published`, `Waiting to be published` and an `aria-label="Seen <title>"` button.
- [ ] **Step 2: Run** `npx vitest run tests/routes.tidy.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Newly published** goes in the Data gaps section before "No year". Each row has the title link, its year, and a `Seen` button (`aria-label={`Seen ${title}`}`, posting `intent=published_seen`).
  - **Waiting to be published** goes after "No year", collapsed like the other `GapList`s, with each title and `expected {year}` when the year is set. It has no ignore or Seen action.
  - The Data gaps count includes `newlyPublished` and excludes `waiting`.
- [ ] **Step 4: Run.** Expected: PASS. Then `npm run typecheck`.
- [ ] **Step 5: Commit** `feat: Tidy lists newly published and waiting books`.

### Task 3: The Hardcover check in the release run

**Files:**
- Modify: `app/providers/types.ts` (`SeriesSource`), `app/providers/hardcover.server.ts`, `app/providers/fixture.server.ts`, `app/lib/unpublished.server.ts`, `app/lib/releases.server.ts` (`runReleaseCheck`)
- Test: `tests/unpublished.test.ts`, `tests/releases-hardcover.test.ts` (or whichever file already drives `runReleaseCheck` with a stub source)

**Interfaces:**
- Consumes: Task 1's columns and `thisYear`.
- Produces:
  - Optional `booksById?(ids: string[], opts?: CacheOpts): Promise<Map<string, { releaseDate: string | null; releaseYear: number | null }>>` on `SeriesSource`. Hardcover implements it as one query `books(where: {id: {_in: $ids}}) { id release_date release_year }`, cached for a day. The fixture returns an empty map.
  - `checkUnpublished(db: Db, source: SeriesSource | null, now?: Date): Promise<{ published: number; dated: number }>`.

- [ ] **Step 1: Failing tests** in `tests/unpublished.test.ts`, on `createTestDb()` with a stub source and `now = 2026-12-17T12:00:00Z`. Each work is unpublished, with a `hardcover` external id unless stated.
  - `a past Hardcover date publishes the book`: date `2026-11-03` sets the year to 2026, unpublished to false, and `published_notice_at` non-null.
  - `a future Hardcover date fills the year and keeps the book Unpublished`: date `2027-03-02` sets the year to 2027, keeps unpublished true, and leaves the notice null.
  - `no Hardcover date and no year changes nothing`
  - `a linked book whose own year has arrived, with no Hardcover date, comes back as due`: year 2026, no date, gives unpublished false and the notice set.
  - `an unlinked book whose year has arrived comes back as due; one with a future year stays`
  - `a source whose booksById throws changes nothing and does not throw`
  - `a null source still applies the due path`
  - `already published works are never touched`: a work with `unpublished` false keeps its notice null.
- [ ] **Step 2: Run** `npx vitest run tests/unpublished.test.ts`. Expected: FAIL, because `checkUnpublished` is missing.
- [ ] **Step 3: Implement `checkUnpublished`.** Load every `unpublished = 1` work with its `hardcover` external id, if any. Call `source.booksById` once for the linked ids, in a try/catch, where a throw means an empty map. For each work:
  - A date `<= today` sets the year from the date, clears the flag and sets the notice.
  - A date `> today` sets the year from the date and keeps the flag.
  - With no date, if the year is not null and `<= thisYear`, clear the flag and set the notice.
  - Otherwise leave the work alone.

  Use a date's year (`Number(date.slice(0, 4))`), or `releaseYear` when only that is set. A `releaseYear` with no date counts as "no date" for publishing, so only the year is filled in. Then call `checkUnpublished(db, opts.seriesSource ?? null)` in `runReleaseCheck` after the follow loop and before the `done` update, inside its own try/catch so it never fails the run.
- [ ] **Step 4: Run test.** Add one to the existing `runReleaseCheck` test file: `a release check run publishes an unpublished book whose Hardcover date has passed`, with a stub source returning a past date, then assert the notice is set and the job_run status is `done`. Run that file plus `tests/unpublished.test.ts`. Expected: PASS.
- [ ] **Step 5: Full checks:** `npm test`, `npm run typecheck` and `caffeinate -ims npx playwright test`. Expected: all pass.
- [ ] **Step 6: Commit** `feat: the release check publishes Unpublished books from Hardcover dates or their year`.
