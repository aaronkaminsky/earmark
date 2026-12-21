# Series page: clean list, problem triangle and panel — design

Date: 2026-12-21. Raised by the user after fixing The Losers by hand: on the series page "it is not obvious what these
different fields represent or how to change it". Shaped with mockups (`.superpowers/brainstorm/7359-1797873131/`,
`series-issues-v1.html`, `issue-panels-v2.html`). Two PRs: this is slice 1; slice 2 is Merge inside the panel.
Also in this slice, unrelated: Tidy's count badges by count.

## Why

The series page's Hardcover comparison mixes the series itself with data diagnostics: a grey "· your title" after
Hardcover's title, "position 1 → 2", "⚠ … (matched by title)", a ✓ before linked statuses, and two extra lists below
("Not in Hardcover's list", "In Hardcover's list, not a numbered entry"). The user couldn't tell which side was
Hardcover's and which theirs, what the labels meant, or how to fix them. A wrong confirmed pairing (The Losers Book
One linked to Double Down's Hardcover record) had no fix in the UI at all; it took a database edit.

The user wants the page to show what is in the series, in what order, and its state, and nothing else; a row with a
data problem gets a small warning that opens an explanation and the fixes.

## Goals

- The series list shows each row's number, title and status only. No inline diagnostics.
- A row with a problem shows a small muted-gold triangle (▲), clear but no louder than the page.
- The triangle opens a panel: one sentence on what's wrong, Hardcover and your library side by side, and the fixes.
- Every problem the page can flag has a fix in its panel, including a wrong pairing.
- Your books that match no Hardcover row join the series list (no separate sections), flagged.
- Tidy: a count badge is grey at 0 and orange above 0.

Non-goals: Merge in the panel (slice 2); editing a book's ISBN (future roadmap item; the panel shows it read-only);
changes to the Add / Add all / Dismiss flows, the Contents dialog, collections, or the Hardcover section's Edit.
Anti-goal: the warning outshouting the page, or a permanent triangle the user can't clear (every flag has a fix or a
"this is right" answer).

## Approaches

- **A. Triangle opens a short note**, fixes in ⋯ (mockup A). Light, but too little room to explain a pairing problem
  or offer "pair with a different entry".
- **B. ⋯ becomes the side-by-side panel for every row.** Everything in one place, but ⋯ is the everyday menu
  (status, number, kind, remove, collections) used on clean rows; a big panel for a status change is heavier than today.
- **Chosen: triangle opens the side-by-side panel; ⋯ stays the everyday menu.** The panel only appears where there's
  something to explain. "Use #N" and "Link" move from ⋯ into the panel. (User, 2026-12-21.)

## Design

### The list

- Rows keep today's grouping (main, side stories…), order and # column (`rowNumber`), except that a kept number
  (below) is the row's number, like a number on a book the user gave a kind.
