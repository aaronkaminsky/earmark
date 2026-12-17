# Kinds of book in a series — design

Date: 2026-12-16. Comes from the user's notes of 2026-12-15 and the data audit of 2026-12-14 (`docs/audits/2026-12-14-data-and-ui-audit.md`, finding 4 and notes 3–4).

## Why

A book in a series today either has a number or is a "no position" data gap. There's no way to say "this belongs to the series but isn't one of the numbered books", let alone what kind of book it is. Two things the user hit:

- **Dungeon Crawler Carl: Crocodile, Vol. 1** (work 1112) is a new side story. It sits in Dungeon Crawler Carl with no number, so Tidy lists it as a gap. Tidy also pairs it with *Dungeon Crawler Carl* (work 779) as a possible duplicate, and the only answer offered is "Keep this one", which merges them.
- For books outside the main numbering, the user doesn't know what number to give, and doesn't want to give one.

Measured 2026-12-16 on a backup copy: **132 memberships have no number.** In matched series, Hardcover's grouping puts 72 of them outside the main series: 55 short stories or novellas (Old Man's War 20, Dresden 15, Revelation Space 5, Dresden Graphic Novels 5…), 11 other books, 6 spinoffs. Tidy's "Series links with no position" list is mostly these, which buries the real gaps (Baltimore, Black Science, Moon Knight).

The user's decisions:

- **The user says what kind of book it is**, not just "no number".
- **Just the group for now.** A spinoff doesn't get its own sub-series name or numbering. If more cases need that, it's reconsidered then.
- **Store the kind on the book's membership of the series** (approach below), with the three placement calls below.

## Goals

1. **A kind per membership** (`series_work`): one of
   - **Main series**;
   - **Side story / spinoff**;
   - **Short story or novella**;
   - **Other book in this world** (companions, guides, art books).

   Unset is allowed and is the starting state for every existing membership.
2. **Kind and number work together.** Any kind can have a number, for reading order. Only a main-series book (or one with no kind set) with no number is a data gap.
3. **The series page groups by kind**, using the same four headings it already uses when Hardcover groups a series: "Main series", "Spinoff: …" (shown here as "Side stories"), "Short stories & novellas", "Other books in this world".
   - **Matched series:** a book whose kind is set goes to that group, whatever Hardcover's grouping says (the user's choice wins). A book with no kind set stays where Hardcover's grouping puts it, as today.
   - **A book not in Hardcover's list** with a kind set moves out of "Not in Hardcover's list" into that group, keeping a small "not in Hardcover's list" tag.
   - **Unmatched series** (no Hardcover comparison): the Books list, today one flat list, is grouped by kind with the same headings. Unset counts as main series.
4. **Progress and Next up follow the groups.** The main series' progress counts main-series books only. Next up is the next unread main-series book; once the main series is done, the first unread book in the other groups, as the matched view already does. This applies to unmatched series too, and to Now's Up next, which reads the same answer.
5. **Where the kind is set:**
   - the series page row menu (⋯), in both the matched and unmatched views: "Kind: Main series / Side story / Short story or novella / Other book in this world";
   - the book page's Series section, next to each series' number;
   - each row of Tidy's "Series links with no position", as a quick "Set kind" (choosing anything but main series clears the gap; choosing main leaves it, since it still needs a number).
