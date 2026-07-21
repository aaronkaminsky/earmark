# This is a project to create an app to track media series

## Functional

The primary purpose of this app is to track book, movie, tv, or podcast series that I am watching and enjoying.  The main problem to be solved is that I forget which series I am reading or which book I have read last, so I lose track and miss when new books come out.  Or when I find out a new book has come out I don't remember where I left off.

I would also like a way to add notes or ratings, and to search my past consumption to help find new series to read (by theme, or by creator, for example).

Phase 1 might be that I can easily search in the app to see where I have left off in a series, so when I find a new book is out I can check to see if I have been reading the series or author, and if so, which ones I have read.

Phase 2 might be that I can open the app and it will proactively search for any new content in ongoing series I am consuming and suggest any new un-read books in those series.  At this stage we might also add a way to add recommendations for series I want to read that I have not started yet.

Phase 3 might have an automation to run that check in the background weekly and notify me when any new content is out in my ongoing series.

### Acquisition

So far I have experimented with consuming my borrowing history from the San Jose Public Library.  We should explore other similar automations, like Amazon order history, Netflix watch history, etc.

I would also like to be able to add using a photo, of the ISBN or cover art, for example.


Even better would be the ability to take a photo of a bookshelf and have it parse and add all the books found there.

We could brainstorm other ways to add ongoing content to make it easy to keep up-to-date.

### Visualization

- A searchable table that allows sorting by series name, author/creator, type, genre, or status (e.g. complete, ongoing, pending)

- widgets for upcoming or new releases, or suggestions of what to read or watch next

## Backlog

- Remove a book from a series, or delete a series and have its books become series-less rather than deleted (e.g. "A Bantam Spectra" is a publisher imprint, not a real series, so its books shouldn't be forced to stay grouped)
- Add a way to add or edit a book's cover image
- Allow editing all fields on an item, to fix bad data (e.g. "THE MATRIX RESURRECTIONS." should be "The Matrix Resurrections" and should be a movie, not a book)
- Handle items in the list that were never actually read (not gotten to yet, checked out by someone else, etc.) — either delete them or mark them as "not read" / excluded from the list
- Add/remove books from a series directly on the series edit screen
- Import and Export are lower priority — move them to the right side of their toolbar, or under an admin/overflow menu
- Series list page should support sorting and filtering by follow status
- Allow suggested follows to be collapsed or temporarily hidden when not wanted
- On the library page, make the creator a link that searches by that creator, to quickly find all their books
- Layout pass on some tables (e.g. "Suggested follows") — alignment and column widths are off, causing unnecessary wrapping and clipping
- Update the favicon and add a page title for a more polished look
- Add creator/author follows (not just series follows), so new work by a followed author surfaces regardless of series grouping
- Cover thumbnail should fall back to the media-type icon when the image URL is dead, instead of showing a broken-image glyph
- Make cover art selection consistent between the library list and a work's detail page — they currently use different heuristics and can show different covers for the same work
- Filter foreign-language editions out of suggested releases
- Support release suggestions for movie/TV series, which never surface today since matching relies on shared-author overlap
- Add ratings and/or free-text notes on library items
- Multi-user support — per-user accounts/libraries instead of one shared password gate
- Undo for destructive actions on books/series (series-merge already has a one-slot undo; deleting/removing works or series should get the same safety net)
- Detect and merge duplicate editions of the same work (e.g. added twice via two different import sources)

## Non-Functional

- persistance, the data should be able to be backed up and available from laptop or phone
- security, the data should be private while the project can be public.  I would like to eventually share this project with others to track their own media use