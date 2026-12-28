import type { Db } from "../db/client.server";
import { normalizeSeriesName } from "../lib/normalize";
import { cachedFetchJson, ProviderUnavailableError } from "./http.server";
import type { ScreenFacts, ScreenHit, ScreenSource } from "./types";

const API = "https://api.themoviedb.org/3";
const POSTERS = "https://image.tmdb.org/t/p/w342";
const DAY = 24 * 60 * 60;

type Raw = {
  id: number; title?: string; name?: string; release_date?: string; first_air_date?: string;
  air_date?: string | null; poster_path?: string | null; overview?: string | null;
  genres?: { id: number }[]; runtime?: number | null;
};
type RawSeason = Raw & { season_number: number; episode_count?: number };

const poster = (path: string | null | undefined) => (path ? `${POSTERS}${path}` : null);
const day = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
const year = (d: string | null | undefined) => (day(d) ? Number(d!.slice(0, 4)) : null);
const facts = (r: Raw, date: string | null | undefined): ScreenFacts => ({ releaseDate: day(date), posterUrl: poster(r.poster_path), overview: r.overview || null });
const genres = (r: Raw) => (r.genres ?? []).map((g) => g.id);

/** One from each list in turn. */
const alternate = <T>(lists: T[][]): T[] =>
  Array.from({ length: Math.max(0, ...lists.map((l) => l.length)) }, (_, i) => lists.flatMap((l) => l.slice(i, i + 1))).flat();

export function tmdbSource(db: Db, token: string): ScreenSource {
  const get = (path: string, ttlSeconds: number) => cachedFetchJson(db, "tmdb", `${API}${path}`, {
    ttlSeconds, minIntervalMs: 100, headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  /** One film or show by number; null when it answered that there is none. */
  const one = async <T>(path: string): Promise<T | null> => {
    try {
      return (await get(path, DAY)) as T;
    } catch (e) {
      if (e instanceof ProviderUnavailableError) throw e;
      return null;
    }
  };
  // Films and shows are searched apart. Searched together, 20 shows can fill the first page and hide a film whose title is one short word.
  const find = async (kind: ScreenHit["kind"], query: string, inYear: number | null): Promise<ScreenHit[]> => {
    const yearParam = inYear ? `&${kind === "movie" ? "primary_release_year" : "first_air_date_year"}=${inYear}` : "";
    const json = (await get(`/search/${kind}?query=${encodeURIComponent(query)}&include_adult=false${yearParam}`, DAY)) as { results?: Raw[] };
    return (json.results ?? []).flatMap((r) => {
      const title = kind === "movie" ? r.title : r.name;
      return title ? [{ kind, id: r.id, title, year: year(kind === "movie" ? r.release_date : r.first_air_date), posterUrl: poster(r.poster_path), overview: r.overview || null }] : [];
    });
  };
  return {
    name: "tmdb",
    async search(query, { kind, year: known } = {}) {
      const typed = /^(.*\S)\s+\(?((?:19|20)\d\d)\)?$/.exec(query);
      const typedYear = typed && Number(typed[2]) <= new Date().getFullYear() + 5 ? Number(typed[2]) : null;
      const wanted = known ?? typedYear;
      const name = known == null && typedYear ? typed![1] : query;
      const kinds = kind ? [kind] : (["movie", "tv"] as const);
      const [exactYear, anyYear] = await Promise.all([
        wanted ? Promise.all(kinds.map((k) => find(k, name, wanted))) : [],
        // As typed: a title may itself end in a year.
        Promise.all(kinds.map((k) => find(k, query, null))),
      ]);
      const hits = new Map([...alternate(exactYear), ...alternate(anyYear)].map((h) => [`${h.kind} ${h.id}`, h]));
      const isExact = (h: ScreenHit) => [name, query].some((n) => normalizeSeriesName(n) === normalizeSeriesName(h.title));
      return [...hits.values()].sort((x, y) => Number(isExact(y)) - Number(isExact(x)));
    },
    async movie(id) {
      const r = await one<Raw & { belongs_to_collection?: { id: number } | null }>(`/movie/${id}`);
      return r?.title ? { id: r.id, title: r.title, ...facts(r, r.release_date), collectionId: r.belongs_to_collection?.id ?? null, genres: genres(r), runtime: r.runtime || null } : null;
    },
    async collection(id) {
      const r = await one<{ parts?: Raw[] }>(`/collection/${id}`);
      return r && (r.parts ?? []).flatMap((p) => (p.title ? [{ id: p.id, title: p.title, ...facts(p, p.release_date) }] : []));
    },
    async episodes(showId, season) {
      const r = await one<{ episodes?: { episode_number: number; name?: string }[] }>(`/tv/${showId}/season/${season}`);
      return r && (r.episodes ?? []).map((e) => ({ number: e.episode_number, name: e.name || null }));
    },
    async show(id) {
      const r = await one<Raw & { seasons?: RawSeason[] }>(`/tv/${id}`);
      if (!r?.name) return null;
      return {
        id: r.id, title: r.name, year: year(r.first_air_date), posterUrl: poster(r.poster_path), overview: r.overview || null, genres: genres(r),
        seasons: (r.seasons ?? []).filter((s) => s.season_number > 0).sort((a, b) => a.season_number - b.season_number)
          .map((s) => ({ id: s.id, number: s.season_number, episodes: s.episode_count || null, name: s.name || null, ...facts(s, s.air_date) })),
      };
    },
  };
}
