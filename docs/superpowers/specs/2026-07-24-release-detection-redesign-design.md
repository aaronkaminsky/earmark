# Release Detection Redesign — Design Spec

**Date:** 2026-07-24
**Status:** Approved design, pre-implementation
**Parent context:** ROADMAP.md backlog item — "Release detection misses most real books" (investigated 2026-07-23/24, root cause found but fix deferred pending a design decision)

## Problem

`runReleaseCheck` (`app/lib/releases.server.ts`) checks each actively-followed series for new entries by calling each provider's `searchWorks({ title: series.name, author: topAuthor })`. This searches the provider's full-text title index for the *series name*, so a candidate only ever surfaces if its own title happens to contain the series name — true for almost no well-titled series. Confirmed live on "The Singing Hills Cycle": 4 real, in-print books never surfaced.

Live-tested during this design (using the app's configured Google Books API key) whether `seriesInfo` could replace this approach: queried 5 real series (Singing Hills Cycle, Dresden Files, Shadows of the Apt, Mistborn, Harry Potter) — `seriesInfo` was `null` for every real numbered volume, populated only on omnibus/collection editions (which the existing filter already excludes). No provider gives reliable book-series metadata. The fix has to be structural: stop searching by title, search by author, and do the relevance filtering in a post-filter instead of relying on the search query to do it.

## Scope

Book series only. Movie/TV series detection (via TMDB or similar) has no existing provider scaffolding and is a separate, later project — explicitly out of scope here. Foreign-language edition filtering is a separate existing backlog item, untouched by this change.

## Decisions

| Topic | Decision |
|---|---|
| Search strategy | Search by author only; drop the series-name-as-title search term entirely. Relevance is now decided entirely by the post-filter. |
| Author scope | Search **all** of a series' tracked authors (up to 3, from `seriesAuthors()`), not just the most frequent one — better recall for co-authored/ghostwritten series, at the cost of ~3x provider calls per follow (mitigated by the existing 7-day provider cache; this is a weekly background job over a personal library's active follows). |
| Result window | Raise per-provider result cap from 10 to ~25 for author-only queries, since the query is no longer narrowed by title and an author's backlist can be large. |
| Query ordering | Request newest-first from providers where supported, to bias the result window toward recent books: OpenLibrary `sort=new` (confirmed strictly newest-first via live test); Google Books `orderBy=newest` (confirmed only roughly newest-first via live test — not relied on alone, hence the raised result cap). |
| Recency filtering | **None.** Considered and rejected: a hard "reject candidates older than the series' latest tracked book" gate would risk silently dropping real, unread older volumes precisely because the user's catalog is still mid-cleanup and known to have data-quality gaps (missing books, and prior real bugs in `first_publication_year` data — see PR #16). Given recall is the explicit priority, no candidate is ever excluded for being old. |
| Surfacing recent items | Publication year (when known) is used only as a **display sort hint** in the release review queue — never as an admission filter — so real new releases tend to float to the top without risk of hiding anything during cleanup. Revisiting a real recency *filter* is left as a future backlog item, once the catalog is more complete and consistently dated. |
| Accepted noise trade-off | An author actively writing two unrelated ongoing series (e.g., one series' author also writes another followed series) will now produce cross-series false positives in the review queue. Accepted: the existing `release` review queue (new/seen/dismissed states) already absorbs this at the cost of one dismiss-click per false positive. |

## Provider interface change

`MetadataProvider.searchWorks(q: { title: string; author?: string })` → `searchWorks(q: { title?: string; author?: string })`. `title` becomes optional. The two other call sites (`resolve.server.ts` import matching, `_app.add.tsx` manual add-search) are unaffected — they always pass `title`. Only `releases.server.ts` calls it author-only.

Each provider builds an author-only query when `title` is absent:
- **OpenLibrary** (`app/providers/openlibrary.server.ts`): `author:"<name>"` with `&sort=new`, `limit=25`.
- **Google Books** (`app/providers/googlebooks.server.ts`): `inauthor:"<name>"` with `&orderBy=newest`, `maxResults=25`.

## `checkFollow` changes (`app/lib/releases.server.ts`)

- For each of the series' tracked authors (from `seriesAuthors()`, up to 3), call `searchWorks({ author })` (no `title`) against every provider. Merge and dedupe candidates by `provider|externalId` as today.
- If a series has no tracked authors at all (should not normally happen), skip the search for that follow rather than erroring.

## Post-filter (`isSeriesEntry`) changes

Existing checks are unchanged: media type must match, author must be one of the series' tracked authors, must not already exist in the library (`matchKey` check, both raw and parenthetical-stripped title), must not match the collection/omnibus regex, must not be an exact match to the series name or a "SeriesName N" pattern, must not contain ≥2 known series titles as substrings (omnibus detection).

The old `inSeries` gate (`c.seriesName` matches series name, OR normalized title contains normalized series name) is kept as a signal but is no longer the sole admission requirement — with author-only search, a candidate that fails this substring/seriesName check is **still admitted** as long as it passes every other existing check (right author, not a dupe, not detected noise). This is the core behavior change: previously, failing this check rejected the candidate; now it does not.

## Sort hint (`listReleases`)

`listReleases`'s `ORDER BY` gains `r.publication_date` as a tiebreaker: within the existing `state` grouping (new → seen → added → dismissed), rows sort by publication date descending (nulls last) before falling back to `created_at DESC, id DESC`. Purely a display-ordering change — does not affect what gets inserted into the `release` table.

## Testing

- **`releases.test.ts`:** the existing "provider failure on one follow" test currently branches its stub provider on the `title` param — update it to branch on `author` instead, since `title` is no longer sent for release checks. All existing noise-filter tests (omnibus, collection, exact-name, "SeriesName N") stay as regression coverage — that logic is unchanged. New test: a same-author candidate whose title does *not* contain the series name and has no `seriesName` field (the actual bug-fix case, e.g. "Twelve Months" for "The Dresden Files") is now admitted. New test: a release credited to the series' 2nd/3rd tracked author (not just the top one) is found. New test: `listReleases` orders multiple "new" releases by publication date descending.
- **Provider tests (`openlibrary.test.ts`, `googlebooks.test.ts`):** new cases for the author-only query shape — `author:"..."` / `inauthor:"..."` with no title term, `sort=new` / `orderBy=newest`, raised result limit.

## Acceptance

Run a release check against a real followed series known to have missed real entries under the old logic (e.g. "The Singing Hills Cycle") and confirm its actual published books now surface in the review queue.