- A row shows: #, ▲ (if flagged), title, status, ⋯.
  - Title: Hardcover's title on a Hardcover row (as today); your book's title on a row that is only yours. The link
    target is unchanged (your book's page when you have it).
  - Removed from the row: the grey "· your title", "position a → b", "(matched by …)", "⚠", and the ✓ before a
    status. "⧉ N copies" stays (it's state).
  - A Hardcover entry not in your library reads "not in library" in grey (was "— missing").
- **Your unpaired books join the list.** Works in today's "Not in Hardcover's list" (`extras`) and "In Hardcover's
  list, not a numbered entry" (`inList`) are placed in their kind's group (no kind = main) at your number, using the
  existing `placeUnlisted`; unnumbered ones go at the end of the group. Both sections are removed. The collapsed
  "Dismissed" and "Hidden" footers stay as they are.

### When a row is flagged

1. **Numbers differ:** a row with your book whose number differs from Hardcover's, on an identity-linked
   pairing (today's `positionDiffers`), unless the user kept their number and Hardcover's number hasn't changed since.
2. **Guessed pairing:** a row paired by ISBN, title or number, not by link (today's `assumed`).
3. **Two of your books on one entry** (today's `duplicate`).
4. **Not in Hardcover's list:** one of your books that pairs with no row (the former two sections), unless the user
   said it's fine.

No triangle on: Hardcover entries not in your library, dismissed or hidden entries, contained/typed stories, rescued
rows (as today, these never showed a number difference).

### The triangle and panel

- ▲ is a button the size of the text, muted gold, with an accessible name ("Problem with <title>") and a tooltip.
  Clicking toggles the panel directly under the row, inside the page (not a modal). One panel open at a time.
- Panel: a sentence saying what's wrong, then two columns, **Hardcover** and **Your library** (case 3: **Your book A** /
  **Your book B**), then the fixes. Values that disagree (number) are highlighted. Columns stack on a narrow screen.
  - Hardcover column: title (links to the hardcover.app book page in a new tab, marked ↗), number, release year.
  - Your library column: title (links to the book page, same tab), number, status, ISBN (read-only), how it's paired
    ("your link" or "title / ISBN / number — a guess"), and "Also in <series> #N" when it's in another series.
- Sentences (copy may be polished by the builder, meaning kept):
  1. "You have this at #A; Hardcover numbers it #B."
  2. "Paired by <title | ISBN | number> only, not confirmed." (+ "Your book is linked to a different Hardcover record
     (<title>)." when it has a link to a book not on this list's rows, if known.)
  3. "Two books in your library both match this entry. Usually one is a duplicate."
  4. "This book is in your series but not in Hardcover's list for it."

### Fixes

| Fix | Where | What it does | New? |
|---|---|---|---|
| **Use #B** | 1 | Sets your number to Hardcover's (today's `compare_position`). | moved from ⋯ |
| **Keep #A** | 1 | Your number is deliberate: the triangle clears and the # column shows your number. Holds until Hardcover's number for that entry changes. | new |
| **Yes, same book** | 2 | Confirms the pairing (today's `compare_link`). | moved from ⋯ |
| **Not this book** | 1, 2, 3 (per book) | Unpairs: removes your book's link to this entry, and stops ISBN/title/number pairing from putting it back on this entry. The book then shows as case 4. | new |
| **Pair with…** | 1, 2, 4 | Pick a Hardcover entry of this series (a select listing # · title, like today's `compare_pair`); links your book to it, replacing its links to other entries of this list (`linkWorkToMember`). An entry already linked to another of your books gives today's error. | new on 1, 2 (exists for 4) |
| **It's fine, keep it** | 4 | The book belongs in this series though Hardcover doesn't list it; the triangle clears. | new |
| **Remove from this series** | 4 | Today's `remove_work`. | moved |
| Open each book | 3 | The titles are links; no Open buttons. | — |

"Not this book" and "Pair with…" on a row with a "Keep #" or "It's fine" answer clear that answer. Each fix posts and
keeps the scroll position, like the page's other row forms.

The ⋯ menu keeps everything else it has today (status, mark read up to here, number, kind, remove, collections,
Contents; Add / Dismiss on entries not in your library), minus Use #N and Link.

### Tidy badges

`Section` and `GapList` in `app/routes/_app.tidy.tsx`: the badge tone is neutral when the count is 0 and accent
when above 0. "Waiting to be published" stays neutral always (it doesn't count toward the badge).

### Roadmap

Add an open item: **Edit a book's ISBN** (and its editions), shown read-only in the series panel today. Add slice 2
(Merge inside the "two books on one entry" panel) as an open item. Move this slice to done when shipped.

### Rules the builder check asked for (my calls, 2026-12-21)

- **Flags exist only when the comparison is loaded** (cached or after Load). No comparison, no rows, no triangles.
- **"Not this book" is a fact about the book, not the series.** It deletes your book's Hardcover link to that entry's
  book (wherever it applies) and records a (work, Hardcover book) exclusion that every pairing pass in
  `compareSeries` honours for that Hardcover book only: identity (link and ISBN), title, number, and the fallback
  passes. The book can still pair with any other entry.
- **Former "In Hardcover's list, not a numbered entry" works** are flagged as case 4 with their own sentence:
  "Hardcover lists this book in the series, but not as a numbered entry (<reason>: box set / other edition / no
  number)." Same fixes; "Pair with…" replaces their current link to this list (as `linkWorkToMember` does).
- **"Hidden entries get no triangle"** means Hardcover entries you don't have. A row on a hidden or fallback entry that
  holds your book is flagged by the same rules as any other row.
- **Keep #** is keyed by (your book, Hardcover entry) and records Hardcover's number at the time. It stops applying
  when the book pairs with a different entry or Hardcover's number changes. A kept number is the row's number for both
  display and order (`rowNumber`), like a book you gave a kind.
- **It's fine, keep it** is keyed by (series, your book) and applies only while the book pairs with no entry.
- **Two books on one entry:** "Not this book" and "Pair with…" are offered per book. After one is unpaired, the other
  shows by its own pairing (linked, or guessed by ISBN/title/number). Each book's column shows how it is paired.
- **Merges and deletes:** a deleted work's answers go with it. On a work merge, the survivor takes the merged-away
  work's answers where it has none of its own, like `duplicate_dismissal`.

## Left to the builder

- How Keep # and It's fine and Not this book are stored (new table(s) or columns; a migration is expected), as long as
  Keep # releases when Hardcover's number changes, Not this book survives a reload and stops re-pairing, and merges
  or deletes of works don't leave them pointing at the wrong book.
- Panel layout details, focus handling, and the exact tooltip text.
- Whether "Also in" and the linked-elsewhere sentence need a new query or come from data the page already loads.
