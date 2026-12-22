# Collection override — design

## Why

A book gets the collection treatment (a **Contents… (N)** button on the series page, and ticked
stories folding under it as "✓ in <collection>") when it sits outside the main group and either
Hardcover flags it `compilation`, Hardcover lists 0 or 3+ authors for it (the anthology rule), or
the user ticked "Treat as a collection". Hardcover's `compilation` seems to mean "collects issues",
which is true of most comic trades, so books like Criminal: Bad Weekend (stories, 8.5) and Black
Hammer, Vol. 8: The End (unnumbered) get a Contents button they shouldn't. Today the user can turn
the treatment on but never off: `work.treat_as_collection` is a boolean whose false means "follow
Hardcover", and the series-row toggle is hidden when Hardcover already flags the book.

## Goals

- The user can say a book is **not** a collection, overriding Hardcover, and can say it **is** one.
- The control lives in the book's Details form (work page) as one checkbox.
- Untouched books keep following Hardcover.

## Non-goals / anti-goals

- Not changing which group Hardcover files an entry in (Bad Weekend stays in stories; Kind → Main
  is the existing fix for that). Grouping runs before library pairing.
- Not changing `containedBookIds` (release alerts count only user-flagged collections today; that
  inconsistency stays, noted for later).
- Anti-goal: saving Details for an unrelated field must not pin a book's collection answer.

## Approaches considered

- **A. Checkbox showing the current answer** (chosen by the user): ticked when the book gets the
  collection treatment today; a note when that answer comes from Hardcover; changes save an
  explicit yes/no. A small reset link returns a pinned book to following Hardcover.
- B. Three-way select (follow Hardcover / yes / no): every state visible, but a dropdown rather
  than the checkbox the user asked for.

## Design

### Data

`work` gets a tri-state collection answer: unset (follow Hardcover), yes, no. Migration: existing
`treat_as_collection = 1` becomes yes; everything else unset. (Builder's call how: a new nullable
column replacing the old one is fine; the old column must stop being read.)

### Effective answer

`isCollection(work, member)` = the work's answer if set, else `member.compilation || member.anthology`.
This is the one rule used by the Contents button, contained/typed rows, and the series-row toggle.

### Work page — Details

- Checkbox **Collection of stories**, ticked when the effective answer is yes.
- "Hardcover's answer" for the work page: yes if, in any matched series the work is in, the cached
  Hardcover list (cache only, no network) has the work's linked book as a visible member outside
  the main group with `compilation || anthology`. Otherwise no. Unknown (not linked, nothing
  cached) counts as no. This matches "gets a Contents button today".
- When the answer is unset and Hardcover's answer is yes: grey note "(Hardcover says so)".
- When the answer is set and differs from Hardcover's answer: a small **Use Hardcover's answer**
  control that clears it.
- Save writes the answer only when the checkbox differs from the effective answer shown at load
  (the form carries the loaded value). Otherwise the stored answer is untouched.

### Series page

- The row toggle (Treat as a collection / Not a collection) shows on owned/assumed rows outside
  the main group whatever Hardcover says, labelled by the effective answer, and writes yes/no.
- Saving Contents ticks sets the answer to yes (as today).

### Merge

Merging works keeps the target's answer; if the target's is unset, it takes the source's.

## Left to the builder

Column naming and migration mechanics; where the Hardcover-answer helper lives; exact markup of the
note and reset control, matching the Details form's existing style (e.g. the Unpublished checkbox).
