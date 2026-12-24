export type RawSeriesEntry = {
  position: number | null;
  book: {
    id: number | string; title: string; releaseYear: number | null; releaseDate: string | null;
    compilation: boolean; usersCount: number; authors: string[];
    /** The book's other series (the series being listed is excluded). */
    memberships: { seriesId: string; name: string; position: number | null }[];
    /** The book's cover image; absent in payloads cached before covers were fetched. */
    coverUrl?: string | null;
  };
};

export type SeriesVote = { externalId: string; name: string; slug: string; votes: number };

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

/** A pasted hardcover.app/books/<slug> link. */
export function parseHardcoverBookRef(input: string): { slug: string } | null {
  const m = input.trim().match(/^(?:https?:\/\/)?(?:www\.)?hardcover\.app\/books\/([^/?#]+)/i);
  return m && SLUG.test(m[1]) ? { slug: m[1] } : null;
}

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
