# Library maintenance slice 1: Remove and Merge on the work page

## Why

Work 978, "The Thursday Murder Club / The Man Who Died Twice", is an omnibus. It duplicates book 2 (work 881). The work page has no way to remove it or merge it into 881. The dashboard's duplicate widget only pairs works whose titles match, so it never offers this pair. The only workaround today is setting the status to "excluded", which leaves the row in place.

There's a second problem. The dashboard merge already loses data without saying so. When both works have a library entry, `mergeWorks` deletes the source entry, along with its status, rating and notes.

This slice adds two controls to the work page:

- **Remove from library**: a full delete.
- **Merge into another book…**: pick a book, preview the result, confirm.

It also makes every merge combine the two library entries instead of dropping one.

## Decisions (locked with the user)

- **Remove deletes the work entirely.** It doesn't hide it or set a status.
- **Read history doesn't block removal**, but it makes the confirm stronger. The confirm lists what is lost, and an extra checkbox must be ticked.
- **Merge combines the entries sensibly** (rules below). The preview shows the combined result. The same rule applies to the dashboard merge.
- **There is no undo** for either action. The nightly backup is the safety net, and both confirms say so.

## 1. Remove from library

### Data: `deleteWork(db, workId)` in `app/lib/catalog.server.ts`

`deleteWork` runs in one transaction. It throws `Error("work not found")` when the work doesn't exist.

**Delete:**

| Table | Rows |
|---|---|
| `consumption_event` | `work_id = workId` (delete these first, because they reference editions) |
| `external_id` | `entity_type = 'edition'` rows whose `entity_id` is one of this work's editions |
| `edition` | `work_id = workId` |
| `work_creator` | `work_id = workId` |
| `series_work` | `work_id = workId` |
| `external_id` | `entity_type = 'work'` and `entity_id = workId` |
| `library_entry` | `work_id = workId` |
| `work` | the work itself |

**Keep:**

| Table | What happens | Why |
|---|---|---|
| `import_item` | `work_id` is set to NULL; `status` is unchanged | The import history still lists the raw row. |
| `release` | untouched | It has no work reference. A dismissed or added suggestion keeps its state, so it doesn't come back on the next check. |
| `creator` | untouched, even if left with no works | The Creators page already deletes empty creators. |
| `series` | untouched, even if left empty | Same reason. |

The FTS `search_index` entry goes through the existing `work_fts_ad` trigger. No code is needed for it.

Foreign keys are ON (`app/db/client.server.ts`), so the delete order in the table matters.

### The series-merge undo trap

`undoLastMerge` (`app/lib/series.server.ts`) re-inserts `series_work` rows from the work ids stored in `series_merge_undo.moved_work_ids`. If one of those works has since been deleted, or merged away (`mergeWorks` deletes the source work too), the insert fails on the foreign key and the whole undo rolls back.

Fix: `undoLastMerge` skips any stored work id that no longer exists in `work`. The rest of the undo proceeds as before.

### Remove preview: `workRemovalSummary(db, workId)`

This is a read-only function. It returns:

