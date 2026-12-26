import type { Db } from "../db/client.server";
import { cachedFetchJson, ProviderUnavailableError } from "./http.server";
import type { ScreenFacts, ScreenHit, ScreenSource } from "./types";

const API = "https://api.themoviedb.org/3";
const POSTERS = "https://image.tmdb.org/t/p/w342";
const DAY = 24 * 60 * 60;

type Raw = {
  id: number; media_type?: string; title?: string; name?: string; release_date?: string; first_air_date?: string;
  air_date?: string | null; poster_path?: string | null; overview?: string | null;
};
type RawSeason = Raw & { season_number: number; episode_count?: number };

const poster = (path: string | null | undefined) => (path ? `${POSTERS}${path}` : null);
const day = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
const year = (d: string | null | undefined) => (day(d) ? Number(d!.slice(0, 4)) : null);
const facts = (r: Raw, date: string | null | undefined): ScreenFacts => ({ releaseDate: day(date), posterUrl: poster(r.poster_path), overview: r.overview || null });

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
  return {
    name: "tmdb",
    async search(query) {
      const json = (await get(`/search/multi?query=${encodeURIComponent(query)}&include_adult=false`, DAY)) as { results?: Raw[] };
      return (json.results ?? []).flatMap((r): ScreenHit[] => {
        const kind = r.media_type;
        const title = kind === "movie" ? r.title : r.name;
        if ((kind !== "movie" && kind !== "tv") || !title) return [];
        return [{ kind, id: r.id, title, year: year(kind === "movie" ? r.release_date : r.first_air_date), posterUrl: poster(r.poster_path), overview: r.overview || null }];
      });
    },
    async movie(id) {
      const r = await one<Raw>(`/movie/${id}`);
      return r?.title ? { id: r.id, title: r.title, ...facts(r, r.release_date) } : null;
    },
    async show(id) {
      const r = await one<Raw & { seasons?: RawSeason[] }>(`/tv/${id}`);
      if (!r?.name) return null;
      return {
        id: r.id, title: r.name, year: year(r.first_air_date), posterUrl: poster(r.poster_path), overview: r.overview || null,
        seasons: (r.seasons ?? []).filter((s) => s.season_number > 0).sort((a, b) => a.season_number - b.season_number)
          .map((s) => ({ id: s.id, number: s.season_number, episodes: s.episode_count || null, ...facts(s, s.air_date) })),
      };
    },
  };
}
