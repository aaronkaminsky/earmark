# Book page, part 3: New fields — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (chosen: native, in one session). Steps use checkbox syntax.

**Goal:** Tagline, tags, pages, ISBN, format and the Hardcover match can all be corrected in the Edit view, and no lookup undoes a correction.

**Architecture:** Three flags on `work` say which looked-up fields are the user's. Every automatic write goes through
one function that checks the flags inside the write. Editions and the match get their own server modules, reached
through the same `EDIT_INTENTS` save, notice and Undo as part 2. Finding a match is a `?hcQ=` search on the page itself,
so it works without JavaScript.

**Tech Stack:** As before. One additive migration (approved in the spec). No new dependency.

**Spec:** docs/superpowers/specs/2026-12-24-book-page-editing-design.md (part 3 of its order of work)

## Global Constraints

- Once the user changes the tagline, tags or pages, no lookup, rematch or merge replaces it. Emptying it hands it back.
- Leaving an ISBN box never saves; **Change ISBN** (or Enter) does. Both lengths are stored together.
- An ISBN or a Hardcover book held by another library book is refused, naming and linking that book.
- A different Hardcover match is only ever offered. Unlink is remembered; choosing the same book by hand lifts it.
- Without a token, or with Hardcover down, the page still works and says so.

## Review Focus

- A lookup started for the old match finishes after an Unlink: nothing of it is saved → Task 2.
- Undo of an Unlink while Hardcover is down brings back the plot, tags, rating and link exactly → Task 3.
- A book linked to several Hardcover books (16 real ones): changing the match changes the shown one only → Task 3.
- Found tags contain commas (148 real ones, like "Dresden, Harry"): editing one tag leaves the others whole → Task 1.
- Adding a book again by its ISBN must not re-make an unlinked match → Task 3.

## Tasks

### Task 1: Tagline, tags, pages
`drizzle/0027_own_details.sql` adds `headline_own`, `subjects_own`, `page_count_own` (integer, default 0) to `work`.
`book-edits.server.ts`: `set_tagline`, `set_pages`, `add_tag` (commas separate several), `remove_tag`, `set_tags` (Undo only: a JSON list).
- [ ] Tests in `tests/book-edits.test.ts`: saving marks it the user's; an unchanged save doesn't; emptying clears the mark and `details_checked_at`; Undo restores value and mark; pages must be a whole number from 1; a tag with a comma survives a neighbour's removal.
- [ ] Implement.

### Task 2: Lookups respect the user's fields and the current match
`book-details.server.ts`: `writeDetails(db, workId, facts)` guards each field in SQL; `fillDetails` uses it and skips a book whose ISBN, link or refusals changed while it was being looked up; `mergeDetails` prefers the user's.
- [ ] Tests in `tests/book-details.test.ts`: owned fields survive a lookup and a save made during one; a match dropped or an ISBN changed during a lookup saves nothing and stays due; merge keeps the dropped book's own fields over found ones. A looked-up cover fills only an empty Hardcover cover.
- [ ] Implement.

### Task 3: Editions and the match
`book-editions.server.ts`: `add_edition`, `set_isbn`, `set_format`, `remove_edition`.
`hardcover-match.server.ts`: `currentMatch`, `set_match`, `restore_match` (Undo), `unlink_match`, `isbnOffer`, `findMatches`.
`SeriesSource` gains optional `findBooks(query)` and `bookByRef({id} | {slug})`; `ingestCandidate` won't link a refused book.
- [ ] Tests: `tests/book-editions.test.ts`, `tests/hardcover-match.test.ts`, `tests/hardcover.test.ts`.
- [ ] Implement.

### Task 4: The page
Tagline and tags in the Plot section; pages, editions and the match among the facts; the finder above the reading
state; `/works/:id/hardcover` redirects to the book there, or answers with its title.
- [ ] Render tests, then `e2e/book-details.spec.ts`: edit each field; refused and moved ISBN; find, unlink, undo; without JavaScript; phone width.
- [ ] Look at it on a copy of the library.
