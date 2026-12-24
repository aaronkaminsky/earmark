import type { Db } from "../db/client.server";
import { hardcoverApiToken } from "../lib/config.server";
import { groupSeries, visibleMembers } from "../lib/series-groups";
import type { RawSeriesEntry } from "../lib/series-match";
import { cachedPostJson, isCoolingDown, ProviderAuthError } from "./http.server";
import type { BookHit, BookRelease, CacheOpts, IsbnBook, IsbnMembership, ListOpts, SeriesMatch, SeriesSource, SourceDetails } from "./types";

const ENDPOINT = "https://api.hardcover.app/v1/graphql";
const PROVIDER = "hardcover";
// Documented limit: 60 requests/minute (burst 10, 5,000/day).
const MIN_INTERVAL_MS = 1100;
const DAY_S = 24 * 60 * 60;

let authRejectedAt: number | null = null;

/** True after Hardcover rejected the token (401/403) until a request succeeds. In-memory, like the cooldowns. */
export function hardcoverAuthRejected(): boolean {
  return authRejectedAt !== null;
}

const BOOK_BY_ISBN = `query ($w: editions_bool_exp!) { editions(where: $w, limit: 1) {
  book { id book_series { series { id name slug } } } } }`;
// Apart from BOOK_BY_ISBN because the query text is part of the cache key: adding fields there would drop
// the lookups that duplicate checks read from the cache.
const SERIES_BY_ISBNS = `query ($w: editions_bool_exp!) { editions(where: $w) {
  isbn_13 isbn_10 book { id book_series { position series { id name slug } } } } }`;
const PER_REQUEST = 50;
const DETAIL_FIELDS = "id description headline pages rating ratings_count cached_tags image { url }";
const DETAILS_BY_ID = `query ($ids: [Int!]) { books(where: {id: {_in: $ids}}) { ${DETAIL_FIELDS} } }`;
const DETAILS_BY_ISBN = `query ($w: editions_bool_exp!) { editions(where: $w) { isbn_13 isbn_10 book { ${DETAIL_FIELDS} } } }`;
const BOOKS_BY_ID = `query ($ids: [Int!]) { books(where: {id: {_in: $ids}}) { id release_date release_year } }`;
const HIT_FIELDS = "id title slug release_year canonical_id image { url } contributions { contribution author { name } }";
const SEARCH_BOOKS = `query ($q: String!) { search(query: $q, query_type: "Book", per_page: 8, page: 1) { ids } }`;
const HITS_BY_ID = `query ($ids: [Int!]) { books(where: {id: {_in: $ids}}) { ${HIT_FIELDS} } }`;
const HIT_BY_SLUG = `query ($slug: String!) { books(where: {slug: {_eq: $slug}}, limit: 1) { ${HIT_FIELDS} } }`;
const SERIES_MEMBERS = `query ($id: Int!) { series_by_pk(id: $id) { id book_series {
  position book { id title release_year release_date compilation users_count image { url }
    contributions { contribution author { name } }
    book_series { position series { id name } } } } } }`;
const SERIES_BY_SLUG = `query ($slug: String!) { series(where: { slug: { _eq: $slug } }, limit: 1) { id name slug } }`;
const SERIES_BY_ID = `query ($id: Int!) { series_by_pk(id: $id) { id name slug } }`;

type GqlSeries = { id: number; name: string; slug: string };
const toMatch = (s: GqlSeries): SeriesMatch => ({ externalId: String(s.id), name: s.name, slug: s.slug });

async function request<T>(
  db: Db, query: string, variables: Record<string, unknown>, ttlSeconds: number, cacheOnly: boolean,
): Promise<T | undefined> {
  const token = hardcoverApiToken();
  if (!token) throw new Error("HARDCOVER_API_TOKEN is not set");
  const authorization = /^bearer /i.test(token) ? token : `Bearer ${token}`;
  try {
    const json = await cachedPostJson(db, PROVIDER, ENDPOINT, { query, variables }, {
      headers: { authorization },
      minIntervalMs: MIN_INTERVAL_MS,
      ttlSeconds,
      cacheOnly,
      rejectBody: (j) => {
        const errors = (j as { errors?: { message?: string }[] } | null)?.errors;
        return errors?.length ? errors.map((e) => e.message ?? "unknown error").join("; ") : null;
      },
    }) as { data: T } | null;
    if (json === null) return undefined;
    // A cache hit is served even during the post-401 cooldown, so it proves nothing about the token;
    // a cache-only read never reaches the network, so it proves nothing either.
    if (!cacheOnly && !isCoolingDown(PROVIDER)) authRejectedAt = null;
    return json.data;
  } catch (e) {
    if (e instanceof ProviderAuthError) authRejectedAt = Date.now();
    throw e;
  }
}

async function gql<T>(db: Db, query: string, variables: Record<string, unknown>, ttlSeconds: number): Promise<T> {
  // A request that is not cache-only never returns undefined.
  return (await request<T>(db, query, variables, ttlSeconds, false))!;
}

