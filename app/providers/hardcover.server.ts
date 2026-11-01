import type { Db } from "../db/client.server";
import { hardcoverApiToken } from "../lib/config.server";
import { canonicalMembers } from "../lib/series-match";
import { cachedPostJson, isCoolingDown, ProviderAuthError } from "./http.server";
import type { CacheOpts, IsbnBook, SeriesMatch, SeriesSource } from "./types";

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
const SERIES_MEMBERS = `query ($id: Int!) { series_by_pk(id: $id) { id book_series {
  position book { id title release_year release_date compilation users_count
    contributions { contribution author { name } } } } } }`;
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

export function hardcoverSeriesSource(db: Db): SeriesSource {
  return {
    name: PROVIDER,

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

    async listMembers(seriesId, opts: CacheOpts = {}) {
      if (!Number.isInteger(Number(seriesId))) return null;
      const data = await request<{ series_by_pk: { book_series: {
        position: number | null;
        book: { id: number; title: string; release_year: number | null; release_date: string | null;
          compilation: boolean | null; users_count: number | null;
          contributions: { contribution: string | null; author: { name: string } | null }[] | null } | null;
      }[] | null } | null }>(db, SERIES_MEMBERS, { id: Number(seriesId) }, DAY_S, !!opts.cacheOnly);
      if (data === undefined) return undefined;
      if (!data.series_by_pk) return null;
      return canonicalMembers((data.series_by_pk.book_series ?? []).flatMap((bs) => !bs.book ? [] : [{
        position: bs.position,
        book: {
          id: bs.book.id, title: bs.book.title, releaseYear: bs.book.release_year, releaseDate: bs.book.release_date,
          compilation: !!bs.book.compilation, usersCount: bs.book.users_count ?? 0,
          // contributions also lists translators and illustrators; only authors identify the book.
          authors: (bs.book.contributions ?? [])
            .filter((c) => c.contribution == null || c.contribution === "Author")
            .map((c) => c.author?.name).filter((n): n is string => !!n),
        },
      }]));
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
