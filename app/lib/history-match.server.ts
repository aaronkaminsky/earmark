import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { importItem } from "../db/schema";
import { ProviderUnavailableError, patient } from "../providers/http.server";
import type { ScreenHit, ScreenShow, ScreenSource } from "../providers/types";
import { placeOf, SERVICE_KEYS, type Match, type MatchStub } from "./history";
import { historyBatch } from "./history.server";
import type { HistoryItem } from "./netflix";
import { guessesOf, nameKey, namesOf } from "./history-names";
import { normalizeSeriesName } from "./normalize";

const OTHERS = 6;

/** Raise this when matching improves, and what couldn't be matched is looked up again. */
const RULES = 2;

type Extra = Pick<Match, "check" | "others" | "guess">;

const EPISODE_NUMBER = /^(?:Episode|Chapter) (\d{1,3})\b/i;

/** TMDB's numbers for the episodes this item only names, by the season's label. */
async function numbersOf(source: ScreenSource, item: HistoryItem, show: ScreenShow): Promise<Match["numbers"]> {
  const numbers: NonNullable<Match["numbers"]> = {};
  for (const s of item.seasons) {
    const season = s.names?.length ? placeOf(s, show, {}) : null;
    if (season === null) continue;
    const list = (await source.episodes?.(show.id, season)) ?? [];
    const byName = new Map(list.flatMap((e) => (e.name ? [[nameKey(e.name), e.number] as const] : [])));
    const known = new Set(list.map((e) => e.number));
    const found: Record<string, number> = {};
    for (const name of s.names!) {
      const said = Number(EPISODE_NUMBER.exec(name)?.[1] ?? NaN);
      // "Chapter 6: Every Day" may be plain "Every Day" at TMDB.
      const n = byName.get(nameKey(name)) ?? byName.get(nameKey(name.replace(/^[^:]+:\s+/, ""))) ?? (known.has(said) ? said : undefined);
      if (n !== undefined && !Object.values(found).includes(n)) found[name] = n;
    }
    if (Object.keys(found).length) numbers[s.label] = found;
  }
  return Object.keys(numbers).length ? numbers : undefined;
}

/** The film or show itself, as a match for this item. */
export async function fetchMatch(source: ScreenSource, { kind, id }: MatchStub, item: HistoryItem, now: Date, more: Extra = { check: false, others: [] }): Promise<Match | null> {
  const base = { at: now.toISOString(), ...more };
  if (kind === "movie") {
    const movie = await source.movie(id);
    return movie && { ...base, kind, movie };
  }
  const show = await source.show(id);
  if (!show) return null;
  const numbers = await numbersOf(source, item, show);
  return { ...base, ...(numbers ? { numbers } : {}), kind, show };
}

const daysOf = (item: HistoryItem) => [...item.sittings.map((s) => s.day), ...item.seasons.flatMap((s) => [s.first, s.last])].sort();

/** How badly the show's seasons fit what was watched of them: lower is better. */
function misfit(item: HistoryItem, show: ScreenShow): number {
  let wrong = 0;
  let exact = 0;
  for (const s of item.seasons) {
    if (s.number === null) continue;
    const season = show.seasons.find((x) => x.number === s.number);
    // Without numbers, how many there were says as much as can be known.
    const top = Math.max(s.others && !s.episodes.length ? s.others : 0, ...s.episodes);
    if (!season || (season.episodes !== null && top > season.episodes) || (season.releaseDate && season.releaseDate > s.last)) wrong++;
    else if (top && top === season.episodes) exact++;
  }
  // One season that can't be right outweighs any number that end where the viewing did.
  return wrong * 1000 - exact;
}

/** Of several shows with one name, the first that fits best, and whether another fits as well. */
async function bestShow(source: ScreenSource, item: HistoryItem, hits: ScreenHit[]): Promise<{ hit: ScreenHit; tied: boolean }> {
  const scored: { hit: ScreenHit; score: number }[] = [];
  for (const hit of hits.slice(0, OTHERS)) {
    const show = await source.show(hit.id);
    if (show) scored.push({ hit, score: misfit(item, show) });
  }
  const best = Math.min(...scored.map((s) => s.score));
  const fitting = scored.filter((s) => s.score === best);
  return { hit: fitting[0]?.hit ?? hits[0], tied: fitting.length !== 1 };
}

/**
 * Finds the film or show of this name, however it is spelled. Of several, it takes one that was out when this was watched,
 * and the show whose seasons fit. Failing that, one the name fits once words Netflix may have
 * added are taken off, as a guess. Anything else is only offered.
 */
