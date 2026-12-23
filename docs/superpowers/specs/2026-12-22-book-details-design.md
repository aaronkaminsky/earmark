# Plots and details on the book page — design

## Why

Looking at one book, the user wants to know: **would I like to read this next?** and **have I already read
this, or something else in its series?** Today the page shows a cover, credits, series and year, and links
out for the rest. None of the 995 books has a plot or subjects.

## What the user decided

- The page answers those two questions. Searching or browsing by theme matters little to them.
- Fill everything in up front (approach A), rather than on first visit.
- Shown and not objected to: the page sketch below, Hardcover first with Open Library for gaps, an edited
  plot is never overwritten, junk and non-English text is skipped.

Everything marked *(my call)* was filled in while writing and is open to correction.

## Goals

- Most books show a plot, a few tags, page count and Hardcover's average rating.
- A book in a series shows its neighbours there, with what the user did with each.
- New books get the same without any action.

## Non-goals

- Theme or genre search, filters or sorting.
- Plots on Releases or a creator's backlist, whose books have no page (a likely follow-up).
- Movies and TV (12 of them), publisher, characters, reviews.

## What would make this a failure

- The wrong book's plot. It is worse than none, because the page exists to jog the memory.
- Overwriting something the user wrote.
- Adding a book becoming slow, or failing because a source is down.

## Approaches

- **A. Fill up front, then keep up (chosen).** One run over the library, a lookup when a book is added, and
  the daily job for gaps. Pages open instantly and coverage is known.
- **B. Look up on first visit.** Less to build, but a slow first visit, and nothing when the source is down.
- **Sources:** measured on 40 random books, Open Library alone has a usable plot for about 22. Hardcover
  documents `description`, `headline`, `pages`, `cached_tags`, `rating` and `ratings_count` on a book. How
  many of these books have them is not known yet; the dry run below measures it.

## Design

### The page

    Paper Girls, Vol. 4                      [cover]
    by Brian K. Vaughan · art by Cliff Chiang
    Paper Girls #4 · book · 2018 · 128 pages · Hardcover 4.1
    [status buttons, rating, notes: as now]

    The mind-bending, time-warping adventure continues...   [more]
    Time travel · Friendship · Science fiction

    In this series
      #3  Read, March 2024
      #4  This book
      #5  Want to read

- The tagline, when there is one, sits above the plot. A long plot is cut to about six lines with "more".
- Tags are plain text, at most six *(my call)*. They link nowhere.
- The rating shows only with at least 10 ratings behind it *(my call)*.
- "In this series" lists up to two library books before this one and two after, by number, each linking to
  its page and showing its status, plus the month read when known *(my call)*. The full list is one click
  away on the series page. Books missing from the library are not listed. A book in two series gets two lists.
- With no plot, the page says "No plot yet", in the style of the other gaps.

### Editing

The Details form gains a Plot box. Saving a changed plot marks it as the user's, and nothing automatic
touches it again. Clearing the box hands it back to the sources *(my call)*.

### Where details come from

1. **Hardcover**, by linked book id, else by ISBN, many books per request. A pairing the user rejected with
   "Not this book" is never used. A lookup does not create new links *(my call)*.
2. **Open Library**, by its work id, only for a book still missing a plot or tags.

Each field takes the first source that has it. Identity comes only from ids and ISBNs, never a title search.

A plot is cleaned to plain text (markup, link lists and "also contained in" notes removed), then dropped if it
is under 40 characters, reads like a catalogue note ("141 p. : 26 cm"), or isn't English. Tags drop
duplicates and words that say nothing ("Fiction", "Literature", bestseller lists, "Reading list").

### When

- **Once, for the existing library:** `npm run fill-details`. With `-- --dry-run` it looks everything up,
  prints coverage per field and source plus a sample of plots, and changes nothing.
- **When a book is added,** from any path: in the background after the add, so adding never waits on it.
- **Daily,** in the existing notification job: books never looked up, and books still without a plot whose
  last look was over 30 days ago; at most 50 a day *(my call)*. A failure here never blocks a notification.

A book is marked as looked up only after the sources answered, so an outage is simply retried.

### Storage

New columns on `work`: `description_source` (`user`, `hardcover`, `openlibrary`), `headline`, `page_count`,
`average_rating`, `ratings_count`, `details_checked_at`. The existing `description` and `subjects` are used
for the plot and tags. Merging two books keeps the kept one's details and fills its empty fields from the
other; a user-written plot on either side wins over an automatic one.

## Rollout

1. Merge and restart (the migration only adds columns).
2. Run the backup, then the dry run. Read the sample together before writing anything.
3. Run the fill.

The dry run is also the first real use of the new Hardcover query. `cached_tags` has no documented format, so
an unexpected one gives no tags rather than an error.