6. **Tidy's "Series links with no position"** lists only memberships whose kind is unset or main series.
7. **A one-time pass** sets kinds on today's unnumbered, unset memberships from Hardcover's grouping, for matched series, where Hardcover puts the book outside the main series.
   - It runs as a script in `scripts/` (kept as a record, per the project's convention), on a backup first.
   - **It lists what it would set before it sets anything**, and the user strikes rows from the list. Known wrong suggestions: Black Science Vol. 6 and Baltimore *The Plague Ships* are main-series volumes, not spinoff/other.
   - It never touches a membership that has a number or a kind already.
8. **"Not a duplicate" in Tidy, per book.** Each book in a possible-duplicate group gets "Not a duplicate" beside "Keep this one". It takes that book out of the group: it is recorded as different from every other book in the group. A group left with one book disappears. So with three books where two are the same, the user takes out the odd one and then presses Keep; with two books, either button clears the pair (the Crocodile case). Today "Keep this one" merges every other book in the group into the kept one, which stays as is.
9. **The Series list's "N unread" badge** counts main-series books first. When the series also has unread books of another kind, it adds the total: "1 unread (21 total)" for Old Man's War (1 main, 20 short stories). When every unread book is main series (or none has a kind set), it shows only "N unread", as today. Decided by the user 2026-12-16.

## Non-goals

- A sub-series name or second number for spinoffs (Crocodile #1, #2). Reconsidered if more examples appear.
- Changing Hardcover's grouping rules, or what the release check suggests.
- Kinds for books outside any series.
- Fixing the audit's other findings (issue/volume mixing, same number twice, misfiled books). Separate work.

## Anti-goals

- **Silently reclassifying.** Nothing sets a kind without the user choosing it, except the one-time pass, which the user reviews first.
- **A kind making a book disappear.** Every book in the series still shows somewhere on its page; a kind only moves it between groups.
- **Losing a number.** Setting a kind never clears a number.
- **Merging by accident.** "Not a duplicate" sits beside "Keep this one" and is visually distinct from it.

## Constraints

- One migration (next is `0019`): a nullable `kind` text column on `series_work` with the four values, and a small table for dismissed duplicate pairs.
- SQL takes values as bound parameters. Paper palette (gray, orange), WCAG AA in light and dark.
- Page loads read only the cache; no Hardcover request on page load (existing rule).
- e2e tests use reserved fixture books (`app/providers/fixture.server.ts`); they don't depend on other specs' data.

## Approaches

1. **Kind on the membership (`series_work.kind`). Chosen.** A book's kind is about its place in a series: a book can be in two series (already true in the library), and a story can be a novella in one and a numbered entry in another. The number lives on the membership for the same reason.
2. **One kind per book (`work.kind`).** Simpler, but wrong as soon as a book is in two series.
3. **Read the kind from Hardcover, add only a "no number" flag.** The user rejected "no number" alone; it also does nothing for series without a Hardcover match, or for books Hardcover doesn't list.

The user approved approach 1 and the placement calls (where it's set, unset counts as main, the reviewed one-time pass, books not in Hardcover's list move into their group with a tag) on 2026-12-16.

## Left to the builder

- Storage values for the four kinds; the group kinds already in code are `main`, `spinoff`, `stories`, `other` and are the natural choice.
- The exact controls (a select in a menu or a small form), within the existing RowMenu and EditSection patterns.
- How the one-time pass presents its list and takes the strikes (for example a dry run writing a list, and an apply step taking excluded ids).
- How the dismissed-pairs table is keyed (an unordered pair of work ids), and what merging or deleting a work does to its dismissals.

## My calls (from the builder check; the user can overrule any)

- **A dismissal is stored per pair** of books. A group shows the books that still have an undismissed pair with another book in it; a book that later joins the group shows with the books it hasn't been dismissed from.
- **Side stories in a matched series:** a book whose kind is set to Side story goes to an unnamed "Side stories" group placed after any Hardcover-named "Spinoff: …" groups. A book with no kind set stays in whatever named spinoff group Hardcover gives it. No attempt to guess which named spinoff a user-set side story belongs to.
- **Order inside a group:** numbered books by number, then unnumbered books by first publication year, then title. A book set to Main series with no number sits after the numbered main books (and stays a gap).
- **Next up and progress, matched and unmatched alike:** progress per group counts that group's books. "Last read" for the main Next up is the last-read *main-series* book. Next up is the next unread main book after it, else the first unread main book; once the main series is all done, the first unread book in the other groups, in the order Main → Side stories (named spinoffs first) → Short stories & novellas → Other. Now's Up next uses the same answer; when it comes from a non-main group, it shows that group's name, as matched series already do.
- **Which rows take a kind:** rows backed by exactly one library book: owned, assumed, and books Hardcover hid or tagged that were moved into Other because you own them (a set kind overrides that placement). For a contained or typed story, the kind belongs to the collection's row, not the story. A duplicate row (several books on one Hardcover entry) offers no kind until it's resolved. Rows with no library book have no membership and no kind menu.
- **The one-time pass reads only the cache.** It makes no Hardcover request; a series whose list isn't cached is listed as skipped. Mapping: Hardcover's stories → Short story or novella, other → Other, spinoff → Side story; a hidden or anthology book moved into Other → Other, with its reason shown in the list; unnumbered books Hardcover places in the main group are left unset. It covers every unnumbered, unset membership in matched series and lists only those it would change.
- **Merges:**
  - **Merging two books** where both are in the same series: the kept book's kind wins; if it has none, it takes the other's.
  - **Merging two series:** a moved membership keeps its kind, and the same rule applies when the book is already in the target series. The series-merge undo snapshot records kinds too, so undo restores them.
  - **Dismissed duplicate pairs:** they follow a merged book, and are dropped when a book is deleted.
- **An existing Ignore on a "no position" gap stays in force**, whatever the kind.
- **Book page:** the kind is always editable, and saved with the number in one form per series.