type GqlDetails = {
  id: number; description: string | null; headline: string | null; pages: number | null;
  rating: number | null; ratings_count: number | null; cached_tags: unknown; image?: { url: string | null } | null;
};

/** Genres, then moods. The format is undocumented, so anything unexpected is no tag. Content warnings give plots away. */
function tagsOf(cached: unknown): string[] {
  const groups = (cached ?? {}) as Record<string, unknown>;
  return ["Genre", "Mood"].flatMap((k) => Array.isArray(groups[k]) ? groups[k] as unknown[] : [])
    .map((t) => (t as { tag?: unknown } | null)?.tag).filter((t): t is string => typeof t === "string");
}

const toDetails = (b: GqlDetails): SourceDetails => ({
  bookId: String(b.id), description: b.description || null, headline: b.headline || null, pages: b.pages || null,
  tags: tagsOf(b.cached_tags), rating: b.rating ? Number(b.rating) : null, ratingsCount: b.ratings_count ?? 0,
  coverUrl: b.image?.url ?? null,
});

const batches = <T>(all: T[]) => Array.from({ length: Math.ceil(all.length / PER_REQUEST) }, (_, i) => all.slice(i * PER_REQUEST, (i + 1) * PER_REQUEST));
const isbnFilter = (batch: string[]) => ({ _or: [
  { isbn_13: { _in: batch.filter((x) => x.length === 13) } }, { isbn_10: { _in: batch.filter((x) => x.length === 10) } }] });

type GqlContributions = { contribution: string | null; author: { name: string } | null }[] | null;
/** contributions also lists translators and illustrators; only authors identify the book. */
const authorsOf = (all: GqlContributions) => (all ?? []).filter((c) => c.contribution == null || c.contribution === "Author")
  .map((c) => c.author?.name).filter((n): n is string => !!n);

type GqlHit = {
  id: number; title: string; slug: string | null; release_year: number | null; canonical_id: number | null;
  image: { url: string | null } | null; contributions: GqlContributions;
};
const toHit = (b: GqlHit): BookHit => ({
  bookId: String(b.id), title: b.title, authors: authorsOf(b.contributions), year: b.release_year, slug: b.slug, coverUrl: b.image?.url ?? null,
});

type GqlSeriesBook = {
  id: number; title: string; release_year: number | null; release_date: string | null;
  compilation: boolean | null; users_count: number | null;
  image?: { url: string | null } | null;
  contributions: GqlContributions;
  book_series: { position: number | null; series: { id: number; name: string } | null }[] | null;
};
type GqlSeriesMembers = { book_series: { position: number | null; book: GqlSeriesBook | null }[] | null };

/** Maps a SERIES_MEMBERS response to raw entries; null when the series doesn't exist. */
export function parseSeriesEntries(seriesId: string, data: { series_by_pk: unknown }): RawSeriesEntry[] | null {
  const series = data.series_by_pk as GqlSeriesMembers | null;
  if (!series) return null;
  return (series.book_series ?? []).flatMap((bs) => !bs.book ? [] : [{
    position: bs.position,
    book: {
      id: bs.book.id, title: bs.book.title, releaseYear: bs.book.release_year, releaseDate: bs.book.release_date,
      compilation: !!bs.book.compilation, usersCount: bs.book.users_count ?? 0,
      coverUrl: bs.book.image?.url ?? null,
      authors: authorsOf(bs.book.contributions),
      memberships: (bs.book.book_series ?? []).flatMap((m) => !m.series || String(m.series.id) === seriesId ? [] : [{
        seriesId: String(m.series.id), name: m.series.name, position: m.position,
      }]),
    },
  }]);
}

