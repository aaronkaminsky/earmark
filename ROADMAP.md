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

- Add a way to add or edit a book's cover image
- Import and Export are lower priority — move them to the right side of their toolbar, or under an admin/overflow menu
- Series list page should support sorting and filtering by follow status
- Allow suggested follows to be collapsed or temporarily hidden when not wanted
- Add creator/author follows (not just series follows), so new work by a followed author surfaces regardless of series grouping
- Filter foreign-language editions out of suggested releases
- Release detection misses most real books: it searches provider APIs using the series name as if it were a book title (e.g. `title:"The Singing Hills Cycle"`), so it only finds a candidate if that book's own title happens to contain the series name — which most well-titled series never do (confirmed on "The Singing Hills Cycle": 4 real, in-print books never surfaced). Needs a different search strategy (e.g. search by author only, lean harder on the existing author/title post-filter, accept more false positives into the review queue) rather than a threshold tweak. Also still doesn't support movie/TV series at all, since matching relies on shared-author overlap.
- Book and series dropdowns (e.g. "Add to this series", merge-target picker) should support search/typeahead instead of a plain long `<select>`
- Batch/multi-select action for updating series membership (e.g. select several books at once and add them all to a series), to make cleaning up a series faster than one book at a time
- Multi-user support — per-user accounts/libraries instead of one shared password gate
- Undo for destructive actions on books/series (series-merge already has a one-slot undo; deleting/removing works or series should get the same safety net). Now more pointed: delete-series and merge-duplicate-works both ship without undo too, and duplicate-work merge suggestions can look confusingly similar (e.g. "Kill Bill: Volume 1" vs "Volume 2") with no visual emphasis on what differs, making a misclick easy to make and impossible to undo.
- A transient "useContext" error toast has been seen on the very first login of a browser session (self-resolves in under a second, doesn't recur on subsequent logins, doesn't seem to block anything). Not yet reproduced on demand (tried logging out/back in with DevTools open — didn't recur; only unrelated Firefox console noise showed up, see below). If it happens again: enable "Preserve log" in DevTools *before* logging in so the exact message/stack trace survives the page transition, then note the exact text here.
- (Investigated, likely not a real bug) Firefox's console shows `NS_BINDING_ABORTED` and "blocked by OpaqueResponseBlocking" for some `covers.openlibrary.org` cover-image requests. `CoverThumb`'s `onError` fallback (added in the visual design pass) already handles both failure modes — confirmed by testing with aborted image requests directly — so covers that fail to load should already show the book/media-type icon instead of a broken image. Revisit only if a cover is ever seen showing an actual broken-image glyph instead of the icon fallback.

## Non-Functional

- persistance, the data should be able to be backed up and available from laptop or phone
- security, the data should be private while the project can be public.  I would like to eventually share this project with others to track their own media use