# Plots on Releases and a creator's backlist: design

## Why

Those two lists are where the user decides what to add, from little more than a title. Book pages have had
plots since 2026-12-22; books not yet added have none, and no page to show one on.

Measured 2026-12-23: 48 rows waiting (38 backlist, 10 Releases). Open Library alone has a usable plot for 14
of its 42; all 42 have ISBNs to ask Hardcover with.

## Approaches

- **A. Look up in the background and save with the row (chosen).** Lists can be skimmed; plots appear by themselves.
- **B. A "Show plot" button per row.** Less to build, but a click and a wait for every book.

## Design

- A row shows two lines of plot, "more" for the rest, and up to three tags. With no plot it stays as it was.
- Sources: Hardcover (by its book id, else by the row's ISBNs), then Open Library, then the description Google
  Books sent with its own search result. Same cleanup as book pages.
- Looked up when a page is opened with rows not looked up yet, which includes the page shown after "Find their
  backlist" and the pages open during a release check. A row with no plot is due again after 30 days. When a
  source is down the run stops, its rows stay due, and it rests 10 minutes.
- Only rows these lists can show are looked up: not added or dismissed ones, nor a series' own backlist.
- Adding a book carries its plot over, so what was on the row is on the page. The book's own lookup still runs.
- Backlist rows get the "Look up" web link Releases has.

The last three points are the builder's calls.

## Not included

Ratings, page counts, the missing books on series pages, and Google descriptions for rows saved before this.

## Failure modes to avoid

The wrong book's plot; a page waiting on a source; a lookup losing a selection the user has ticked.
