# Book page: one page to read, one switch to edit — design

## Why

The user is two people on this page. As a **library user** they update what they are reading and decide what
to pick up next. As a **library admin** they fix and fill in books, often many in a row. Today the page is
two pages stacked: a good reading view on top, then Creators, Series and Details sections that repeat it so
their forms have somewhere to live. Several fields can't be edited at all.

## What the user decided

- One page with an **Edit** switch (approach B). Reading stays clean; the same layout becomes editable.
- Status, stars, priority and notes work in **both** views. Editing keeps a way to reach authors and series.
- Facts sit in the **margin** on a laptop. Expanded lists can be collapsed again.
- **Read dates:** with none set, one press records today rather than adding a second reading. Dates can be removed.
- Clicking the **cover** changes it; no separate control. Borrow and Buy are on every book.
- Hardcover **unlink and relink** live on this page. Unlinking sticks: the app never re-makes that match itself.
- Creators and Series are visibly separate while editing.
- **What's in it** shows number, author when different, and state, and can be changed here.
- **Marking a collection read counts for every story in it**, including stories that are also separate books.
  Reading a separate copy says nothing about the collection.

Everything marked *(my call)* was filled in while writing and is open to correction.

## Goals

- Every fact about a book that the page shows can be corrected on the page, except records (Hardcover's
  rating, the Added line).
- Nothing on the page is shown twice.
- Pressing Edit does not move the text.

## Non-goals

- Editing many books at once in a table (approach C; a possible second project).
- A list of books read by year. A likely follow-up once dates are trustworthy.
- Publisher and per-edition publication date: nothing fills or shows them. *(my call)*
- Renaming a creator or series here; the name is shared by other books and has its own page.

## What would make this a failure

- A lookup overwriting something the user typed.
- A change saved without the user noticing, or lost without saying so.
- Fixing one field taking more steps than today.
- The page needing JavaScript to read or save.

## Approaches

- **A. Click any text to edit.** One click per fix, no modes. Rejected: a phone has no hover to hint at it, and
  names are already links.
- **B. An Edit switch (chosen).** Both views can look right. Costs one extra click for a one-off fix.
- **C. A separate admin workspace.** Best for a shelf of books, most work, and a detour to fix the one in front of you.

## Layout

```
 ┌───────┐  Title (serif)                                   [Edit] ···
 │ cover │  by Author & Author
 └───────┘  Series #2
 Published  [Want to read] [Reading] [Read] [Abandoned]
 Pages      ★★★★★    Up next … | Read 12 Dec 2026 · Read again
 Type       Add a note…
 Format     Plot        tagline, text, Show more/less, tags
 ISBN       In <series> number, title, state
 Hardcover    or What's in it, for a collection
 Added
 ─────
 Wikipedia · Goodreads · Borrow · Buy
```

- Phone: cover, with Edit and ··· at the top right, then title to note, plot, list, then "About this book" with the facts.
- A fact with no value is left out while reading. Edit shows every field, and marks gaps worth filling
  (cover, creators, published, plot, a missing number in a main series). The gap badges leave the reading view.
- More than five creators show four, then "12 others", with "Show fewer". ISBNs and the plot work alike.
- "Collected in …" keeps its place under the series line. Up next shows for Want to read; dates for Read.
- ··· keeps its three actions: merge, mark as excluded, remove. Library maintenance opens as it does today.
- Pages, ISBN, format and Hardcover show for books only, not films or TV.

## Editing

- **Switch:** a real link (`?edit=1`), so it works without JavaScript; E toggles it. *(my call)* It stays on
  while moving between pages, and ends with Done or after 30 minutes unused. *(my call)*
- **Saving:** each field saves on its own when left, only if changed. Enter saves a one-line field; Esc puts the
  old value back. A small message names what saved and offers **Undo** for a few seconds. A failure shows
  beside the field and keeps what was typed. Without JavaScript each field has a Save button.
- **Names stay links.** A creator is a token: linked name, role, ×. A series: linked name, number, kind, ×.
  Add boxes suggest existing names, and offer to create a new one. *(my call: creating a series here is new)*
- **Published** takes a year or a full date, with a "Not out yet" box; the existing rules for unpublished
  books, future dates and release alerts apply unchanged.
