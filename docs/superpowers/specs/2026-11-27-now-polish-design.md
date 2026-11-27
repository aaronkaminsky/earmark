# Now page polish — design

Date: 2026-11-27. Follows slice 3 of `2026-11-21-ui-ux-refresh-design.md` (PR #82). Mockups: `.superpowers/brainstorm/40669-1795805729/content/` (git-ignored).

## Why

Now shipped with the right content and order, but it is hard to scan. In Up next, the actions sit at the far right, so by the third row it takes effort to see which button belongs to which book. "On your list" adds nothing that Up next and the library don't already give. "Recently changed" doesn't say what changed or when in the day.

## Goals

- Now has three sections: Reading, Up next, Recently changed. "On your list" is removed.
- **Up next uses layout A, "book first, everything stacked".**
  - A cover sits on the left.
  - The next book's title (serif) leads the row.
  - Under it, one small line holds the series link, "N of M read", the progress bar and the "N new" badge.
  - Under that sit the action (Start, Reading, or Add to want to read) and Borrow ↗, right below the title instead of at the far right.
  - Library works show their cover. A book that only Hardcover lists shows the blank placeholder, the same one Reading uses.
  - Long titles wrap; they aren't cut off.
- **Recently changed uses layout A, "say it in words".** There is one row per book, showing that book's latest change:
  - status change: "Want to read → Reading" (the new status keeps its badge);
  - added: "added as Want to read";
  - rating: "rated ★★★★", or "rating cleared";
  - note: "note edited";
  - a change from before this ships: added or "changed", worked out from the timestamps as today.
- **The date** shows as a short date ("Nov 22"). Hovering it shows the weekday, date and time in local time, for example "Sat, Nov 22, 2026, 3:14 PM".

## Non-goals and later phases

- **Edit history for book details** (title, author, series, merges) is not recorded. It goes on the ROADMAP as a possible later enhancement, so the user can live with this version first.
- **Phase 2, a separate follow-up:**
  - fetch cover images from Hardcover for next books that only Hardcover lists;
  - add manual cover editing.
  - Both fold into the existing ROADMAP item "Add a way to add or edit a book's cover image".
- **Cleanup badges** beyond Releases belong to slice 4 (Tidy up).
- Reading section: no change.

## Anti-goals

- A Recently changed row that claims a kind of change that didn't happen.
- Up next rows that get harder to scan on the phone (412px).

## Approaches considered

**Recording changes.** Picked: SQLite triggers.

- **SQLite triggers on `library_entry` (picked).** They fill a new change table on insert, and on update of `status`, `rating` or `notes` when the value actually differs. Every write path is covered (book page, Now, import, scan, series add-missing, bulk actions), including future ones. There's precedent in `drizzle/0001_fts.sql`, and the same table can take book-detail edits later.
- **Logging in each write path.** Clearer to read, but about a dozen call sites, and a missed one silently shows "changed".
- **"Last change" columns on `library_entry`.** Cheapest, but it has no history and would be thrown away the moment history is wanted.

**Hardcover-only covers.** Picked: placeholder now, fetching in phase 2. The alternative was fetching now, which would grow a visual pass into provider work.

## Design

- **Migration `0016`:**
  - It creates `library_entry_change`, with these columns:
    - `id`
    - `work_id`
    - `kind`: one of 'added', 'status', 'rating', 'note'
    - `from_status`, `to_status`: for added and status
    - `rating`: the new value, or null when cleared
    - `at`: `datetime('now')`
    - an index on (`work_id`, `at`)
  - It adds triggers:
    - AFTER INSERT writes 'added';
    - AFTER UPDATE OF status / rating / notes writes one row per field whose value changed, compared with `IS NOT`.
- **Data function:** `recentlyChanged` returns each book's latest change and its kind and details. It's ordered by the latest change, falling back to `library_entry.updated_at` for books with no change rows. It stays at 8 rows.
- `recentWantToRead` and its test are removed. Now was its only caller.
- `NextUpRow` gains `coverUrl` (the library work's cover, or null).
- **Time display:** a `<time>` element with `dateTime` and a `title` holding the local time. It's formatted where it renders, so the hover shows the browser's local time.

## Left to the builder

- **Deletes:**
  - what happens to change rows when a work is removed or merged;
  - whether a merge counts as a change. Whatever is chosen, a removed work must never show.
- **Rating on add:** an insert that already carries a rating (import) shows only "added as …".
- **Exact spacing and sizes:** match the mockups, using the existing gray/orange Paper classes.
- **Tests:**
  - trigger behaviour, including an update that changes nothing writing no row;
  - `recentlyChanged` ordering and fallback;
  - render tests for both new layouts;
  - e2e updated for the removed section.
