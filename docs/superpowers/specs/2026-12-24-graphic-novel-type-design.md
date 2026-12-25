# A graphic novel type: design

## Why

"Book" covers prose and comics alike, so neither is easy to see or filter in the Library and Series lists.
Splitting it is only worth doing if the existing library gets sorted without going through it by hand.

## What was measured (a read-only pass over the live library)

- 1,077 books. 310 carry a comics or graphic novel label in the lookups already saved in `provider_cache`;
  `cleanTags` drops those labels before tags are saved, so they are not on the books.
- 33 series have at least half their books labelled: 193 books, 41 of them without a label of their own. No prose
  series is among them. 6 more have some labels but fewer than half: a mix of real comics, prose series with one
  comic, and wrong labels.
- 148 labelled books are in no series. A handful are wrong, and nothing in the data tells those apart: Hardcover's
  counts are 1 for nearly every label, right or wrong.
- 11 unlabelled books in no series are by people who otherwise only made comics here. About half really are comics.
- Many saved lookups have expired, but the rows are still there and still readable.

## Approaches

- **A, chosen by the user: sort the clear ones in one go after they have seen the list, review the rest.**
- B: confirm every book. Safest, but about 150 books and 35 series to go through.
- Where the first sort lives: (1) a script with a dry run, then hand-fixing its mistakes; (2) **chosen**: a list in
  Tidy up with the clear ones already ticked, so a wrong label is unticked before anything changes.
- A series' type: (1) set by hand, which goes stale; (2) worked out from its books, which calls a prose series with one
  comic "Mixed"; (3) **chosen**: worked out from its books unless the user sets it.

## Design

1. **The type.** `graphic_novel`, shown as "Graphic novel", with its own icon and its own choice in the Library
   filter, the type field in Edit, Add by hand and New series. "Book" then means prose. Everything a book has, a
   graphic novel has: ISBNs, pages, plots, Hardcover match, cover, collections, releases, creators expected. Checks
   that mean "something you read" use one shared helper, `isReading(mediaType)`, not `=== "book"`.
2. **Series.** A series takes works of any type. Its type is worked out when read: the one type its works share, or
   "Mixed". A series with no works shows the type picked when it was made. The series page has a type picker:
   "Automatic", which also says what that comes to, or any type including Mixed. A type the user picks stays until
   they go back to Automatic, whatever the books are. It changes no book's type. The Series list gains a type filter:
   each type, plus Mixed. Automatic name matching (adding, scanning, release checks) treats book and graphic novel as
   the same, so a new volume joins its series and never starts a second one. Movies, TV and podcasts still match
   only their own type automatically; by hand, anything can be added.
   Merging series keeps the kept series' setting.
3. **What is remembered.** `type_own` on `series` (the user picked its type). Two columns on `work`: `comic_label` (a source called it a comic) and `type_own` (the user
   chose or confirmed the type, so nothing changes it or asks about it again).
4. **The first sort.** A one-off script fills `comic_label` from the saved lookups, expired ones included. It uses no
   network and changes no type. Tidy up then shows **"Are these graphic novels?"**:
   - Ticked: whole series at least half labelled, and labelled books in no series.
   - Not ticked: the books of other series with any label, and unlabelled books by people who only made comics here.
   - One row per series, which opens to its books; one row for each book in no series. Titles link to the book.
   - "Make these graphic novels" changes the ticked ones. "The rest are books" settles the others. Each has Undo.
5. **From then on.** The details lookup sets `comic_label` on new books. A new book becomes a graphic novel on its own
   if it is labelled and in no series, or if its series is one of graphic novels: set so by the user, or, on
   Automatic, with at least half of its other works graphic novels. A labelled book in any other series goes to the
   Tidy up list instead, so a series set to Book never gains a graphic novel unasked. The rule runs when a book is
   added, not when the user moves one between series: that book is asked about. `type_own` always wins.
6. **Elsewhere.** The CSV export writes `graphic_novel`. A merge keeps the kept book's type unless only the dropped
   one was the user's own choice.

## Database

One migration adding the three columns. Existing types are untouched until the user presses the button in Tidy up.

## Not included

Comics split further (manga, single issues); filters that combine types; renaming or merging existing series.

## Failure to avoid

A graphic novel quietly losing something books have (plots, ISBN edits, release alerts) because one check still says
`"book"`. Every such check is listed and tested with both types.

## Left to the builder

The icon, exact spacing, and whether the Tidy up list pages.
