// Reads Netflix's ViewingActivity.csv and groups one profile's rows into shows and films. Client-safe: the file stays in the browser.
import { normalizeSeriesName } from "./normalize";
import { localDay } from "./read-date";

export type NetflixRow = {
  profile: string; title: string;
  /** UTC, "YYYY-MM-DD HH:MM:SS". */
  at: string;
  seconds: number;
  /** A trailer, clip or recap. */
  extra: boolean;
};

export type HistorySeason = {
  /** The season as the service words it, which may be empty. */
  label: string;
  number: number | null;
  /** The numbers of the episodes watched, in order. */
  episodes: number[];
  /** How many more were watched whose number isn't given. */
  others: number;
  /** What those others are called, when the service names episodes and doesn't number them. */
  names?: string[];
  seconds: number;
  /** The first and last days any of it was watched, and the day its last new episode was. */
  first: string; last: string; done: string;
};

export type HistoryItem = {
  key: string; name: string; kind: "movie" | "tv";
  /** Someone else on the account watched it too. */
  also: boolean;
  sittings: { day: string; seconds: number }[];
  seasons: HistorySeason[];
};

const NOT_NETFLIX = { error: "That doesn't look like Netflix's viewing activity. Choose ViewingActivity.csv." };
/** Less than this of a film or an episode, in all, doesn't count as watching it. */
export const MIN_SECONDS = 5 * 60;

/** Every field of every line. A line end inside quotes belongs to its field. */
export function csvLines(text: string): string[][] {
  const lines: string[][] = [];
  let line: string[] = [];
  for (const m of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    // The pattern also matches the nothing left after the last line.
    if (m.index === text.length && !line.length) break;
    line.push(m[1] === undefined ? m[2] : m[1].replaceAll('""', '"'));
    if (m[3] === ",") continue;
    lines.push(line);
    line = [];
    if (m[3] === "") break;
  }
  return lines;
}

export function readNetflixCsv(text: string): { rows: NetflixRow[] } | { error: string } {
  const [head = [], ...lines] = csvLines(text.replace(/^\uFEFF/, ""));
  const [took, at, profile, extra, title] = ["Duration", "Start Time", "Profile Name", "Supplemental Video Type", "Title"].map((c) => head.indexOf(c));
  if ([took, at, profile, extra, title].includes(-1)) return NOT_NETFLIX;
  return {
    rows: lines.flatMap((l) => {
      const time = /^(\d+):(\d\d):(\d\d)$/.exec(l[took]);
      if (!time || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(l[at] ?? "") || !l[title]?.trim()) return [];
      return [{ profile: l[profile], title: l[title], at: l[at], seconds: +time[1] * 3600 + +time[2] * 60 + +time[3], extra: !!l[extra]?.trim() }];
    }),
  };
}

