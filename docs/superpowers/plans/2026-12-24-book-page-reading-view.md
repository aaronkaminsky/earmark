# Book page, part 1: reading view and read dates — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (chosen: native, in one session). Steps use checkbox syntax.

**Goal:** The new reading layout, and read dates that record finishing a book and can be set, corrected and removed.

**Architecture:** Pure date text rules in a client-safe module; one server module owns every write to reading history,
and every status change goes through it. The page becomes a two-column grid; the old edit sections stay below it until part 2.

**Tech Stack:** React Router 8, drizzle/better-sqlite3, Tailwind, Vitest, Playwright. No new dependency, no migration.

**Spec:** docs/superpowers/specs/2026-12-24-book-page-editing-design.md

## Global Constraints

- Everything reads and saves without JavaScript; auto-save is an enhancement.
- Dates show in the app's existing US form: `Mar 12, 2024`, `Mar 2024`, `2024`.
- "Today" is the computer's local day, not UTC.
- Reading history from an import is never deleted by a date edit, only undated.
- Replaces an older rule (2026-10-31 spec): a status change now does record a reading.

## Review Focus

- Finishing in the evening must not record tomorrow (UTC) → Task 1.
- Pressing Undo after Finished must not leave a reading behind → Task 2.
- A year-only date must not break the series list's "Read, March 2024" → Task 2.
- Marking a run of old books read ("up to here") must not claim they were all read today → Task 2.
- A date id from another book must be refused → Task 3.

### Task 1: Date text — `app/lib/read-date.ts`, `tests/read-date.test.ts`

- Produces: `localDay(d?: Date): string`; `readDay(stored: string): string` (a stored timestamp becomes its local day; dates
  pass through); `parseReadDate(raw: string, today: string): { date: string } | { error: string }`;
  `formatReadDate(date: string): string`.
- [ ] Failing tests: accepts `2024`, `2024-03`, `Mar 2024`, `March 2024`, `2024-03-12`, `Mar 12, 2024`, `12 Mar 2024`, `3/12/2024`;
  refuses `soon`, `2024-13`, `Feb 30, 2024`, a future year, month or day, and years before 1900; the three output forms;
  late evening local gives the local day.
- [ ] Implement, pass, commit.

### Task 2: Recording — `app/lib/read-dates.server.ts`, `tests/read-dates.test.ts`

- Consumes: Task 1. Produces: `setStatus(db, workId, status)`; `addReading(db, workId, date)`; `changeReading(db, workId, eventId, date)`;
  `removeReading(db, workId, eventId)` (the last two return false for an id not on this book); `readingsOf(db, workId): { id, date }[]` oldest first.
- Rules: `setStatus` to read from another status on a book already in the library adds a reading today; from read to
  another status removes a manual reading dated today; read to read, or a book with no entry yet, records nothing.
  `addReading` fills an undated reading when no dated one exists. Removing deletes a manual one and undates an imported one.
- [ ] Failing tests for each rule. `recordManualRead` becomes undated and only for `read`; update its tests.
- [ ] Route `set_status` and `setSeriesWorkStatus` use `setStatus`. `markReadUpToHere` stays undated.
- [ ] Series order: an undated manual reading counts at the time it was recorded (`series.server.ts`); neighbours use `readDay`/`formatReadDate`.
- [ ] Pass, commit.

### Task 3: Dates on the page — `app/components/ReadDates.tsx`, `YourCopy.tsx`, the works route

- Intents: `add_reading` (`date` optional, default today), `set_reading` (`eventId`, `date`; empty removes), `remove_reading`.
  All need a Read entry; errors return `{ error }` with 400.
- "Add a read date · Read today", else "Read <dates> · Read again". Each date opens a box with Save and Remove.
- Up next shows only for Want to read.
- [ ] Failing route and render tests, implement, pass, commit.

### Task 4: Layout — the works route, `BookFacts.tsx`, `Credits.tsx`, `ChangeCover.tsx`, `BookPlot.tsx`, `SeriesNeighbours.tsx`, `CollectionBooks.tsx`

- Grid of a 184px margin and a main column from `md`; below that cover, main, then facts under "About this book".
- Facts: Published, Pages, Type, Format, ISBN (first, then "2 more"/"Show fewer"), Hardcover, Added; then the links out. No value, no row.
- Credits: more than five names show four and "12 others"/"Show fewer".
- The cover is the button that opens the cover panel. Editions & history goes; gap badges stay only in the old sections.
- [ ] Failing render tests, implement, pass, commit.

### Task 5: Check and ship

- [ ] Browser tests for dates, credits and the cover; full typecheck, unit and browser runs, one after another.
- [ ] Look at it on a copy of the library at laptop and phone width, light and dark.
- [ ] ROADMAP, push, PR.
