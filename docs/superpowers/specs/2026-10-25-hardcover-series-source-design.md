# Hardcover series source: design

**Why.** A series follow finds releases by searching providers for the series' top three authors, then guessing membership with `isSeriesEntry`'s title heuristics. No wired provider knows which books are in a series. The research in `docs/superpowers/research/2026-10-23-metadata-sources.md` (PR #64) measured Hardcover against all 26 active series follows. It found the right series for all 26, with positions and the newest and announced books, once two selection rules are applied. This design wires it in for **series follows only**.

## Decisions (locked with the user, 2026-10-25)

- **A matched series takes its releases from Hardcover only.** Author search is the fallback for unmatched or unlinked series, a missing token, a rejected token, and Hardcover outages.
- **Every missing canonical book is surfaced, with no recency floor**, plus announced books with their dates. Dismissals already persist per follow, so a long series is a one-time triage.
- **The series page shows the match, with Unlink.** Picking a different Hardcover series by hand is deferred.
- **Creator follows are unchanged.**

## Hardcover facts this design relies on

GraphQL at `https://api.hardcover.app/v1/graphql`, `authorization: Bearer <token>`. As of 2026-10-23: 60 requests/minute, burst 10, 5,000 requests/day; the user's token expires 2027-10-23; the API is beta. Fields used: `editions(where: {isbn_13|isbn_10: {_eq}})` → `book.book_series { position series { id name primary_books_count } }`, and `series_by_pk(id)` → `book_series { position book { id title release_year release_date compilation users_count contributions { contribution author { name } } } }`. The `contributions` shape was verified live on 2026-10-25. It also lists translators (`contribution: "Translator"`), so authors are the entries whose `contribution` is `"Author"` or null.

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
  - So an unrelated umbrella series (similarity 0) never wins, and a spin-off loses to the main series. An alias with no overlap ("Bioforms" against "Dogs of War") is `null`, so it falls back to author search, which is the safe failure.

### `app/providers/types.ts`: new interface

```ts
export interface SeriesMember {
  externalId: string; title: string; authors: string[];
  position: number | null; releaseDate: string | null; releaseYear: number | null;
}
export interface SeriesMatch { externalId: string; name: string }
export interface SeriesSource {
  name: string;
  resolveSeries(q: { name: string; isbns: string[] }): Promise<SeriesMatch | null>;
  listMembers(externalId: string): Promise<SeriesMember[]>; // already canonical
}
```

### `app/providers/http.server.ts`: POST support

`cachedPostJson(db, provider, url, body, opts)` has the same cache, throttle, timeout, 429 retry ladder and cooldown as `cachedFetchJson`. Both share one internal implementation; this is not a copy. Differences:
- `method: "POST"`, a JSON body and extra headers;
- the cache key is `sha256(url + body)`;
- **401/403 throw `ProviderAuthError`**, a subclass of `ProviderUnavailableError` with a 6-hour cooldown. It therefore flows through `UnavailableProviders` and the existing outage notices.

Hardcover calls use `minIntervalMs: 1100`, which keeps under 60/minute, and a 24h TTL.

### `app/providers/hardcover.server.ts`

`hardcoverSeriesSource(db): SeriesSource`.
- `resolveSeries`: up to 6 ISBN lookups (one per library work), gathering every `book_series` entry as votes, then `chooseSeries`.
- `listMembers`: one `series_by_pk` query, then `canonicalMembers`.

The module keeps an in-memory `authRejectedAt`, set on `ProviderAuthError` and cleared on any success. `hardcoverAuthRejected(): boolean` exposes it for the series page. It is in-memory like the existing cooldowns, so a restart re-detects it on the next call.

### `app/providers/index.server.ts`

`getSeriesSource(db): SeriesSource | null`:
- `FIXTURE_PROVIDERS=1`: the fixture series source;
- `HARDCOVER_API_TOKEN` unset: `null`, so the Hardcover path is off;
- otherwise Hardcover.

`hardcoverApiToken()` is added to `config.server.ts`, following `googleBooksApiKey()`. `outage.ts` LABELS gains `hardcover: "Hardcover"`.

### Data: migration `0011`

Nullable columns on `series`:
- `hardcover_series_id INTEGER`
- `hardcover_name TEXT`
- `hardcover_status TEXT`: `matched`, `unmatched` or `unlinked`; null means never tried
- `hardcover_checked_at TEXT`

They are columns, not a table, so `mergeSeries` and `deleteSeries` need no change: the merge target keeps its own match. Undoing a merge restores the source series with null columns, and it re-resolves on its next check.

### `app/lib/releases.server.ts`: `checkFollow`

`checkFollow` gains a `seriesSource: SeriesSource | null` argument, threaded from `runReleaseCheck`, `checkSeriesNow` and `maybeStartBackgroundReleaseCheck`. For a **series** follow, when the source is non-null and the status is not `unlinked`:

1. **Resolve if needed.** That is, when the status is null, or `unmatched` with `hardcover_checked_at` older than 30 days. The input is the series name plus the first ISBN of up to 6 works in the series. Store the id and name with status `matched`, or status `unmatched`, and stamp `checked_at` either way.
2. **If matched:** `listMembers`, then insert each member that is **not already owned**. A member counts as owned if any of these holds:
   - `findWorkByMatchKey(matchKey(title, authors[0]))` hits, or the same with parentheticals stripped (the existing checks);
   - the followed series already has a `series_work` at that `position` (comic collected-edition titles differ from the library's, so a position match is the robust signal);
   - a release with that `matchKey` already exists for this follow. This is the existing `onConflictDoNothing`, and it is what keeps dismissals dismissed.

   **No recency floor** on this path, whether sweep or backlist.

   Each row is inserted as `provider: "hardcover"`, `providerRef` = Hardcover book id, `publicationDate` = `releaseDate ?? releaseYear`, and `rawData` = a `WorkCandidate` with `seriesName` and `seriesPosition`. `addReleaseToLibrary` then records the position when the book is added to the series. `origin` and `state` follow `opts`, as today. Stamp `lastCheckedAt` and return.
3. **On any error from the source** (outage, auth, network): record it in the follow's `UnavailableProviders` and **fall through to the existing author-search path** for this follow. Fallback never needs a separate failure UI.

Unmatched or unlinked series, a null source, and creator follows run the existing path unchanged.

### Series page: `app/routes/_app.series_.$id.tsx`

The loader adds `hardcover: { status, name, id } | null` and `hardcoverAuthRejected`. The page shows one line under the follow controls:
- **matched:** `Hardcover: <name>`, linking to the series on hardcover.app, plus an **Unlink** button (`intent=hardcover_unlink`, which sets status `unlinked`);
- **unmatched / unlinked / null:** `Not matched on Hardcover · using author search`, plus **Try matching again** (`intent=hardcover_relink`, which clears all four columns so the next check re-resolves). Not shown when `getSeriesSource` is null;
- **auth rejected:** `Hardcover rejected the API token — check HARDCOVER_API_TOKEN. Using author search.`

"Find missing books" needs no change: it runs `checkFollow` with `backlist`, which takes the Hardcover path for a matched series.

## Testing

**Unit tests** (`tests/series-match.test.ts`, `tests/hardcover.test.ts`, `tests/releases.test.ts`):
- `canonicalMembers`:
  - translations at the same position, so the most-read wins;
  - a compilation with the most readers is excluded;
  - a fractional position kept at 100 readers and dropped at 99, while a whole-number position with 3 readers is still kept;
  - two books at the same fractional position (a split volume and the novel), so the most-read wins before the minimum applies;
  - an all-unpositioned series keeps every book.
- `chooseSeries`:
  - the research cases: Dresden (main beats "Graphic Novels"), The Age of Madness (beats "First Law World"), Runaways (an umbrella with similarity 0 never wins), and Bioforms against "Dogs of War" (null).
- `cachedPostJson`:
  - caches by body;
  - 401 throws `ProviderAuthError`, which is a `ProviderUnavailableError`;
  - 429 uses the ladder.
- `checkFollow` with a stub source:
  - **Resolution:** resolves once, then reuses the stored id; `unmatched` retries only after 30 days; `unlinked` never calls the source.
  - **Owned books:** they are skipped by matchKey, by position and by an existing dismissed release.
  - **No recency floor:** old books are inserted.
  - **Fallback:** a throwing source falls back to author search and reports the outage, and a null source is the existing behaviour.
- Existing release tests stay green untouched.

**e2e:** a reserved fixture series "Canon Saga" by "Canon Testauthor" (books 1–4). The fixture `SeriesSource` resolves only names containing "canon", and returns `null` for everything else, so the Dune and Triage specs keep their author-search behaviour. The test runs:
1. Import book 1, follow, then "Check for new releases". The inbox shows exactly books 2–4.
2. The series page shows `Hardcover: Canon Saga`.
3. Unlink, and the page shows the author-search line.

## Out of scope

- Picking a Hardcover series by hand.
- Creator follows.
- Cleaning up existing author-search inbox rows for series that become matched; the user dismisses them as usual.
- Open Library series as a keyless fallback.
- Tracking against the daily cap: the expected volume is about 30 requests a week, against 5,000 a day.
