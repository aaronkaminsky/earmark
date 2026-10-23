# Metadata sources for series membership: measured 2026-10-23

**Question.** For the series this library follows, which source gives *positive evidence* that a book belongs to series X at position N, and lists the newest entries? No wired provider does today. That is why a series follow is driven by author search plus recency, and why the inbox fills with same-author books from other series (see the ROADMAP's triage-inbox and research items).

**Method.** Throwaway scripts outside the app. The sample was all 26 active series follows: 175 library books, 174 with an ISBN, 8 of the series comics. Each source was asked to find the series from the library's own ISBNs, then list the series' members. The library's books are partial ground truth: a good source must contain them and should list books the library does not have yet.

## Result

| Source | Series found | Members with positions | Newest entries | Verdict |
|---|---|---|---|---|
| **Hardcover** (GraphQL, free account token) | **26 / 26**, including all 8 comics | yes, except Dragaera (deliberately unpositioned) | yes, plus announced titles with dates | **Adopt** for series membership |
| Open Library series (`series_key` on search) | 7 / 26 | yes, clean | yes | Excellent where present, but too sparse; possible keyless fallback |
| ComicVine (free key) | finds the runs | no series grouping | n/a | Reject: each printing, translation and collection is its own "volume" (8 × "Runaways") |
| ISFDB | — | — | — | Unreachable: Cloudflare 521 on three attempts over ~2 hours |
| Google Books, keyless | — | — | — | Every query `429` immediately, so no operator path without a key |
| LibraryThing | not probed | | | Believed retired; not verified |

### Hardcover, per series

After the two selection rules below, the series chosen matched the followed series in all 26 cases. *Canonical / count* is canonical members found against Hardcover's own `primary_books_count`.

| Followed series | Hardcover series | Canonical / count | Library books matched |
|---|---|---|---|
| A Thursday Murder Club mystery | Thursday Murder Club | 6 / 6 | 4 / 4 |
| Children of Time | Children of Time | 4 / 4 | 4 / 4 |
| Codex Alera | Codex Alera | 6 / 6 | 6 / 6 |
| Descender | Descender | 6 / 6 | 6 / 6 |
| Dungeon Crawler Carl | Dungeon Crawler Carl | 9 / 9 | 8 / 8 |
| Gideon Falls | Gideon Falls | 6 / 6 | 6 / 6 |
| Shadows of the Apt | Shadows of the Apt | 10 / 10 | 10 / 14 |
| The Dresden Files | The Dresden Files | 19 / 19 | 10 / 19 |
| The Murderbot diaries | The Murderbot Diaries | 8 / 8 | 5 / 5 |
| The Singing Hills Cycle | The Singing Hills Cycle | 8 / 8 | 6 / 7 |
| Mars Trilogy, Silo, Final Architecture, Kingkiller, Bioforms (as "Dogs of War"), Age of Madness, Hexslinger, Jack Reacher (31 / 31) | same | complete | all or nearly all |
| Dragaera | Dragaera | 36 members, **no positions** | membership only |
| Criminal, Ascender, Black Hammer, Locke & Key, Paper Girls, Revelation Space, Runaways | found | partial positions | comic collected-edition titles differ from the library's |

**Releases it would have caught.** In each series, canonical books newer than the newest one in the library:
- *The Impossible Fortune* (Thursday Murder Club #5, 2025)
- *A Rope of Thorns* (Hexslinger #2)
- *Five Gears in Reverse* (Criminal, 2026)

It also lists announced books with dates, such as *The Judgement of Needles* (2027) and *The Doors of Stone* (2030). One likely false positive: a 2015 "Locke & Key" that looks like an omnibus. Compare the author-search sweep, where 563 of the inbox's 1,095 rows came from series follows before the recency rule cleared them (ROADMAP, triage-inbox item).

## What it takes to use Hardcover well

1. **Raw member lists are noisy.** Translations, box sets and omnibuses sit at the same position as the real book: the Thursday Murder Club has six entries at position 1. Rule: for each whole-number position, keep the **non-`compilation` book with the highest `users_count`**. The canonical book has thousands of readers and the duplicates have 0–6. After this rule, the canonical count matches `primary_books_count` in most series.
2. **An ISBN can belong to several series.** These include the main series, an umbrella ("First Law World", "Marvel's Mightiest Heroes Graphic Novel Collection") and spin-offs ("The Dresden Files Graphic Novels"). Choosing by most ISBN votes picked the Graphic Novels series for Dresden, and preferring the larger series picked umbrellas. Rule: **choose by similarity to the series name the app already has**, then by votes. That chose the right series for all 26.
3. **Names differ.** "Bioforms" is "Dogs of War", and "The Silo trilogy" is "Silo". So the app should store the chosen Hardcover series id on the series, not re-resolve it from the name each time.
4. **Some series have no order.** Dragaera's members are all there, without positions. The app should accept members as members and leave `position` null, as it already does for Dragaera.
5. **Comics match on collected-edition titles.** "Criminal Vol. 4: Bad Night" versus the library's "Criminal Volume 3" needs volume-number-aware title matching, or matching by ISBN instead of title.

**Practicalities.**
- Personal account token, read from `HARDCOVER_API_TOKEN`.
- Documented limit of 60 requests a minute. One series resolve is a few ISBN lookups plus one series query, roughly 6 requests.
- The API is labelled beta. Review its terms and token lifetime before building on it.
- A shared deployment (the multi-user goal) would need a token per deployment.

## Recommendation

1. **Build a Hardcover series-membership provider**, scoped to series follows. It would:
   - resolve each followed series to a Hardcover series id once, using rules 2 and 3, and store the id;
   - make the series release check "canonical members (rule 1) that are not in the library", instead of author search plus a recency cut;
   - surface announced books as upcoming.

   Author follows keep the existing author search, because Hardcover does not change that question.
2. **Keep Open Library series data as a keyless fallback**, only if running without a Hardcover token matters. At 7 of 26 it cannot carry the feature alone.
3. **Drop ComicVine and ISFDB from consideration.** Close the Google Books "operator precision" question: the keyed path ignores operators and the keyless path is rate-limited to nothing.

Scripts and raw results were kept outside the repo, since they were throwaway work, and are not needed to act on this.