- the library status, or none;
- the read events: count, and the latest `occurred_at` (undated events count, but don't set a date);
- series memberships as `{ seriesName, position }`;
- editions as a count, plus their ISBN-13s;
- `hasHistory`: true when the read-event count is above 0.

### UI on `app/routes/_app.works.$id.tsx`

**Remove from library…** sits in a "Library maintenance" section at the bottom of the page. It's a disclosure button. When expanded, it shows the summary:

> This will delete "<title>" and everything attached to it: status Read · 2 read events, last 2021-04-03 · The Thursday Murder Club #2 · 1 edition (9780…). There is no undo; the nightly backup is the only copy.

- If `hasHistory`, a checkbox reads "I understand this book's read history will be deleted". The **Remove** button stays disabled until it is ticked.
- Without history, there's no checkbox, and **Remove** is enabled.
- The form posts `intent=remove_work`. With history, it also posts `confirmHistory=1`.

**Action `remove_work`:**

- It recomputes the summary on the server.
- If there's history and `confirmHistory !== "1"`, it returns a 400 with "Tick the confirmation to delete read history". The checkbox isn't trusted to be present.
- Otherwise it calls `deleteWork` and redirects to `/?removed=<encoded title>`.
- The dashboard shows the notice: Removed "<title>".

## 2. Merge into another book

### Entry combining: `combineEntries(kept, other)`

This is a pure function in a new file, `app/lib/merge-entries.ts`. Both arguments are `EntryLike | null`:

```ts
type EntryLike = { status: LibraryStatus; rating: number | null; notes: string | null; statusOverridden: boolean };
```

It returns `EntryLike | null`, which is null only when both inputs are null.

**Status:** the higher rank wins.

| Status | Rank |
|---|---|
| read | 5 |
| in_progress | 4 |
| want_to_read | 3 |
| abandoned | 2 |
| excluded | 1 |

- On a tie, the kept work's status wins.
- `statusOverridden` comes from whichever entry supplied the winning status.

**Rating:** the kept work's rating if it is non-null, otherwise the other's.

**Notes:**

- Each side's notes are trimmed, and an empty string counts as null.
- If both are present and differ, the kept notes come first, then a blank line, then the other notes.
- If they're identical, or only one side has notes, that one is used.
- If neither side has notes, the result is null.

When only one side has an entry, `combineEntries` returns that entry unchanged.

### `mergeWorks` change

`mergeWorks` keeps its signature, `mergeWorks(db, targetId, sourceId)`. Only the library-entry block changes:

- **Both entries exist:** update the target entry with `combineEntries(targetEntry, sourceEntry)`, then delete the source entry.
- **Only the source has an entry:** repoint it to the target, as today.

The dashboard's `merge_duplicate_work` calls `mergeWorks`, so it picks up the new behaviour with no change of its own.

Nothing else in `mergeWorks` changes. Editions, events, import items, external ids, creators and series links already move correctly.

### Picking the other book

A new **Merge into another book…** disclosure goes in the same Library maintenance section. It holds a search box with the placeholder "Search your library by title or author". The search is a GET of `?mergeQ=<text>` on the same route. The loader runs it only when `mergeQ` is non-empty and at least 2 characters.

- **Search:** call the existing `searchLibrary(db, { q })` (`app/lib/search.server.ts`), which matches title, author, series and notes. Drop the current work and keep the first 10 rows, showing each one's title, authors and status.
- **Picking a result:** each result links to `?mergeWith=<id>`.

### Preview

When `mergeWith` is set, the loader builds a side-by-side preview. The two columns are "This book" and "Other book". For each book it shows:

- title, authors, media type and first publication year;
- ISBN-13s;
- library status, rating and notes;
- the read-event count and last date;
- series, each with its position;
- Hardcover and Open Library links, if any.

Below the columns:

- **Keep which record?** A radio choice between "This book" and "Other book". The default is the work with more read events; on a tie, the lower id (the older work).
- **The combined result**, computed by `combineEntries` for each radio choice. The page switches between the two precomputed results as the radio changes, so there's no round-trip. It shows status, rating, notes, the total read events, and the union of series. Where both books are in the same series, it shows the kept book's position, or the other book's if the kept position is null, matching `mergeWorks`.
- A note: "There is no undo; the nightly backup is the only copy."
- **Confirm merge**, which posts `intent=merge_work` with `keepId` and `otherId`.

**Action `merge_work`:**

It validates on the server:

- both ids are integers;
- they differ;
- both works exist;
- one of them is the route's `:id`.

Any failure returns a 400 with a message. On success it runs `mergeWorks(db, keepId, otherId)` and redirects to `/works/<keepId>?merged=<encoded title of the other>`. The kept work's page then shows the notice: Merged "<title>" into this book.

`mergeWorks` already wraps its body in a transaction; the action doesn't add another.

### Media type

Merging across media types is allowed and gets no special handling. The kept record's media type stays.

## 3. Out of scope

- Undo for remove or merge.
- Bulk remove or merge.
- Cleaning up creators or series left empty.
- Duplicate detection beyond today's title-key widget (that's slice 2b).
- Editing read dates, editions or ISBNs (later Library maintenance items).

## 4. Testing

Unit tests run on the in-memory test DB the existing catalog tests use.

### `deleteWork`

- Seed two works, A and B, that share a creator and a series. Each gets editions, an edition external id, a work external id, events, an entry and an import item. Delete A.
- Assert that each A row is gone, table by table.
- **Positive control:** each matching B row still exists.
- The import item that pointed at A now has `work_id` NULL and its original status.
- The shared creator and the series still exist.
- A release row is untouched.
- A search for A's title returns nothing; a search for B's title still returns B.
- Deleting a missing id throws.

### Undo after delete

- Merge series S2 into S1, with works W1 and W2 moving.
- `deleteWork(W1)`, then `undoLastMerge`.
- The recreated series contains W2 only.
- **Control:** without the delete, it contains both.

### `combineEntries`

- Every status pair, written so that the winner is sometimes the `other` argument (excluded kept against read other gives read). This covers out-of-order input.
- Tie: the kept status wins.
- `statusOverridden` follows the winner.
- Rating: the kept rating wins; null kept takes the other's; both null gives null.
- Notes:
  - both present and different are joined, kept first;
  - identical notes are not duplicated;
  - whitespace-only counts as null;
  - one side only uses that side.
- One side null returns the other unchanged; both null returns null.

### `mergeWorks`

- When both have entries:
  - target `want_to_read` with rating null, source `read` with rating 4: the target entry ends as `read`, rating 4, notes joined;
  - exactly one `library_entry` row remains for the target, and none for the source.
- The source-only entry is repointed, as before (existing test kept).

### Route actions (existing route-test pattern)

`remove_work`:

- with history and no `confirmHistory`, it returns 400 and the work still exists;
- with `confirmHistory=1`, the work is gone and it redirects to `/?removed=…`;
- **without history and no checkbox, it succeeds** (positive control for the 400 path).

`merge_work`:

- `keepId === otherId` returns 400;
- a missing `otherId` returns 400;
- neither id equal to the route id returns 400;
- a valid pair merges and redirects to the kept work.

The loader preview's default kept record is tested with input where the higher id has more events, so a lower-id default would fail.

### e2e (one new spec)

The spec needs a fixture with an omnibus-style mistaken book and a pair of true duplicates. Read history and status are set by direct DB seeding in the spec's setup, following the existing e2e pattern.

1. Open the mistaken book. Expand Remove; the history checkbox is shown and Remove is disabled. Tick it, then Remove. The page lands on the dashboard with the notice, and the book's URL now returns 404.
2. Open duplicate X (want to read). Use Merge into another book…, search for its twin Y (read, rating 4), and pick it. The preview's combined status reads "Read". Confirm. The kept page shows status Read, rating 4, and the notice. The other work's URL returns 404.
