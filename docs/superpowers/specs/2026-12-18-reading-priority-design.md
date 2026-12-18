# Reading priority

## Why

Now's Up next is where the user picks what to read next, and what to act on early: the top few go in the library cart, or get
bought if they can't be borrowed, so they're ready in time. With 193 want-to-read books, the user wants to curate what
shows on the list and above the fold. They don't need exact ordering.

## Today

- Up next shows one row per followed series, giving that series' next book. Rows are ordered most recently read series
  first, and Now shows the top 5 ("See all N" links to the Series page).
- Books outside any series never appear (24 of the want-to-read books), and neither do books in series the user doesn't follow.

## Goals

- **Keep the default order** above (the user: "a good default").
- **Just-released books move up.** A want-to-read book released in the last three months moves up. A series book only
  qualifies when it's that series' next book. A book with no series qualifies on its own, which is how series-less books
  appear by default.
- **One priority setting per library book:**

  | Priority | Effect on Up next |
  |---|---|
  | **High** | Pulled to the top. Included even when it isn't a series' next book, or has no series. |
  | *(blank)* | Default placement |
  | **Low** | Sunk to the bottom of the list |
  | **Snoozed** | Left off Up next |

- **Where it's set and found:**
  - It can be set from an Up next row and from the book page.
  - Snoozed books (and any priority) can be found with a Library filter.

## Non-goals and anti-goals

- **Non-goals:** exact positions or drag-to-reorder (a hand-ordered queue can be added later without undoing this), and
  priority on books not in the library.
- **Anti-goal:** a book silently gone. Snoozed is visible on the book page and filterable in the Library.

## Approaches considered

- **A. One priority setting per book (chosen).** Up next is built as today and then reshaped. It's simple, and it sits
  beside status and rating.
- **B. A hand-ordered queue.** Exact positions, but more to maintain and build. The user isn't sure they want that control.
- **C. A scoring formula.** Flexible, but hard to predict, which works against curating above the fold.

The user picked A on 2026-12-18. They also folded snooze into the same setting rather than a separate flag: one control,
and no contradictory "High and snoozed" state. The names are High / blank / Low / Snoozed.

## Design

**Storage.** `library_entry.priority` is text: null, `high`, `low` or `snoozed`. The setting lives with status and rating,
because it describes the user's copy. Books without a library entry (Hardcover-only next books) have no priority.

**Up next order** (`nextUpWidget`):
1. **High:** every book set to High, read or not, other than done. Included whether or not it's a series' next book.
   Most recently set first.
2. **Just released:** a series' next book that came out in the last three months, plus a want-to-read book with no series
   that did. Newest release first.
3. **Default:** the remaining series rows, in today's order.
4. **Low:** books set to Low, wherever they would otherwise be.

Snoozed books never appear. A series whose next book is snoozed shows no row; Up next does not skip ahead to a later
volume. One book never appears twice: a High book that is also its series' next book takes the High slot only.

**"Released in the last three months"** uses the most specific date the app knows (my call):
- a release-tracker or Hardcover date, or the date the Unpublished check saw it come out;
- otherwise, a year equal to this year counts as recent from January to March only;
- an Unpublished book never counts.

**Now page.**
- Up next shows the top 5 as today. A "Show all N" control expands the rest in place, replacing the Series-page link,
  since the list is no longer only series.
- Each row with a library book gets a small menu: High / Low / Snooze / Clear.
- Rows are keyed by work (or by series, for a book only Hardcover lists).

**Book page.** A Priority select in the "Your copy" area offers blank, High, Low and Snoozed.

**Library.** A `priority` filter (any / High / Low / Snoozed) beside status and type, added to `LIBRARY_QUERY_PARAMS`.

## Left to the builder

Row menu markup, labels for the "why it's here" hint (e.g. "new", "you set High"), and the exact query that finds
release dates.
