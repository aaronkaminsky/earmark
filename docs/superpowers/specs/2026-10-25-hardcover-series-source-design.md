# Hardcover series source: design (slice 1 of 2)

**Why.** A series follow finds releases by searching providers for the series' top three authors, then guessing membership with `isSeriesEntry`'s title heuristics. No wired provider knows which books are in a series. The research in `docs/superpowers/research/2026-10-23-metadata-sources.md` (PR #64) measured Hardcover against all 26 active series follows. It found the right series for all 26, with positions and the newest and announced books, once two selection rules are applied.

**Two slices.** A review pass from the viewpoint of someone spending an afternoon making every series exactly complete and every book deduplicated produced more needs than one feature should carry. The user chose to split it:
- **Slice 1 (this spec)** links series and books to Hardcover by identity, drives series-follow releases from it, and lets the user see and correct the series match.
- **Slice 2 (its own spec, next)** is the per-series comparison view: owned, missing, extra, duplicate and mis-positioned books, with actions. Slice 1 stores what slice 2 needs.

## Decisions (locked with the user, 2026-10-25)

- **A matched series takes its releases from Hardcover only.** Author search is the fallback for unmatched or unlinked series, a missing token, a rejected token, and Hardcover outages.
- **Every missing canonical book is surfaced, with no recency floor**, plus announced books with their dates. Dismissals already persist per follow, so a long series is a one-time triage.
- **Books at fractional positions** (novellas, prequels, short stories) are included when the canonical book there has at least 100 readers.
- **"Owned" is decided by identity first.** Library works are linked to Hardcover books by ISBN. A position match only counts for a work with no Hardcover link, so a mis-positioned library book cannot hide a missing one.
- **The series page shows the match on every series, followed or not.** It offers Unlink, **Match now**, and **Use this Hardcover series**, which takes a pasted URL or id to correct a wrong match.
- **Creator follows are unchanged.**

## Hardcover facts this design relies on

GraphQL at `https://api.hardcover.app/v1/graphql`, `authorization: Bearer <token>`. As of 2026-10-23: 60 requests/minute, burst 10, 5,000 requests/day; the user's token expires 2027-10-23; the API is beta.

Queries used, all verified live by 2026-10-25:
- **Book by ISBN:** `editions(where: {isbn_13|isbn_10: {_eq}}, limit: 1) { book { id book_series { position series { id name slug primary_books_count } } } }`.
- **Series members:** `series_by_pk(id) { id name slug book_series { position book { id title release_year release_date compilation users_count contributions { contribution author { name } } } } }`. `contributions` also lists translators, so authors are the entries whose `contribution` is `"Author"` or null.
- **Series by slug:** `series(where: {slug: {_eq}}, limit: 1) { id name slug }`. A series page URL is `https://hardcover.app/series/<slug>`.

## Components

### `app/lib/series-match.ts`: pure, no I/O

- `canonicalMembers(entries: RawSeriesEntry[]): SeriesMember[]`. Builds the canonical book list:
  - For each exact `position`, keep the non-`compilation` book with the highest `users_count`. Translations and box sets share positions and have few readers.
  - A canonical book at a **fractional** position (novellas, prequels, short stories such as 4.5 or 0.1) is kept only if it has at least `FRACTIONAL_MIN_READERS = 100` readers. Measured on 2026-10-25 across the 26 followed series: of 84 fractional canonical books, this keeps 33. It keeps every real novel and novella (*Chasm City* 631, the Prefect Dreyfus novels, the Murderbot novellas 663–1,432, *The Slow Regard of Silent Things* 1,871). It drops every split volume (*The Name of the Wind, Book 1/2*, *Chasm City part 1/2*) and nearly every stray translation, which have 0–27 readers. What remains borderline (Reacher and Dresden short stories, the Silo serial parts) is dismissed once, like any unwanted release. Whole-number positions have no minimum.
  - If **no** entry has a position (Dragaera), keep every non-compilation book, with `position: null`.
  - Sorted by position, then title.
- `chooseSeries(name: string, votes: SeriesVote[]): SeriesVote | null`. `votes` is every series that the library's ISBNs belong to, each with its vote count.
  - Similarity is the Jaccard overlap of normalized word sets. Words of three characters or fewer, and the stopwords `the, series, trilogy, mystery, cycle, chronicle, chronicles, diaries`, are ignored.
  - Picks the highest similarity, then the most votes. Returns `null` if the best similarity is 0.
  - So an unrelated umbrella series (similarity 0) never wins, and a spin-off loses to the main series. An alias with no overlap ("Bioforms" against "Dogs of War") is `null`. It falls back to author search, and the user can fix it with **Use this Hardcover series**.
- `parseHardcoverSeriesRef(input: string): { id: number } | { slug: string } | null`. Accepts a bare positive integer, a `https://hardcover.app/series/<slug>` URL (with or without `www.`, a trailing slash, a query or a fragment), or a bare slug matching `^[a-z0-9-]+$`. Anything else is `null`.

### `app/providers/types.ts`: new interface

```ts
export interface SeriesMember {
  externalId: string; title: string; authors: string[];
  position: number | null; releaseDate: string | null; releaseYear: number | null;
}
export interface SeriesMatch { externalId: string; name: string; slug: string }
export interface SeriesSource {
  name: string;
  /** Hardcover book id for each ISBN it knows; unknown ISBNs are absent. */
  booksByIsbn(isbns: string[]): Promise<Map<string, { bookId: string; series: (SeriesMatch & { primaryBooks: number })[] }>>;
  listMembers(seriesId: string): Promise<SeriesMember[] | null>; // already canonical; null = the series no longer exists
  findSeries(ref: { id: number } | { slug: string }): Promise<SeriesMatch | null>;
}
```

Series resolution is `booksByIsbn` plus `chooseSeries`, done in `app/lib/hardcover-link.server.ts` (below). The same ISBN lookups also produce the work-to-book links, so resolving and linking cost one set of requests.

### `app/providers/http.server.ts`: POST support

`cachedPostJson(db, provider, url, body, opts)` has the same cache, throttle, timeout, 429 retry ladder and cooldown as `cachedFetchJson`. Both share one internal implementation; this is not a copy. Differences:
- `method: "POST"`, a JSON body and extra headers;
- the cache key is `sha256(url + body)`;
- **401/403 throw `ProviderAuthError`**, a subclass of `ProviderUnavailableError` with a 6-hour cooldown. It therefore flows through `UnavailableProviders` and the existing outage notices.

Hardcover calls use `minIntervalMs: 1100`, which keeps under 60/minute. **ISBN lookups are cached for 30 days**: an ISBN-to-book answer does not change, and slice 2 re-reads them to find duplicates. Series-member queries are cached for 24h.

### `app/providers/hardcover.server.ts`

`hardcoverSeriesSource(db): SeriesSource`, one GraphQL query per method call, or per ISBN for `booksByIsbn`.

The module keeps an in-memory `authRejectedAt`, set on `ProviderAuthError` and cleared on any success. `hardcoverAuthRejected(): boolean` exposes it for the series page. It is in-memory like the existing cooldowns, so a restart re-detects it on the next call.

### `app/providers/index.server.ts`

`getSeriesSource(db): SeriesSource | null`:
- `FIXTURE_PROVIDERS=1`: the fixture series source;
- `HARDCOVER_API_TOKEN` unset: `null`, so the Hardcover path is off and the series page shows no Hardcover line;
- otherwise Hardcover.

`hardcoverApiToken()` is added to `config.server.ts`, following `googleBooksApiKey()`. `outage.ts` LABELS gains `hardcover: "Hardcover"`.

### Data: migration `0011`

Nullable columns on `series`:
- `hardcover_series_id INTEGER`
- `hardcover_name TEXT`
- `hardcover_slug TEXT`
- `hardcover_status TEXT`: `matched` (automatic), `manual` (set by the user), `unmatched` (tried, nothing fit) or `unlinked` (the user unlinked it); null means never tried
- `hardcover_checked_at TEXT`

They are columns, not a table, so `mergeSeries` and `deleteSeries` need no change: the merge target keeps its own match. Undoing a merge restores the source series with null columns, and it re-resolves on its next check.

**Book links** use the existing `external_id` table: `entity_type 'work'`, `provider 'hardcover'`, `value` = the Hardcover book id. Its unique index on `(provider, value, entity_type)` means **one Hardcover book links to at most one library work**. When two library works share a book, which means they are duplicates, the second insert is a no-op. Slice 2 finds such duplicates by re-reading the cached ISBN lookups, not from this table. `mergeWorks` already repoints `external_id` rows to the target (`app/lib/catalog.server.ts:158`, verified), so links survive a merge.

### `app/lib/hardcover-link.server.ts`: linking and resolution

- `linkSeriesWorks(db, source, seriesId)`:
  - For every work in the series **without** a `hardcover` link, take its first ISBN (`isbn_13`, else `isbn_10`) and call `booksByIsbn` in one batch.
  - Insert the links with `onConflictDoNothing`.
  - Returns nothing. The votes come from `resolveSeries`, which makes its own lookups.
  - Works already linked are skipped, so after the first pass this costs nothing unless new works were added.
- `resolveSeries(db, source, seriesId)`:
  - Look up the ISBNs of **all** the series' works, not only the unlinked ones (cached, so repeats are free), linking them as it goes. A re-match after **Match now** therefore has votes. Then `chooseSeries(series.name, votes)`.
  - Store the id, name and slug with status `matched`, or status `unmatched`. Stamp `checked_at` either way.
  - Never overwrites `manual` or `unlinked`. The write is guarded on the current status, so an Unlink or manual set made while the lookups ran wins.
- `setSeriesManually(db, source, seriesId, input)`:
  - `parseHardcoverSeriesRef`, then `findSeries`.
  - On success, status `manual`, then `linkSeriesWorks`.
  - On failure, return an error message for the page and change nothing.
- `unlinkSeries(db, seriesId)`: status `unlinked`; id, name and slug cleared.
- `clearSeriesMatch(db, seriesId)`: all columns null, used before **Match now** re-resolves.

### `app/lib/releases.server.ts`: `checkFollow`

`checkFollow` gains a `seriesSource: SeriesSource | null` argument, threaded from `runReleaseCheck`, `checkSeriesNow` and `maybeStartBackgroundReleaseCheck`, and from their route callers, which add `getSeriesSource(db)`. For a **series** follow, when the source is non-null and the status is not `unlinked`:

1. **Resolve if needed.** That is, when the status is null, or `unmatched` with `checked_at` older than 30 days: `resolveSeries`. For `matched`/`manual`: `linkSeriesWorks`, which picks up newly added works and is cheap otherwise.
2. **If `matched` or `manual`:** `listMembers`. A `null` result means Hardcover no longer has the series (deleted or merged): the series is set to `unmatched` (id, name and slug cleared, `checked_at` stamped) and the follow falls through to author search on this same run. Otherwise insert each member that is **not already owned**. A member counts as owned if any of these holds, checked in order:
   1. **Identity:** a library work is linked (`external_id`) to that member's Hardcover book id.
   2. **Title:** `findWorkByMatchKey(matchKey(title, authors[0]))` hits, or the same with parentheticals stripped (the existing checks).
   3. **Position fallback:** the series has a `series_work` at that exact `position` whose work has **no** Hardcover link. A work linked to a different Hardcover book never claims a position, so a mis-positioned book cannot hide a missing one.
   4. **Already triaged:** a release with that `matchKey` already exists for this follow. This is the existing `onConflictDoNothing`, and it is what keeps dismissals dismissed.

   **No recency floor** on this path, whether sweep or backlist.

   Each row is inserted as `provider: "hardcover"`, `providerRef` = Hardcover book id, `publicationDate` = `releaseDate ?? releaseYear`, and `rawData` = a `WorkCandidate` with `provider: "hardcover"`, `externalId` = the book id, `seriesName` and `seriesPosition`. When the book is added, `addReleaseToLibrary` records the position, and `ingestCandidate` writes the `hardcover` `external_id` link, so the new work is linked by identity from the start. `origin` and `state` follow `opts`, as today. Stamp `lastCheckedAt` and return.
3. **On any error from the source** (outage, auth, network): record it in the follow's `UnavailableProviders` and **fall through to the existing author-search path** for this follow.

Unmatched or unlinked series, a null source, and creator follows run the existing path unchanged.

### Series page: `app/routes/_app.series_.$id.tsx`

The loader adds `hardcover: { status, name, slug, id } | null` and `hardcoverAuthRejected`. When `getSeriesSource` is non-null, the page shows a Hardcover line under the follow controls **on every series, followed or not**:
- **`matched` / `manual`:** `Hardcover: <name>`, linking to `https://hardcover.app/series/<slug>`, then `(set manually)` when manual. Buttons:
  - **Unlink** (`intent=hardcover_unlink`);
  - **Use a different series…**, which reveals the input below.
- **null / `unmatched` / `unlinked`:** `Not matched on Hardcover · using author search`. Buttons:
  - **Match now** (`intent=hardcover_match`): `clearSeriesMatch` then `resolveSeries` synchronously, about 6 throttled requests, a few seconds. It needs no follow;
  - **Use this Hardcover series**: a text input for a URL or id (`intent=hardcover_set`), then `setSeriesManually`. A parse or lookup failure shows its message inline.
- **Auth rejected:** `Hardcover rejected the API token — check HARDCOVER_API_TOKEN. Using author search.` in place of the buttons.

"Find missing books" needs no change: it runs `checkFollow` with `backlist`, which takes the Hardcover path for a matched series.

## Testing

**Unit tests** (`tests/series-match.test.ts`, `tests/hardcover.test.ts`, `tests/hardcover-link.test.ts`, `tests/releases.test.ts`):
- `canonicalMembers`:
  - translations at the same position, so the most-read wins;
  - a compilation with the most readers is excluded;
  - a fractional position kept at 100 readers and dropped at 99, while a whole-number position with 3 readers is still kept;
  - two books at the same fractional position (a split volume and the novel), so the most-read wins before the minimum applies;
  - an all-unpositioned series keeps every book.
- `chooseSeries`:
  - the research cases: Dresden (main beats "Graphic Novels"), The Age of Madness (beats "First Law World"), Runaways (an umbrella with similarity 0 never wins), and Bioforms against "Dogs of War" (null).
- `parseHardcoverSeriesRef`:
  - accepts a bare id, a URL in several shapes, and a bare slug;
  - rejects another site's URL, an empty string, and `0` or negative ids.
- `cachedPostJson`:
  - caches by body;
  - 401 throws `ProviderAuthError`, which is a `ProviderUnavailableError`;
  - 429 uses the ladder.
- `hardcover-link` with a stub source:
  - **Linking:** `linkSeriesWorks` links works by first ISBN and skips works already linked, with no repeat lookups. When two works share a Hardcover book, the second link is a no-op.
  - **Resolution:** `resolveSeries` never overwrites `manual` or `unlinked`.
  - **Manual:** `setSeriesManually` handles id and slug, and an invalid input changes nothing.
- `checkFollow` with a stub source:
  - **Resolution:** resolves once, then reuses the stored id; `unmatched` retries only after 30 days; `unlinked` never calls the source.
  - **Owned books:** they are skipped by identity link, by matchKey, by position (an unlinked work only) and by an existing dismissed release.
  - **The masking case:** a library work at position 5 that is linked to the book at position 4 does **not** make book 5 owned, so book 5 is inserted.
  - **No recency floor:** old books are inserted.
  - **Fallback:** a throwing source falls back to author search and reports the outage, and a null source is the existing behaviour.
  - **Identity on add:** adding a Hardcover release writes the work's `hardcover` link.
- Existing release tests stay green untouched.

**e2e:** a reserved fixture series "Canon Saga" by "Canon Testauthor" (books 1–4). The fixture `SeriesSource` knows the reserved ISBN of book 1 and resolves only series named with "canon". It returns nothing for everything else, so the Dune and Triage specs keep their author-search behaviour. The test runs:
1. Import book 1, follow, then "Check for new releases". The inbox shows exactly books 2–4.
2. The series page shows `Hardcover: Canon Saga`.
3. Unlink, and the page shows the author-search line.
4. "Use this Hardcover series" with the fixture's URL, and the page shows `Hardcover: Canon Saga (set manually)`.

## Known limitations

- A duplicate library work that lost the Hardcover link (a second work on a book already linked to another work, so its link insert was a no-op) is unlinked, so it can still claim a position by the position fallback. Slice 2's duplicate view surfaces such works.

## Out of scope for slice 1, in slice 2's spec

- The per-series comparison view: every canonical position next to the library work matched to it (owned, missing, dismissed or assumed-by-position), and the library works that match nothing ("extras").
- Duplicate detection: two or more library works on the same Hardcover book, with a merge action. `mergeWorks` has no undo, which is already on the ROADMAP.
- Applying Hardcover's positions to existing works, showing the proposed changes before applying them.
- Bulk add with a chosen status, such as "read".
- Showing and restoring dismissed candidates.
- "Use Hardcover's name" to rename a series.
- Omnibus and deluxe editions that cover several canonical books. Hardcover marks compilations but not which positions they cover, so this stays manual: dismiss the covered books, or mark them read.

## Out of scope entirely

- Creator follows.
- Cleaning up existing author-search inbox rows for series that become matched; the user dismisses them as usual.
- Open Library series as a keyless fallback.
- Tracking against the daily cap. Linking all 98 series once is about 393 ISBN lookups (174 for the 26 followed series), cached for 30 days. The first sweep after adding the token is about 200 requests, about 4 minutes at 60/minute. After that, a weekly check is about 30 requests.
