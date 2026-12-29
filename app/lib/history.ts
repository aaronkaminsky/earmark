// What each row of viewing history becomes, worked out from what was watched, TMDB's match and the user's choices. Client-safe.
import type { ScreenHit, ScreenMovie, ScreenShow } from "../providers/types";
import type { HistoryItem, HistorySeason } from "./netflix";
import { normalizeSeriesName } from "./normalize";

/** Where viewing history comes from: the source of its import batch and of its viewings. Each has a review page of its own. */
export const SERVICES = {
  netflix: { name: "Netflix", path: "/import/netflix" },
  prime: { name: "Prime Video", path: "/import/prime" },
} as const;
export type Service = keyof typeof SERVICES;
export const SERVICE_KEYS = Object.keys(SERVICES) as Service[];

export type HistoryStatus = "read" | "abandoned" | "in_progress" | "want_to_read";

/** `check`: more than one has the name, or it was found as the other kind. `others` are the rest of what the search gave. */
export type Match = {
  at: string; check: boolean; others: ScreenHit[];
  /** Found only by taking words off the name, so the user has to say it is right. */
  guess?: true;
  /** Which matching rules looked: what older ones couldn't find is worth another try. */
  v?: number;
  /** TMDB's numbers for episodes the service only names, by the season's label. */
  numbers?: Record<string, Record<string, number>>;
} & (
  | { kind: "tv"; show: ScreenShow }
  | { kind: "movie"; movie: ScreenMovie }
  | { kind: null }
);
/** All that is kept of a match once the row is decided, or six months old. */
export type MatchStub = { kind: "movie" | "tv"; id: number };

export type Choice = {
  tick?: boolean;
  follow?: boolean;
  /** For a film. */
  status?: HistoryStatus;
  /** Matched by hand, so it stays in the pile it was found in. */
  stay?: true;
  /** By TMDB's season number. */
  seasons?: Record<string, { off?: boolean; status?: HistoryStatus; finish?: boolean }>;
  /** Mark it watched, though the library has it as something else. This is for a film; a season has its own. */
  finish?: boolean;
  /** The service's label to TMDB's season number. */
  places?: Record<string, number>;
};

export type Pile = "yours" | "children" | "barely" | "unmatched";

export type SeasonView = {
  number: number;
  watched: number;
  of: number | null;
  /** The last episode reached, when the numbers make sense for this season. */
  stoppedAt: number | null;
  status: HistoryStatus;
  off: boolean;
  first: string; last: string; done: string;
};

/** How many episodes can be missing from a season that still counts as watched. */
const spare = (of: number) => (of >= 10 ? 2 : of >= 4 ? 1 : 0);
const min = (days: string[]) => days.reduce((a, b) => (b < a ? b : a));
const max = (days: string[]) => days.reduce((a, b) => (b > a ? b : a));

/** Some episodes are listed as films. Such a row is one episode of a season it doesn't name. */
function labelled(item: HistoryItem): HistorySeason[] {
  if (item.kind === "tv") return item.seasons;
  const days = item.sittings.map((s) => s.day);
  const seconds = item.sittings.reduce((n, s) => n + s.seconds, 0);
  return [{ label: "", number: null, episodes: [], others: 1, seconds, first: min(days), last: max(days), done: max(days) }];
}

/** The item with the numbers its match found for named episodes. */
export function numbered(item: HistoryItem, match: Match | MatchStub | null): HistoryItem {
  const numbers = match && "numbers" in match ? match.numbers : undefined;
  if (!numbers) return item;
  return {
    ...item, seasons: item.seasons.map((s) => {
      const found = (s.names ?? []).flatMap((n) => numbers[s.label]?.[n] ?? []);
      return found.length ? { ...s, episodes: [...new Set([...s.episodes, ...found])].sort((a, b) => a - b), others: s.others - found.length } : s;
    }),
  };
}

/** TMDB's number for this season of the item, or null when it has none that fits. */
export function placeOf(s: HistorySeason, show: ScreenShow, choice: Choice): number | null {
  const known = (n: number | null | undefined) => (n != null && show.seasons.some((x) => x.number === n) ? n : null);
  // A service splits some shows differently, so its Season 8 can be older than TMDB's.
  const late = show.seasons.some((x) => x.number === s.number && x.releaseDate && x.releaseDate > s.last);
  const own = known(choice.places?.[s.label]) ?? (late ? null : known(s.number));
  if (own !== null || s.number !== null) return own;
  const name = normalizeSeriesName(s.label);
  const named = name ? show.seasons.find((x) => x.name && normalizeSeriesName(x.name) === name) : undefined;
  return named?.number ?? (show.seasons.length === 1 ? show.seasons[0].number : null);
}

