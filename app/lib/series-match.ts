import type { SeriesMember } from "../providers/types";

/**
 * Readers a book at a fractional position (a novella, prequel or short story) needs to count as
 * part of the series. Measured 2026-10-25 across the 26 followed series: 84 fractional books, 33
 * kept — every real novel and novella — while split volumes and stray translations (0–27
 * readers) drop out. Whole-number positions have no minimum.
 */
export const FRACTIONAL_MIN_READERS = 100;

export type RawSeriesEntry = {
  position: number | null;
  book: {
    id: number | string; title: string; releaseYear: number | null; releaseDate: string | null;
    compilation: boolean; usersCount: number; authors: string[];
    /** The book's other series (the series being listed is excluded). */
    memberships: { seriesId: string; name: string; position: number | null }[];
  };
};

export type SeriesVote = { externalId: string; name: string; slug: string; votes: number };

/**
 * One book per position: the most-read non-compilation book. A source's series lists carry
 * translations and box sets at the same position as the real book, and they have few readers.
 * In a series with positions, entries without one are dropped; a series with no positions at
 * all (Dragaera) keeps every book, unordered.
 */
export function canonicalMembers(entries: RawSeriesEntry[]): SeriesMember[] {
  const usable = entries.filter((x) => !x.book.compilation);
  let chosen: RawSeriesEntry[];
  if (!usable.some((x) => x.position != null)) {
    chosen = usable;
  } else {
    const byPosition = new Map<number, RawSeriesEntry>();
    for (const x of usable) {
      if (x.position == null) continue;
      const current = byPosition.get(x.position);
      if (!current || x.book.usersCount > current.book.usersCount) byPosition.set(x.position, x);
    }
    chosen = [...byPosition.values()].filter(
      (x) => Number.isInteger(x.position) || x.book.usersCount >= FRACTIONAL_MIN_READERS,
    );
  }
  return chosen
    .map((x) => ({
      externalId: String(x.book.id), title: x.book.title, authors: x.book.authors,
      position: x.position, releaseDate: x.book.releaseDate, releaseYear: x.book.releaseYear,
    }))
    // Two null positions give NaN (Infinity - Infinity), which is falsy, so the title decides.
    .sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || a.title.localeCompare(b.title));
}

const STOPWORDS = new Set(["the", "series", "trilogy", "mystery", "cycle", "chronicle", "chronicles", "diaries"]);

function words(name: string): Set<string> {
  return new Set(
    name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").split(" ")
      .filter((w) => w.length > 3 && !STOPWORDS.has(w)),
  );
}

/** Jaccard overlap of the two names' significant words, 0..1. */
export function seriesSimilarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  const union = new Set([...x, ...y]).size;
  if (!union) return 0;
  return [...x].filter((w) => y.has(w)).length / union;
}

/**
 * One ISBN can sit in several series (the main one, an umbrella, a graphic-novel spin-off), so
 * pick by similarity to the name the app already has, then by votes. Zero overlap is never a
 * match: an alias falls back to author search rather than risking an umbrella series.
 */
export function chooseSeries(name: string, votes: SeriesVote[]): SeriesVote | null {
  const scored = votes
    .map((vote) => ({ vote, sim: seriesSimilarity(name, vote.name) }))
    .filter((s) => s.sim > 0)
    .sort((a, b) => b.sim - a.sim || b.vote.votes - a.vote.votes);
  return scored[0]?.vote ?? null;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A pasted series reference: a positive id, a hardcover.app/series/<slug> URL, or a bare slug. */
export function parseHardcoverSeriesRef(input: string): { id: number } | { slug: string } | null {
  const s = input.trim();
  if (/^\d+$/.test(s)) {
    const id = Number(s);
    return Number.isSafeInteger(id) && id > 0 ? { id } : null;
  }
  const asUrl = /^(www\.)?hardcover\.app\//i.test(s) ? `https://${s}` : s;
  let url: URL | null = null;
  try {
    url = new URL(asUrl);
  } catch {
    // not a URL; maybe a bare slug
  }
  if (url) {
    if (!/^(www\.)?hardcover\.app$/i.test(url.hostname)) return null;
    const m = url.pathname.match(/^\/series\/([^/]+)\/?$/);
    return m && SLUG.test(m[1]) ? { slug: m[1] } : null;
  }
  return SLUG.test(s) ? { slug: s } : null;
}