export function hardcoverSeriesSource(db: Db): SeriesSource {
  async function listGrouping(seriesId: string, opts: ListOpts = {}) {
    if (!Number.isInteger(Number(seriesId))) return null;
    const data = await request<{ series_by_pk: unknown }>(
      db, SERIES_MEMBERS, { id: Number(seriesId) }, DAY_S, !!opts.cacheOnly);
    if (data === undefined) return undefined;
    const entries = parseSeriesEntries(seriesId, data);
    return entries === null ? null : groupSeries(seriesId, entries, opts.mode ?? "volumes", opts.shown);
  }

  /** Kept as long as an ISBN's book: which book a match is hardly changes. */
  async function hitById(id: number, opts: CacheOpts = {}): Promise<GqlHit | null> {
    const data = await request<{ books: GqlHit[] }>(db, HITS_BY_ID, { ids: [id] }, 30 * DAY_S, !!opts.cacheOnly);
    return data?.books[0] ?? null;
  }

  return {
    name: PROVIDER,

    async findBooks(query) {
      const found = await gql<{ search: { ids: (number | string)[] | null } | null }>(db, SEARCH_BOOKS, { q: query }, DAY_S);
      const ids = (found.search?.ids ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
      if (!ids.length) return [];
      const { books } = await gql<{ books: GqlHit[] }>(db, HITS_BY_ID, { ids: [...ids].sort((a, b) => a - b) }, DAY_S);
      return ids.flatMap((id) => books.find((b) => b.id === id) ?? []).map(toHit);
    },

    async bookByRef(ref, opts = {}) {
      let book: GqlHit | null;
      if ("id" in ref) book = Number.isInteger(Number(ref.id)) ? await hitById(Number(ref.id), opts) : null;
      else book = (await request<{ books: GqlHit[] }>(db, HIT_BY_SLUG, { slug: ref.slug }, DAY_S, !!opts.cacheOnly))?.books[0] ?? null;
      // A duplicate stands for another book, which is the one to match.
      if (book?.canonical_id && book.canonical_id !== book.id) book = await hitById(book.canonical_id, opts);
      return book && toHit(book);
    },

    async booksByIsbn(isbns, opts: CacheOpts = {}) {
      const out = new Map<string, IsbnBook>();
      for (const isbn of isbns) {
        const w = isbn.length === 13 ? { isbn_13: { _eq: isbn } } : { isbn_10: { _eq: isbn } };
        // An ISBN's book never changes, and slice 2 re-reads these to find duplicates: 30 days.
        const data = await request<{ editions: { book: { id: number; book_series: { series: GqlSeries }[] | null } | null }[] }>(
          db, BOOK_BY_ISBN, { w }, 30 * DAY_S, !!opts.cacheOnly);
        if (data === undefined) continue;
        const book = data.editions[0]?.book;
        if (book) out.set(isbn, { bookId: String(book.id), series: (book.book_series ?? []).map((b) => toMatch(b.series)) });
      }
      return out;
    },

    async seriesByIsbn(isbns) {
      type Edition = { isbn_13: string | null; isbn_10: string | null;
        book: { id: number; book_series: { position: number | null; series: GqlSeries | null }[] | null } | null };
      const out = new Map<string, IsbnMembership>();
      for (const batch of batches([...new Set(isbns)].sort())) {
        const data = await gql<{ editions: Edition[] }>(db, SERIES_BY_ISBNS, { w: isbnFilter(batch) }, DAY_S);
        for (const { isbn_13, isbn_10, book } of data.editions) {
          if (!book) continue;
          const series = (book.book_series ?? []).flatMap((b) => b.series ? [{ ...toMatch(b.series), position: b.position }] : []);
          for (const isbn of [isbn_13, isbn_10]) {
            // Two books can share an ISBN there; keep the one that knows a series.
            if (isbn && batch.includes(isbn) && !out.get(isbn)?.series.length) out.set(isbn, { bookId: String(book.id), series });
          }
        }
      }
      return out;
    },

    async detailsById(ids) {
      const out = new Map<string, SourceDetails>();
      const numeric = [...new Set(ids.map(Number))].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
      for (const batch of batches(numeric)) {
        const data = await gql<{ books: GqlDetails[] }>(db, DETAILS_BY_ID, { ids: batch }, DAY_S);
        for (const b of data.books) out.set(String(b.id), toDetails(b));
      }
      return out;
    },

    async detailsByIsbn(isbns) {
      const out = new Map<string, SourceDetails>();
      for (const batch of batches([...new Set(isbns)].sort())) {
        const data = await gql<{ editions: { isbn_13: string | null; isbn_10: string | null; book: GqlDetails | null }[] }>(
          db, DETAILS_BY_ISBN, { w: isbnFilter(batch) }, DAY_S);
        for (const { isbn_13, isbn_10, book } of data.editions) {
          if (!book) continue;
          for (const isbn of [isbn_13, isbn_10]) {
            if (isbn && batch.includes(isbn) && !out.get(isbn)?.description) out.set(isbn, toDetails(book));
          }
        }
      }
      return out;
    },

    listGrouping,

    async booksById(ids, opts: CacheOpts = {}) {
      const out = new Map<string, BookRelease>();
      const numeric = ids.map(Number).filter((n) => Number.isInteger(n) && n > 0);
      if (!numeric.length) return out;
      // Release dates firm up over time, so a day, like the series lists.
      const data = await request<{ books: { id: number; release_date: string | null; release_year: number | null }[] }>(
        db, BOOKS_BY_ID, { ids: numeric }, DAY_S, !!opts.cacheOnly);
      for (const b of data?.books ?? []) out.set(String(b.id), { releaseDate: b.release_date, releaseYear: b.release_year });
      return out;
    },

    async listMembers(seriesId, opts = {}) {
      const grouping = await listGrouping(seriesId, opts);
      return grouping ? visibleMembers(grouping) : grouping;
    },

    async findSeries(ref) {
      if ("id" in ref) {
        const data = await gql<{ series_by_pk: GqlSeries | null }>(db, SERIES_BY_ID, { id: ref.id }, DAY_S);
        return data.series_by_pk ? toMatch(data.series_by_pk) : null;
      }
      const data = await gql<{ series: GqlSeries[] }>(db, SERIES_BY_SLUG, { slug: ref.slug }, DAY_S);
      return data.series[0] ? toMatch(data.series[0]) : null;
    },
  };
}
