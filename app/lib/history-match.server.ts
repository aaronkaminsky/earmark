import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { importItem } from "../db/schema";
import { ProviderUnavailableError } from "../providers/http.server";
import type { ScreenHit, ScreenSource } from "../providers/types";
import type { Match, MatchStub } from "./history";
import { netflixBatch } from "./history.server";
import type { HistoryItem } from "./netflix";
import { guessesOf, nameKey, namesOf } from "./history-names";
import { normalizeSeriesName } from "./normalize";

const OTHERS = 6;

/** Raise this when matching improves, and what couldn't be matched is looked up again. */
const RULES = 2;

type Extra = Pick<Match, "check" | "others" | "guess">;

/** The film or show itself, as a match. */
export async function fetchMatch(source: ScreenSource, { kind, id }: MatchStub, now: Date, more: Extra = { check: false, others: [] }): Promise<Match | null> {
  const base = { at: now.toISOString(), ...more };
  if (kind === "movie") {
    const movie = await source.movie(id);
    return movie && { ...base, kind, movie };
  }
  const show = await source.show(id);
  return show && { ...base, kind, show };
}

/**
 * Finds the film or show of this name, however it is spelled. Failing that, one the name fits once words Netflix may have
 * added are taken off, as a guess. Anything else is only offered.
 */
export async function matchItem(source: ScreenSource, item: HistoryItem, stub: MatchStub | null, now: Date, before?: Extra): Promise<Match> {
  const again = stub && await fetchMatch(source, stub, now, before);
  if (again) return again;
  const seen = new Map<string, ScreenHit>();
  const kinds = item.kind === "movie" ? ["movie", "tv"] as const : ["tv", "movie"] as const;
  const look = async (name: string, kind: ScreenHit["kind"], guess: boolean): Promise<Match | null> => {
    const hits = await source.search(name, { kind });
    for (const h of hits) seen.set(`${h.kind} ${h.id}`, { ...h, overview: null });
    const exact = hits.filter((h) => normalizeSeriesName(h.title) === normalizeSeriesName(name));
    const same = exact.length ? exact : hits.filter((h) => nameKey(h.title) === nameKey(name));
    if (!same.length) return null;
    seen.delete(`${kind} ${same[0].id}`);
    return fetchMatch(source, { kind, id: same[0].id }, now, {
      check: same.length > 1 || kind !== item.kind, others: [...seen.values()].slice(0, OTHERS), ...(guess ? { guess } : {}),
    });
  };
  for (const kind of kinds) {
    for (const name of namesOf(item.name)) {
      const match = await look(name, kind, false);
      if (match) return match;
    }
  }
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
  const batchId = netflixBatch(db);
  if (batchId === null) return [];
  return db.select().from(importItem).where(and(eq(importItem.batchId, batchId), sql`(${importItem.status} = 'pending' OR (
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
export async function runHistoryMatch(db: Db, source: ScreenSource, now: () => Date = () => new Date()): Promise<{ failed: string | null }> {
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
}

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
