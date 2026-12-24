import type { ExtractedBook } from "../providers/vision.server";
import { UnavailableProviders } from "../providers/http.server";
import type { UnavailableProvider } from "../providers/outage";
import type { MetadataProvider, WorkCandidate } from "../providers/types";
import { looseSearches } from "./scan-title";
import { cleanIsbn, matchKey, normalizeCreatorName, parseSjplSeries, parseSjplTitle } from "./normalize";

export type SjplRecord = {
  title?: string | null;
  authors: string[];
  isbns: string[];
  series: string[];
  [k: string]: unknown;
};

export type Resolution = { unavailable: UnavailableProvider[] } & (
  | { kind: "auto"; candidate: WorkCandidate; method: "isbn" | "title_author" | "direct" }
  | { kind: "needs_review"; candidates: WorkCandidate[] }
  | { kind: "unresolved"; error?: string }
);

const movieMarkerRe = /\[(?:videorecording|dvd|blu-?ray(?:\s+disc)?)\]/i;

export function detectMovie(record: SjplRecord): WorkCandidate | null {
  const rawTitle = record.title ?? "";
  if (!movieMarkerRe.test(rawTitle)) return null;
  const title = parseSjplTitle(rawTitle.replace(movieMarkerRe, " ").replace(/\s+/g, " "));
  if (!title) return null;
  return {
    provider: "sjpl",
    externalId: `movie:${matchKey(title)}`,
    title,
    authors: record.authors.map(normalizeCreatorName).filter(Boolean),
    isbns: [],
    mediaType: "movie",
  };
}

export function mergeSeriesFromRecord(candidate: WorkCandidate, series: string[]): WorkCandidate {
  if (candidate.seriesName || !series[0]) return candidate;
  const parsed = parseSjplSeries(series[0]);
  if (!parsed) return candidate;
  return {
    ...candidate,
    seriesName: parsed.name,
    ...(parsed.position !== null ? { seriesPosition: parsed.position } : {}),
  };
}

/**
 * Searches every provider for `title`/`author`, folding failures into `unavailable`
 * (an instance the caller owns, so an outage recorded here lands in the same list as
 * any outage the caller recorded itself before calling in — e.g. an SJPL ISBN loop).
 * Returns every candidate found plus, if one matches on `matchKey`, the exact hit.
 * Callers decide what an exact match means for them; this only finds it.
 */
async function searchProviders(
  title: string,
  author: string | undefined,
  providers: MetadataProvider[],
  unavailable: UnavailableProviders,
  limit?: number,
): Promise<{
  candidates: WorkCandidate[];
  exact: WorkCandidate | undefined;
  lastError: string | undefined;
}> {
  let lastError: string | undefined;
  const candidates: WorkCandidate[] = [];
  for (const p of providers) {
    try {
      candidates.push(...(await p.searchWorks({ title, author, ...(limit ? { limit } : {}) })));
    } catch (e) {
      lastError = String(e);
      unavailable.record(e);
    }
  }

  const key = matchKey(title, author);
  const exact = candidates.find((c) => matchKey(c.title, c.authors[0]) === key);

  return { candidates, exact, lastError };
}

export async function resolveSjplRecord(
  record: SjplRecord,
  providers: MetadataProvider[],
): Promise<Resolution> {
  let lastError: string | undefined;
  const unavailable = new UnavailableProviders();

  const movie = detectMovie(record);
  if (movie) {
    return {
      kind: "auto", candidate: mergeSeriesFromRecord(movie, record.series), method: "direct",
      unavailable: [],
    };
  }

  const isbns = record.isbns.map(cleanIsbn).filter((i): i is string => !!i);
  for (const isbn of isbns) {
    for (const p of providers) {
      try {
        const hit = await p.lookupByIsbn(isbn);
        if (hit) {
          return {
            kind: "auto", candidate: mergeSeriesFromRecord(hit, record.series), method: "isbn",
            unavailable: unavailable.list,
          };
        }
      } catch (e) {
        lastError = String(e);
        unavailable.record(e);
      }
    }
  }

  const title = record.title ? parseSjplTitle(record.title) : "";
  if (!title) return { kind: "unresolved", error: "no title", unavailable: unavailable.list };
  const author = record.authors[0] ? normalizeCreatorName(record.authors[0]) : undefined;

  const found = await searchProviders(title, author, providers, unavailable);
  if (found.lastError !== undefined) lastError = found.lastError;
  if (found.exact) {
    return {
      kind: "auto", candidate: mergeSeriesFromRecord(found.exact, record.series), method: "title_author",
      unavailable: unavailable.list,
    };
  }
  if (found.candidates.length) {
    return { kind: "needs_review", candidates: found.candidates.slice(0, 5), unavailable: unavailable.list };
  }
  return { kind: "unresolved", error: lastError, unavailable: unavailable.list };
}

/** A series can have dozens of records under one name (28 for Morning Glories), and the volume wanted may be the last. */
const LOOSE_LIMIT = 50;

/**
 * Resolve one book read off a photograph. Much simpler than the SJPL path: a spine
 * carries no ISBN, no `[videorecording]` marker, and none of SJPL's title grammar —
 * only a title and, if it was legible, an author.
 */
export async function resolvePhotoRecord(
  book: ExtractedBook,
  providers: MetadataProvider[],
): Promise<Resolution> {
  const unavailable = new UnavailableProviders();
  const title = book.title.trim();
  if (!title) return { kind: "unresolved", error: "no title", unavailable: [] };
  const author = book.authors[0] ? normalizeCreatorName(book.authors[0]) : undefined;

  const found = await searchProviders(title, author, providers, unavailable);
  if (found.exact) {
    return { kind: "auto", candidate: found.exact, method: "title_author", unavailable: unavailable.list };
  }
  if (found.candidates.length) {
    return { kind: "needs_review", candidates: found.candidates.slice(0, 5), unavailable: unavailable.list };
  }
  let lastError = found.lastError;
  for (const s of looseSearches(title, author)) {
    // A source that is down would only fail again; the row is retried later instead.
    if (unavailable.any) break;
    const again = await searchProviders(s.title, s.author, providers, unavailable, LOOSE_LIMIT);
    lastError = again.lastError ?? lastError;
    const candidates = again.candidates.filter((c) => s.fits(c.title)).slice(0, 5).map((c) => ({ ...c, loose: true }));
    if (candidates.length) return { kind: "needs_review", candidates, unavailable: unavailable.list };
  }
  return { kind: "unresolved", error: lastError, unavailable: unavailable.list };
}
