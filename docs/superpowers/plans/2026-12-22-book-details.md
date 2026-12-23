# Book Details Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show a plot, tags, page count, rating and series neighbours on the book page, filled from Hardcover and Open Library.

**Architecture:** Pure text cleaning (`book-text.ts`), two thin source methods, and one `fillDetails` that decides what each book gets and is shared by the one-time script, the daily job and a background run after adds. The page only reads columns on `work`.

**Tech Stack:** React Router 8, better-sqlite3 + drizzle, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-book-details-design.md`

## Global Constraints

- Hardcover first, Open Library only for a book still missing a plot or tags. Ids and ISBNs only, never a title search.
- A plot is dropped if under 40 characters, a catalogue note, or not English. At most six tags. A rating shows with at least 10 ratings.
- `description_source = 'user'` is never overwritten. A rejected pairing is never used. No new identity links.
- A book is marked looked up only after the sources answered. Retry a missing plot after 30 days, at most 50 a day.
- Books only (`media_type = 'book'`). Adding never waits on a lookup.
- Ruling: automatic runs stay off while more than 100 books have never been looked up, so neither a page load nor the 09:00 job fills the library before the user has read the dry run. The script has no such limit.

## Review Focus

- The user saves a plot while a lookup is in flight: theirs stays (Task 3).
- One source is down: what the other gave is kept, and the book is retried (Task 3).
- A source keeps failing: page loads don't retry it every time (Task 4).
- Tags in an unexpected shape: no tags, no error (Task 2).
- Content warnings among Hardcover's tags would spoil the plot: never shown (Task 2).

### Task 1: Columns and text cleaning

**Files:** Modify `app/db/schema.ts`; create `drizzle/0025_*.sql` with `npx drizzle-kit generate --name book_details`, `app/lib/book-text.ts`, `tests/book-text.test.ts`.

**Produces:** `work.descriptionSource`, `headline`, `pageCount`, `averageRating`, `ratingsCount`, `detailsCheckedAt`; `cleanPlot(raw: unknown): string | null`; `cleanTags(raw: string[]): string[]`.

- [ ] Tests, using the real text measured on 2026-12-22: "141 p. : 26 cm", "1 volume (unpaged) : 26 cm" and the Italian *Invention of Sound* blurb give null; HTML, entities, markdown and a trailing "Also contained in" list are removed and paragraphs kept; "Fiction, science fiction, general" becomes "Science fiction", "COMICS & GRAPHIC NOVELS / Horror" becomes "Horror", "nyt:…", "Literature" and "Reading list" are dropped, duplicates collapse ignoring case, six at most.
- [ ] Run (fail), generate the migration, implement, run (pass), commit.

### Task 2: Sources

**Files:** Modify `app/providers/types.ts`, `hardcover.server.ts`, `openlibrary.server.ts`, `fixture.server.ts`; tests in `tests/hardcover.test.ts` (before the outage tests), `tests/openlibrary-details.test.ts`.

**Produces:** `type SourceDetails = { bookId: string; description: string | null; headline: string | null; pages: number | null; tags: string[]; rating: number | null; ratingsCount: number }`; `SeriesSource.detailsById?(ids: string[]): Promise<Map<string, SourceDetails>>`; `SeriesSource.detailsByIsbn?(isbns: string[]): Promise<Map<string, SourceDetails>>`; `MetadataProvider.detailsById?(externalId: string): Promise<{ description: string | null; subjects: string[] } | null>`.

- [ ] Tests: 50 per request; ISBN-10 and 13 both map back; tags come from Genre then Mood, never "Content Warning"; odd `cached_tags` give `[]`; Open Library reads `description` as a string or `{ value }`, follows one redirect, and a 404 is null, not an outage.
- [ ] Run (fail), implement, run (pass), commit.

### Task 3: `fillDetails`

**Files:** Create `app/lib/book-details.server.ts`, `tests/book-details.test.ts`; modify `mergeWorks` in `app/lib/catalog.server.ts`.

**Produces:** `dueForDetails(db, { now, retryAll?, limit? }): DueBook[]`; `fillDetails(db, sources: { providers: MetadataProvider[]; seriesSource: SeriesSource | null }, books: DueBook[], opts: { now: Date; dryRun?: boolean }): Promise<FillResult>` with `{ looked, plots: { hardcover, openlibrary }, tags, pages, ratings, failed: string[], samples: { title, plot, source }[] }`.

- [ ] Tests: each constraint above and the first two Review Focus lines; a dry run changes no `work` row; merging prefers a user plot from either side, then the kept book's, then fills empty fields.
- [ ] Run (fail), implement, run (pass), commit.

### Task 4: When it runs

**Files:** Create `scripts/fill-details.ts`; modify `package.json`, `app/lib/book-details.server.ts`, `app/routes/_app.tsx`, `app/lib/notify.server.ts`, `scripts/notify.ts` callers unchanged; tests in `tests/book-details.test.ts`, `tests/notify.test.ts`.

**Produces:** `maybeStartDetailsFill(db, sources): boolean` (books never looked up; one run at a time; waits 10 minutes after a failure); `AUTO_LIMIT = 100`, `DAILY_LIMIT = 50`.

- [ ] Tests: off above 100 never-looked-up books, on at 100; no second run while one is going or within 10 minutes of a failure; the daily job fills, reports `details=<n>`, and still sends its notifications when the fill fails.
- [ ] Run (fail), implement, run (pass), commit.

### Task 5: The page

**Files:** Create `app/components/BookPlot.tsx`, `app/components/SeriesNeighbours.tsx`, `app/lib/series-neighbours.server.ts`; modify `app/routes/_app.works.$id.tsx`; tests `tests/series-neighbours.test.ts`, `tests/routes.works.test.ts`, `tests/work-page-render.test.ts`; `e2e/book-details.spec.ts`.

**Produces:** `seriesNeighbours(db, workId): { seriesId, name, rows: { workId, title, position, status, readAt, current }[] }[]`.

- [ ] Tests: two each side by number, main books only, one list per series, none when the book is alone or unnumbered; rating hidden below 10 ratings; "No plot yet"; saving a changed plot marks it the user's, an unchanged one doesn't, clearing hands it back and marks the book for lookup; e2e: import a book, see its plot arrive, edit it, reload.
- [ ] Run (fail), implement, run (pass), commit.

### Task 6: Docs and full check

- [ ] README: `npm run fill-details` and `-- --dry-run`. ROADMAP: move the description entry to done, reduce the subjects entry to theme search as low priority, add "plots on Releases and the backlist".
- [ ] Type check, full unit suite, full e2e, then screenshots at desktop and phone width on a temporary copy. Commit.
