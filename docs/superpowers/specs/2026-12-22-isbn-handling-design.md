# ISBN handling — design

## Why

Adding "The Adventure Zone: The Eleventh Hour" by hand with ISBN 9781250793792 sent the user to
"Here There Be Gerblins" three times, with no explanation. Causes:

- The typed ISBN had a wrong check digit; the app accepted it.
- Add-by-hand also looks up the other form of a typed ISBN; 13→10 drops the check digit, giving
  1250793793 — The Eleventh Hour's real ISBN-10, which had been stored on Gerblins.
- It got there because search-adds store the first ISBN-13 and the first ISBN-10 from the
  provider's list independently; Open Library lists ISBNs of every edition it groups, including
  wrong ones. 354 live editions had mismatched pairs (cleared live 2026-12-22, list in
  `data/isbn-cleanup-2026-12-22.tsv`).
- When a typed ISBN matched, the app silently opened the other book.

The user approved three code fixes.

## Approaches

Considered: (a) validate check digits everywhere `cleanIsbn` is used (imports, language guess) —
rejected, it would silently drop ISBNs in import paths with unknown effects; (b) **chosen**: check
digits only where the user types an ISBN (add by hand), pair ISBN-10 with ISBN-13 only on search-add,
and explain the duplicate instead of redirecting.

## Design

1. **Search-add pairing** (`ingestCandidate`): store the first valid-length ISBN-13 as today; store an
   ISBN-10 only if it is the ISBN-10 form of that ISBN-13. With no ISBN-13, store the first ISBN-10 as
   today. Matching an existing work by ISBN is unchanged.
2. **Typo check** (add by hand): a typed ISBN with a wrong check digit (or wrong length) is rejected
   with `That isn't a valid ISBN — check the digits.` (replaces `That isn't a valid ISBN.`). New
   helper `isValidIsbn` in `app/lib/normalize.ts` (ISBN-10 mod 11 with X; ISBN-13 mod 10).
3. **Duplicate notice** (add by hand): when the ISBN (either form) is already in the library, stay on
   the form (fields keep their values), show `That ISBN is already on <title>.` with a link
   `Open that book` (to `/works/:id`) and a submit button `Add anyway without the ISBN`, which re-posts
   the form adding the book with no ISBN. `addBookByHand`'s return shape is unchanged.

## Non-goals

No migration; no change to import/scan paths; `findByIsbns` matching unchanged.

## Left to the builder

Styling of the notice (match the existing error alert placement, neutral not red).
