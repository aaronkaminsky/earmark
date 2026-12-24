# Book page, part 4: Collections — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (chosen: native, in one session). Steps use checkbox syntax.

**Goal:** A collection's page lists everything in it, lets it be changed there, and finishing the collection finishes its stories.

**Architecture:** One new table, `collection_item`, holds contents that come from no series list. `collectionListing` merges the
three sources (ticked, typed on a series page, items) into one list. The finishing rule lives in `setStatus`, so every page that
marks a book Read gets it. Changes go through the Edit view's existing save, notice and Undo.

**Tech Stack:** As before. One additive migration (approved in the spec). No new dependency.

**Spec:** docs/superpowers/specs/2026-12-24-book-page-editing-design.md (part 4 of its order of work)

## Global Constraints

- "In the library" means a book with that Hardcover id, or the library book the user added.
- × takes a story off the list and never removes a book.
- Finishing marks a separate copy Read when it is Want to read, Reading or has no status. Abandoned and excluded stay. The story
  records no reading of its own and says "Read in *Side Jobs*". Undo restores every one.
- Changing the collection back later leaves the stories alone.

## Decisions

- A typed title joins the typed stories of a series that already offers the Contents dialog, so the series page shows it as today.
  Otherwise it is an item.
- A typed series story added to the library gets an item with the same title and the book; the list shows the two as one.
- A story's "Read in" is worked out (Read, no recorded reading, held by a Read collection), not stored.

## Review Focus

- Two collections that hold each other: finishing one ends → Task 1.
- A story set back to Want to read stays so when another is added to the read collection → Task 1.
- A book both ticked and added by hand is listed once, and × removes both → Task 2.
- Deleting or merging a library book that is in a collection keeps the story listed → Task 2.
- Undo of "Add to library" never deletes a book that was there before or has a note since → Task 2.

## Tasks

### Task 1: The finishing rule
`collection-finish.server.ts`: `finishWorks`, `finishStories`; `read-dates.server.ts`: `setStatus` returns what it changed, `undoStatuses`.
- [ ] Tests in `tests/collection-finish.test.ts`, then implement; use it from the book page, Now, the series page, and Mark read up to here.

### Task 2: The list and its changes
`0028_collection_item.sql`; `collection-listing.server.ts`; `collection-edit.server.ts`: `add_story`, `remove_story`, `restore_stories`, `add_story_to_library`, `undo_story_book`, `restore_statuses`.
- [ ] Tests in `tests/collection-edit.test.ts`, then implement; items count in "Collected in", backlists and release checks.

### Task 3: The page
- [ ] Render tests, then `e2e/collections.spec.ts`: add from the library and by title, remove, undo, finish, undo; without JavaScript; phone width.
- [ ] Look at it on a copy of the library.
