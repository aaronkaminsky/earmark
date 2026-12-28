// Reads Prime Video's "Viewing History.csv" and groups it into shows and films. Client-safe: the file stays in the browser.
import { nameKey } from "./history-names";
import { csvLines, MIN_SECONDS, type HistoryItem, type HistorySeason } from "./netflix";
import { normalizeSeriesName } from "./normalize";
import { localDay } from "./read-date";

export type PrimeRow = {
  title: string;
  /** UTC, "YYYY-MM-DDTHH:MM:SSZ". */
  at: string;
  seconds: number;
  /** A promo, a trailer, a short or something live. */
  extra: boolean;
};

const NOT_PRIME = { error: "That doesn't look like Prime Video's viewing history. Choose Viewing History.csv." };
const COLUMNS = ["Title", "Playback Start Datetime (UTC)", "Seconds Viewed", "Material Type Description", "Stream Type"];

export function readPrimeCsv(text: string): { rows: PrimeRow[] } | { error: string } {
  const [head = [], ...lines] = csvLines(text.replace(/^\uFEFF/, ""));
  const [title, at, seconds, material, stream] = COLUMNS.map((c) => head.indexOf(c));
  if ([title, at, seconds, material, stream].includes(-1)) return NOT_PRIME;
  return {
    rows: lines.flatMap((l) => {
      const name = l[title]?.trim();
      if (!name || name === "Not available" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(l[at] ?? "") || !/^\d+(\.\d+)?$/.test(l[seconds] ?? "")) return [];
      return [{ title: name, at: l[at], seconds: Math.floor(Number(l[seconds])), extra: l[stream] !== "VOD" || /^(?:Promo|Trailer|Short)$/.test(l[material]) }];
    }),
  };
}

type Split = { kind: "movie"; name: string } | { kind: "tv"; name: string; season: number | null; episode: string };

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const SEASON = new RegExp(`^(.+?)[\\s:,–—-]*(?:\\bSeason (\\d{1,3})[a-z]?|\\bThe Complete (${ORDINALS.join("|")}) Season)$`, "i");
const PICTURE = /\s*\((?:4K UHD|4K|UHD|HD)\)$/i;

/** "Harbor Lights - Season 1" as the show and its season, which may be missing. */
function showOf(text: string): { name: string; season: number | null } {
  const m = SEASON.exec(text);
  if (!m) return { name: text, season: null };
  return { name: m[1], season: m[2] ? Number(m[2]) : ORDINALS.indexOf(m[3].toLowerCase()) + 1 };
}

/** Every way to read the title as an episode and a show, which a hyphen with no spaces joins. */
function readings(title: string) {
  const text = title.replace(PICTURE, "");
  return [...text.matchAll(/(?<=\S)-(?=\S)/g)].map(({ index }) => {
    const show = showOf(text.slice(index + 1));
    return { episode: text.slice(0, index), ...show, key: nameKey(show.name) };
  });
}

/** Short enough to end two unrelated names, as in "Salt-Man" and "Fog-Man". */
const COMMON_WORD = 8;

/** Says of each title whether it is a film or an episode, going by what the others share with it. */
function splitter(titles: string[]): (title: string) => Split {
  const shared = new Map<string, number>();
  for (const t of titles) for (const key of new Set(readings(t).map((r) => r.key))) shared.set(key, (shared.get(key) ?? 0) + 1);
  return (title) => {
    const all = readings(title);
    // "Ann Lee: Live-Ann Lee: Live". A show's first episode can have its name too, but then there are others.
    const twice = all.find((r) => nameKey(r.episode) === r.key && (r.season === null || shared.get(r.key) === 1));
    if (twice) return { kind: "movie", name: twice.episode };
    // They come with the longest show name first, and the sort keeps that order among equals.
    const [best] = all.filter((r) => r.season !== null || (shared.get(r.key)! > 1 && (/\s/.test(r.name) || r.name.length >= COMMON_WORD)))
      .sort((a, b) => shared.get(b.key)! - shared.get(a.key)!);
    return best ? { kind: "tv", name: best.name, season: best.season, episode: best.episode } : { kind: "movie", name: title.replace(PICTURE, "") };
  };
}

/** One film or episode, with the seconds watched on each day. */
type Watched = { split: Split; days: Map<string, number>; seconds: number };

function groupBy<T>(list: T[], key: (t: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const t of list) groups.set(key(t), [...(groups.get(key(t)) ?? []), t]);
  return [...groups.values()];
}

const itemKey = (s: Split) => `${s.kind}|${normalizeSeriesName(s.name) || s.name}`;

function seasonOf(number: number | null, watched: Watched[]): HistorySeason {
  const days = watched.flatMap((w) => [...w.days.keys()]).sort();
  return {
    label: number === null ? "" : `Season ${number}`, number, episodes: [], others: watched.length,
    names: watched.map((w) => (w.split.kind === "tv" ? w.split.episode : "")),
    seconds: watched.reduce((n, w) => n + w.seconds, 0),
    first: days[0], last: days.at(-1)!, done: watched.map((w) => [...w.days.keys()].sort()[0]).sort().at(-1)!,
  };
}

/** The viewing as shows and films, and how many rows and titles were left out. */
export function groupPrime(rows: PrimeRow[]): { items: HistoryItem[]; extras: number; tooShort: number } {
  const kept = rows.filter((r) => !r.extra);
  const split = splitter([...new Set(kept.map((r) => r.title))]);
  const byTitle = new Map<string, Watched>();
  for (const r of kept) {
    const s = split(r.title);
    const key = s.kind === "tv" ? `${itemKey(s)}|${s.season}|${nameKey(s.episode)}` : itemKey(s);
    const w = byTitle.get(key) ?? { split: s, days: new Map(), seconds: 0 };
    byTitle.set(key, w);
    const day = localDay(new Date(r.at));
    w.days.set(day, (w.days.get(day) ?? 0) + r.seconds);
    w.seconds += r.seconds;
  }
  const watched = [...byTitle.values()].filter((w) => w.seconds >= MIN_SECONDS);
  const items = groupBy(watched, (w) => itemKey(w.split)).map((group): HistoryItem => {
    const { kind, name } = group[0].split;
    return {
      key: itemKey(group[0].split), name, kind, also: false,
      sittings: kind === "movie" ? [...group[0].days].map(([day, seconds]) => ({ day, seconds })).sort((a, b) => a.day.localeCompare(b.day)) : [],
      seasons: kind === "movie" ? [] : groupBy(group, (w) => String(w.split.kind === "tv" && w.split.season))
        .map((of) => seasonOf(of[0].split.kind === "tv" ? of[0].split.season : null, of)).sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity)),
    };
  });
  return { items, extras: rows.length - kept.length, tooShort: byTitle.size - watched.length };
}