- **Cover** opens a dialog in either view: upload, paste a link, or remove mine.
- **Tidy up** links to books open in Edit, at the field that needs fixing.

### Whose value is it

Lookups fill the plot, tagline, tags and pages. The app already remembers a plot the user wrote. The same must
hold for tagline, tags and pages: once the user changes one, no lookup, rematch or merge replaces it. Emptying
the field hands it back to the lookups, as the plot does today. The check belongs in the write itself, because a
lookup may be running while the user types.

### ISBN and editions

- Add, change or remove an edition: an ISBN and a format. Both ISBN lengths are kept in step, and a mistyped
  number is refused, using the existing ISBN rules.
- An ISBN change waits for a **Change ISBN** button; leaving the field does not save it.
- If another book has that ISBN, say which, link to it, and don't save.
- If the new ISBN points at a different Hardcover book from the current match, offer to switch. Never switch silently.

### Hardcover match

- Shows the rating, linked to the book there; in Edit, what it is matched to, with Change and Unlink, or Find a match.
- Find searches by title and author, and accepts a pasted hardcover.app link.
- If another library book already has that match, say which instead of moving it.
- **Unlink** removes the match and remembers the refusal. Choosing the same book by hand lifts it.
- Unlinking or changing the match clears what the old match supplied (plot, tagline, tags, pages, rating,
  cover) unless it is the user's, then looks the book up again. A wrong match must not leave its plot behind.
- Without a Hardcover token, or when it is down, the page still works and says matching isn't available.

## Read dates

- **Finishing a book records today**, wherever it is marked Read (book page, Now, series page). Today only
  *adding* a book as already read records a date, which is the wrong way round: adding becomes undated.
  Marking something Read that already is adds nothing.
- Books with no numbers use dates to decide "read up to". Undated readings must still count there, in the order
  they were recorded, so that adding a book as read moves the series on as it does now.
- With no date: "Add a read date · Read today". With one: "Read 12 Dec 2026 · Read again".
- A date may be a year, a month or a day, and shows only as precisely as it was typed. Future dates are refused.
- Click a date to change or remove it. Removing the last leaves the book Read, without a date.
- Setting the first date fills in an existing undated reading instead of adding one, so imported history isn't doubled.
- Dates already stored stay as they are; the user can correct them. *(my call)*

## Collections

**What's in it** lists what is recorded as inside the collection, by number then title:

| | Also in the library | Only part of this collection |
|---|---|---|
| Title | linked | plain |
| State | its own | none |
| In Edit | × | × and **Add to library** |

- A count line reads "8 stories · 6 also in your library". An author shows only when different from the collection's.
- "In the library" means a book with that Hardcover id, whether or not it is in the same series. Today's list
  misses those outside it.
- × takes a story off the list and never removes a book.
- Add by typing, with the library's own books suggested, or pick from the series' Hardcover list as today.
  Neither needs the collection to be in a series, so a standalone omnibus works.
- Everything added counts wherever contents count now: "Collected in", creator backlists and release checks.

**Finishing a collection** (Read, from anywhere) also marks Read each story that is a separate book and is Want to
read, Reading or has no status. Abandoned and excluded stay. Undo restores every one. Such a story records no
reading of its own and shows "Read in *Side Jobs*", so one sitting isn't counted several times. *(my call)*
The same happens when a story is added to a collection already read. Changing the collection back later does not
touch the stories. *(my call)*

## Database

Additive, in one or two migrations; no existing table is rebuilt:

- which of a book's looked-up fields are the user's (tagline, tags, pages);
- contents that don't come from a series' Hardcover list: the collection, a title and number, and the library
  book if it is one. The existing typed stories require a series, so they can't hold these.

Merging or removing a book must carry or clear both.

## Order of work

Each is its own PR and leaves the page complete:

1. **Reading view and read dates.** New layout; the old edit sections stay below for now.
2. **Edit view** for what is editable today. The old sections go.
3. **New fields:** editions and ISBN, tagline, tags, pages, Hardcover match.
4. **Collections:** the new list, changing it here, and the finishing rule.

## Left to the builder

Component boundaries, how Undo carries the old value, the wording of errors, and how Edit is remembered between
pages. Reuse the app's colours, type and dark mode, and the existing save pattern of the rating and note.
