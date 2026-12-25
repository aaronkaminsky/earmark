# Undo for removing and merging: design

## Why

Removing a book, merging books, deleting a series and deleting or merging a creator can't be taken back. The only way
back is the nightly backup, which also loses everything done since. The user wants to catch **a recent misclick**: undo
has to outlast a few seconds and moving to other pages, but not a day. Finding a loss much later is out of scope; the
backups cover it.

## What was measured

- Comparing the whole library (26 tables, about 10,900 rows) before and after a change takes 42 ms, 77 ms at worst.
- Every book, series, creator, ISBN and entry gets a number that is never reused, so a restored row can keep its own.
- The present undo for series merges does not restore everything: dismissals, typed stories, put-back books, kept numbers
  and dropped releases stay lost, and the series comes back with a new address and no Hardcover match.

## Approaches

- **A, chosen by the user: record what an action changes, then reverse that.** One mechanism for every action.
- B: a separate undo per action, as series merge has. Easy to miss a table, as that one shows.
- C: hide now and delete an hour later. Every query would have to skip hidden rows, and it can't express a merge.
- How A records: (1) database triggers on every table, which each new table must remember to add; (2) **chosen**: compare
  the library just before and just after, in the same transaction. New tables are covered without doing anything.

## What the user sees

1. **Right after:** the message used for saves says `Removed "Some Book"`, or `Merged "This" into "That"`, with Undo,
   for the usual 8 seconds. It replaces the notices the Library and book pages show today.
2. **For an hour:** `Undo (2)` shows on every page, in the sidebar above Add book, and on a phone in the top bar beside
   Menu. It is gone when there is nothing to undo.
3. **It opens a page, "Undo",** listing the last hour, newest first: what was done, how long ago, and an Undo button.
4. **After undoing,** the restored book, series or creator opens, saying it is back.
5. Undo is kept with the library, so it survives a reload or a restart and works from any device.
6. The warnings that say there is no undo say instead that it can be undone for an hour. The confirmation steps stay.

## What can be undone

| PR | Actions |
|---|---|
| 1 | Remove a book; merge two books (book page and Tidy up; one Tidy press is one undo, however many books); "keep only in the collection" on a series page |
| 2 | Delete a series; merge series; delete a creator; merge creators |

Not included: what already has its own Undo (Edit view saves), taking a book out of a series (easily put back), and the
merging of duplicate series the app does by itself when it starts.

## Rules

1. **Everything comes back:** status, rating, notes, priority, read dates, ISBNs, creators, series numbers and groups, cover,
   plot, Hardcover link, collection contents, scan links, its place in Recently changed, and the same address.
2. **Newer changes win.** Undo reverses only what the action changed, field by field, and leaves a field alone if it has
   changed since. Fields that mean something only together count as one: cover and its source; plot and its source;
   tags, tagline, pages or type with its "mine" mark; status with its "set by hand" mark; priority and its date;
   unpublished, release date and notice. What was added to a kept book after a merge stays with the kept book.
3. **Overlapping actions undo newest first.** If a later action in the list changed the same row, or removed something this
   one needs, its button is replaced by `Undo "…" first`. Two books removed from the same series do not overlap.
4. **A link to something gone is skipped,** such as a series removed some other way since. The rest comes back.
5. **If it would clash, nothing changes.** When what is coming back has been added again since (the same Hardcover or Open
   Library book, or a creator or series of the same name), undo refuses and names what is in the way.
6. **All or nothing.** Undo is one transaction. An error leaves the library, and the undo, as they were.
7. **One hour from the action.** Undoing does not extend it, and there is no redo. Older records are deleted when the app
   starts and whenever an undo is recorded; until then they are ignored.

## How it works

- `app/lib/undo.server.ts`: `recordUndo(db, label, action)` runs the action in a transaction, compares before and after, and
  stores the rows removed, added and changed. `undo(db, id)` reverses them; `undoable(db)` lists the last hour.
- Tables are read from the database itself. Left out: the lookup cache, job history, the search index (its triggers keep it
  right) and the undo table. Uploaded cover bytes are stored encoded.
- Undo lets the database check links at the end, so the order rows return in doesn't matter. Restoring a library entry
  makes the database log it as newly added; those extra log rows are removed so Recently changed is as it was.
- Routes and Tidy up call `recordUndo` around the existing functions. `deleteWork`, `mergeWorks` and the rest don't change,
  so scripts and tests that call them record nothing.

## Database

- PR 1 adds one table, `undo_action`: id, label, where to go after undoing, the changes as JSON, and when.
- PR 2 **drops `series_merge_undo`**, whose job this takes over, with its button on the series page. That undo lasted until
  the next merge; it now lasts an hour. The live table is empty as of 2026-12-25.

## Testing

- For every action: a library with a row in every table that can point at the item; do it, undo it, and compare the whole
  database with how it began. The test fails if a new table has no such row, so it can't quietly fall behind.
- Each rule above, including the clash, the overlap, the skipped link, the hour's limit and a failure half way.
- Before each PR, on a temporary copy of the real library: remove and undo every book, and a sample of merges, comparing
  the whole database each time.
- In the browser: remove, move to another page, undo from the menu, on wide and phone screens.

## Left to the builder

Wording, icon and exact spacing; how the page learns that a new action has happened, so the message shows once.

## Not planned

Redo, a longer history, restoring from backups in the app, and making similar titles easier to tell apart when merging
(it stays on the roadmap).