export function profilesOf(rows: NetflixRow[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.profile, (counts.get(r.profile) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

type Split = { kind: "movie"; name: string }
  | { kind: "tv"; name: string; label: string; season: number | null; episode: number | null; episodeTitle: string };

const EPISODE = /\s*\(Episode (\d+)\)$/;
const SURE_SEASON = /^(?:(?:Season|Series) (\d+)|Limited Series)$/i;
const ANY_SEASON = /^(?:(?:Season|Series|Volume|Part|Book|Chapter|Collection) )?(\d{1,3})$|^Limited Series$/i;

/**
 * "Show: Season 2: The Pier (Episode 4)". The episode's number marks television, as does a season with something after it.
 * Without a number only the plainest season words do, since films have parts and chapters too.
 */
export function splitTitle(title: string): Split {
  const numbered = EPISODE.exec(title);
  const parts = title.replace(EPISODE, "").split(":").map((p) => p.trim());
  const at = parts.findIndex((p, i) => i > 0 && i < parts.length - 1 && (numbered ? ANY_SEASON : SURE_SEASON).test(p));
  if (!numbered && at < 0) return { kind: "movie", name: title.trim() };
  const episode = numbered ? Number(numbered[1]) : null;
  const make = (nameEnd: number, label: string, season: number | null, from: number) =>
    ({ kind: "tv" as const, name: parts.slice(0, nameEnd).join(": "), label, season, episode, episodeTitle: parts.slice(from).join(": ") });
  if (at > 0) {
    const number = /\d+$/.exec(parts[at]);
    return make(at, parts[at], number ? Number(number[0]) : null, at + 1);
  }
  // A season with a name of its own: what stands just before the episode.
  if (parts.length > 2) return make(parts.length - 2, parts[parts.length - 2], null, parts.length - 1);
  return make(1, "", null, 1);
}

const dayOf = (at: string) => localDay(new Date(`${at.replace(" ", "T")}Z`));
const keyOf = (s: Split) => `${s.kind}|${normalizeSeriesName(s.name) || s.name}`;

/** One film or episode, with the seconds watched on each day. */
type Watched = { split: Split; days: Map<string, number>; seconds: number };

/** What was watched long enough to count, and how much was not. */
function watchedOn(rows: NetflixRow[]): { watched: Watched[]; tooShort: number } {
  const known = [...new Set(rows.flatMap((r) => { const s = splitTitle(r.title); return s.kind === "tv" && s.season !== null && s.name ? [s.name] : []; }))]
    .sort((a, b) => b.length - a.length);
  const byTitle = new Map<string, Watched>();
  for (const r of rows) {
    let w = byTitle.get(r.title);
    if (!w) {
      let split = splitTitle(r.title);
      // A season's own name may hold a colon, so go by a show's name seen elsewhere.
      const show = split.kind === "tv" && split.season === null ? known.find((n) => r.title.startsWith(`${n}: `)) : undefined;
      if (show && split.kind === "tv") {
        const rest = r.title.slice(show.length + 2).replace(EPISODE, "").split(": ");
        split = { ...split, name: show, label: rest.length > 1 ? rest[0].trim() : "", episodeTitle: rest.slice(rest.length > 1 ? 1 : 0).join(": ") };
      }
      byTitle.set(r.title, (w = { split, days: new Map(), seconds: 0 }));
    }
    const day = dayOf(r.at);
    w.days.set(day, (w.days.get(day) ?? 0) + r.seconds);
    w.seconds += r.seconds;
  }
  const watched = [...byTitle.values()].filter((w) => w.seconds >= MIN_SECONDS);
  return { watched, tooShort: byTitle.size - watched.length };
}

function seasonOf(label: string, number: number | null, watched: Watched[]): HistorySeason {
  const numbered = new Map<number, string>();
  const others = new Map<string, string>();
  const days: string[] = [];
  for (const { split, days: on } of watched) {
    if (split.kind !== "tv") continue;
    const mine = [...on.keys()].sort();
    days.push(...mine);
    const keep = <K,>(m: Map<K, string>, k: K) => { const had = m.get(k); if (!had || mine[0] < had) m.set(k, mine[0]); };
    if (split.episode === null) keep(others, split.episodeTitle);
    else keep(numbered, split.episode);
  }
  days.sort();
  return {
    label, number, episodes: [...numbered.keys()].sort((a, b) => a - b), others: others.size,
    seconds: watched.reduce((n, w) => n + w.seconds, 0),
    first: days[0], last: days.at(-1)!, done: [...numbered.values(), ...others.values()].sort().at(-1)!,
  };
}

function groupBy<T>(list: T[], key: (t: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const t of list) groups.set(key(t), [...(groups.get(key(t)) ?? []), t]);
  return groups;
}

/** One profile's viewing as shows and films, and how many titles were left out. */
export function groupHistory(rows: NetflixRow[], profile: string): { items: HistoryItem[]; extras: number; tooShort: number } {
  const mine = rows.filter((r) => r.profile === profile);
  const others = new Set(watchedOn(rows.filter((r) => r.profile !== profile && !r.extra)).watched.map((w) => keyOf(w.split)));
  const { watched, tooShort } = watchedOn(mine.filter((r) => !r.extra));
  const items = [...groupBy(watched, (w) => keyOf(w.split))].map(([key, group]): HistoryItem => {
    const { kind, name } = group[0].split;
    const days = new Map<string, number>();
    if (kind === "movie") for (const w of group) for (const [day, s] of w.days) days.set(day, (days.get(day) ?? 0) + s);
    return {
      key, name, kind, also: others.has(key),
      sittings: [...days].map(([day, seconds]) => ({ day, seconds })).sort((a, b) => a.day.localeCompare(b.day)),
      seasons: kind === "movie" ? [] : [...groupBy(group, (w) => (w.split.kind === "tv" ? w.split.label : ""))]
        .map(([label, of]) => seasonOf(label, of[0].split.kind === "tv" ? of[0].split.season : null, of))
        .sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || a.first.localeCompare(b.first)),
    };
  });
  return { items, extras: mine.filter((r) => r.extra).length, tooShort };
}
