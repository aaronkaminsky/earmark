# Unpublished books

## Why

Tidy's "no year" list flags books that aren't out yet, though nothing is wrong with them. The user wants them out of
Tidy without forgetting them: when one comes out, they want to notice it, and the year should fill itself in.

## Goals

- A book can be marked Unpublished. Unpublished books leave Tidy's "no year" list.
- A future year (later than this year) also makes a book Unpublished.
- The app notices when an Unpublished book comes out, fills in its year, and lists it in Tidy under
  "Newly published" until the user marks it seen.

Non-goals: expected full dates, release notifications outside the app, changes to series pages or Next up.
Anti-goal: a book silently dropping out of view forever. Every Unpublished book either stays visible as
Unpublished on its page or comes back through "Newly published".

## Approaches considered

- **A. Manual only:** the user sets Unpublished and later types the year. Simplest, but nothing tells them a book is out.
- **B. Manual flag plus a Hardcover check (chosen):** the background release check asks Hardcover about each
  Unpublished book and fills in the year once a release date has passed.
- **C. Due-date reminder:** a future year counts as unpublished and comes back as "due" once the year arrives.
  This catches announced books but not undated ones.

Chosen: B plus C's future-year rule (user, 2026-12-17).

## Design

**State.** Two new `work` columns:
- `unpublished`: a boolean, default false. This is the one source of truth.
- `published_notice_at`: text, null until the book comes out.

Saving a year later than the current year sets `unpublished`. The migration flags existing works with a future year
(7 today, e.g. *DCC: Crocodile*, 2027).

**Editing.** The work page's Details form gets an "Unpublished" checkbox beside First published.
- Saving with it ticked sets the flag, and the year may stay empty.
- Unticking it clears the flag, unless the year is still in the future.
- The page's summary line shows "Unpublished" (and the expected year, if any) where it shows "No year" today.

**Coming out.** A new step at the end of each release check run, which uses the existing Hardcover client:
1. Collect the Unpublished works with a Hardcover id, then fetch their `release_date` / `release_year` in one
   batched query. This needs a new `booksById` on the series source.
2. Date on or before today: set the year, clear `unpublished`, and set `published_notice_at`.
3. Date in the future: set the year to that date's year and keep the flag.
4. No Hardcover date, or no Hardcover id: once the work's own year is on or before the current year, clear the
   flag and set the notice. That's C's "due" path, so a book with a year never stays Unpublished silently.
   With no year and no date, nothing changes, and the book stays visibly Unpublished on its page.

Hardcover failures fail soft, as the rest of the check already does. Missing or expired token means the step is
skipped.

**Tidy.**
- "No year" leaves out Unpublished works.
- A new "Newly published" list shows works with `published_notice_at` set, each with a **Seen** button that clears
  it. It counts toward Tidy's badge.
- A collapsed "Waiting to be published" list shows every Unpublished work, with its expected year if any. It does
  not count toward the badge. It's where an undated book stays findable. (My call; it serves the anti-goal.)

## Left to the builder

The exact placement and wording in the Details form, test fixtures, and the query shape for `booksById`.