/** The show's seasons that were watched, and the service's labels for those TMDB has no place for. */
export function seasonsOf(item: HistoryItem, show: ScreenShow, choice: Choice): { seasons: SeasonView[]; unplaced: string[] } {
  const placed = new Map<number, HistorySeason[]>();
  const unplaced: string[] = [];
  for (const s of labelled(item)) {
    const n = placeOf(s, show, choice);
    if (n === null) unplaced.push(s.label);
    else placed.set(n, [...(placed.get(n) ?? []), s]);
  }
  const seasons = [...placed].sort(([a], [b]) => a - b).map(([number, parts]): SeasonView => {
    const of = show.seasons.find((x) => x.number === number)!.episodes;
    const episodes = new Set(parts.flatMap((p) => p.episodes));
    const count = episodes.size + parts.reduce((n, p) => n + p.others, 0);
    const watched = of === null ? count : Math.min(count, of);
    const reached = episodes.size ? Math.max(...episodes) : null;
    const mine = choice.seasons?.[number];
    return {
      number, watched, of,
      stoppedAt: reached !== null && of !== null && reached > of ? null : reached,
      status: mine?.status ?? (of !== null && watched >= of - spare(of) ? "read" : "abandoned"),
      off: mine?.off ?? false,
      first: min(parts.map((p) => p.first)), last: max(parts.map((p) => p.last)), done: max(parts.map((p) => p.done)),
    };
  });
  return { seasons, unplaced };
}

const DAY_MS = 86_400_000;
const ONE_VIEWING_DAYS = 30;
const LENGTH_UNKNOWN_SECONDS = 40 * 60;

/** Whether the film was watched, and the day each viewing ended. */
export function filmOf(item: HistoryItem, movie: ScreenMovie, choice: Choice): { status: HistoryStatus; viewings: string[]; first: string; last: string } {
  const sittings = item.kind === "movie" ? item.sittings : item.seasons.map((s) => ({ day: s.last, seconds: s.seconds })).sort((a, b) => a.day.localeCompare(b.day));
  const enough = movie.runtime ? movie.runtime * 40 : LENGTH_UNKNOWN_SECONDS;
  const groups: { day: string; seconds: number }[] = [];
  for (const s of sittings) {
    const g = groups.at(-1);
    if (g && Date.parse(s.day) - Date.parse(g.day) <= ONE_VIEWING_DAYS * DAY_MS) { g.day = s.day; g.seconds += s.seconds; } else groups.push({ ...s });
  }
  const last = sittings.at(-1)!.day;
  const full = groups.filter((g) => g.seconds >= enough).map((g) => g.day);
  const watched = sittings.reduce((n, s) => n + s.seconds, 0) >= enough;
  return {
    status: choice.status ?? (watched ? "read" : "abandoned"),
    viewings: full.length ? full : [last],
    first: item.kind === "movie" ? sittings[0].day : min(item.seasons.map((s) => s.first)), last,
  };
}

const KIDS = 10762;
const FAMILY = 10751;
const ANIMATION = 16;

/** Where a title starts in the review. Where two piles fit, the later one here wins: children's, barely tried, unmatched. */
export function pileOf(item: HistoryItem, match: Match | null, choice: Choice): Pile {
  if (!match || match.kind === null || match.guess || choice.stay) return "unmatched";
  if (match.kind === "tv") {
    if (!seasonsOf(item, match.show, choice).seasons.length) return "unmatched";
    if (labelled(item).reduce((n, s) => n + s.episodes.length + s.others, 0) === 1) return "barely";
    return match.show.genres?.includes(KIDS) ? "children" : "yours";
  }
  if (filmOf(item, match.movie, {}).status === "abandoned") return "barely";
  return [FAMILY, ANIMATION].every((g) => match.movie.genres?.includes(g)) ? "children" : "yours";
}

export const isTicked = (pile: Pile, choice: Choice): boolean => choice.tick ?? (pile === "yours" || !!choice.stay);