export async function matchItem(source: ScreenSource, item: HistoryItem, stub: MatchStub | null, now: Date, before?: Extra): Promise<Match> {
  const again = stub && await fetchMatch(source, stub, item, now, before);
  if (again) return again;
  const seen = new Map<string, ScreenHit>();
  const kinds = item.kind === "movie" ? ["movie", "tv"] as const : ["tv", "movie"] as const;
  const watched = daysOf(item);
  const [firstYear, lastYear] = [watched[0], watched.at(-1)!].map((d) => Number(d.slice(0, 4)));
  const yearInName = Number(/\(((?:19|20)\d\d)\)\s*$/.exec(item.name)?.[1] ?? NaN);
  /** One of the name that came out only after this was watched. */
  let late: ScreenHit | null = null;
  const take = (hit: ScreenHit, check: boolean, guess: boolean) => {
    seen.delete(`${hit.kind} ${hit.id}`);
    return fetchMatch(source, { kind: hit.kind, id: hit.id }, item, now, { check, others: [...seen.values()].slice(0, OTHERS), ...(guess ? { guess } : {}) });
  };
  const look = async (name: string, kind: ScreenHit["kind"], guess: boolean): Promise<Match | null> => {
    const hits = await source.search(name, { kind });
    for (const h of hits) seen.set(`${h.kind} ${h.id}`, { ...h, overview: null });
    const exact = hits.filter((h) => normalizeSeriesName(h.title) === normalizeSeriesName(name));
    const same = exact.length ? exact : hits.filter((h) => nameKey(h.title) === nameKey(name));
    const by = (year: number) => same.filter((h) => h.year === null || h.year <= year);
    const named = same.filter((h) => h.year === yearInName);
    const fits = named.length ? named : by(firstYear);
    if (!fits.length) {
      late ??= same[0];
      return null;
    }
    const best = kind === "tv" && fits.length > 1 ? await bestShow(source, item, fits) : { hit: fits[0], tied: !named.length && by(lastYear).length > 1 };
    return take(best.hit, best.tied || kind !== item.kind, guess);
  };
  for (const kind of kinds) {
    for (const name of namesOf(item.name)) {
      const match = await look(name, kind, false);
      if (match) return match;
    }
  }
  const tooLate = late && await take(late, false, true);
  if (tooLate) return tooLate;
  for (const name of guessesOf(item.name)) {
    for (const kind of kinds) {
      const match = await look(name, kind, true);
      if (match) return match;
    }
  }
  return { ...nothing(now), others: [...seen.values()].slice(0, OTHERS) };
}

const nothing = (now: Date): Match => ({ at: now.toISOString(), kind: null, check: false, others: [], v: RULES });

const AT_ONCE = 4;
const RENEW_DAYS = 90;
const DAY_MS = 86_400_000;

/** Rows not looked up yet, those still undecided whose match is getting old, and those older rules couldn't match. */
function dueForMatch(db: Db, now: Date) {
  const batches = SERVICE_KEYS.flatMap((s) => historyBatch(db, s) ?? []);
  if (!batches.length) return [];
  return db.select().from(importItem).where(and(inArray(importItem.batchId, batches), sql`(${importItem.status} = 'pending' OR (
    ${importItem.status} IN ('needs_review', 'unresolved') AND json_extract(${importItem.candidates}, '$.at') < ${new Date(now.getTime() - RENEW_DAYS * DAY_MS).toISOString()})
    OR (${importItem.status} = 'unresolved' AND COALESCE(json_extract(${importItem.candidates}, '$.v'), 1) < ${RULES}))`))
    .orderBy(importItem.id).all();
}

/** What is known of the match from before: its number, and how sure it was. */
function earlier(candidates: string | null): { stub: MatchStub | null; more?: Extra } {
  const m = candidates ? JSON.parse(candidates) as Match | MatchStub : null;
  if (!m?.kind) return { stub: null };
  if ("id" in m) return { stub: m };
  return {
    stub: m.kind === "movie" ? { kind: "movie", id: m.movie.id } : { kind: "tv", id: m.show.id },
    more: { check: m.check, others: m.others, ...(m.guess ? { guess: m.guess } : {}) },
  };
}

/** Looks up everything that is due. An outage ends it, and what is left waits for the next run. */
export const runHistoryMatch = patient(async function runHistoryMatch(db: Db, source: ScreenSource, now: () => Date = () => new Date()): Promise<{ failed: string | null }> {
  const due = dueForMatch(db, now());
  let failed: string | null = null;
  const worker = async () => {
    for (let r = due.shift(); r && failed === null; r = due.shift()) {
      let match: Match;
      try {
        const { stub, more } = earlier(r.candidates);
        match = await matchItem(source, JSON.parse(r.raw) as HistoryItem, stub, now(), more);
      } catch (e) {
        if (e instanceof ProviderUnavailableError) { failed = e.message; return; }
        match = nothing(now());
      }
      // The user may have matched it, or decided on it, while TMDB was answering.
      db.update(importItem).set({ candidates: JSON.stringify(match), status: match.kind ? "needs_review" : "unresolved" })
        .where(and(eq(importItem.id, r.id), eq(importItem.status, r.status), r.candidates === null ? isNull(importItem.candidates) : eq(importItem.candidates, r.candidates))).run();
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return { failed };
});

const REST_AFTER_FAILURE_MS = 60_000;
let running = false;
let restUntil = 0;

export const isHistoryMatchRunning = () => running;

/** Runs the lookups in the background unless they are running, nothing is due, or TMDB has just failed. */
export function maybeStartHistoryMatch(db: Db, source: ScreenSource | null): boolean {
  if (!source || running || Date.now() < restUntil || !dueForMatch(db, new Date()).length) return false;
  running = true;
  void runHistoryMatch(db, source)
    .then(({ failed }) => {
      if (!failed) return;
      restUntil = Date.now() + REST_AFTER_FAILURE_MS;
      // The message holds the address asked for, and so a title: it stays out of the log.
      console.error("matching viewing history stopped: TMDB isn't answering");
    })
    .catch((e) => {
      restUntil = Date.now() + REST_AFTER_FAILURE_MS;
      console.error("matching viewing history failed:", e);
    })
    .finally(() => { running = false; });
  return true;
}
