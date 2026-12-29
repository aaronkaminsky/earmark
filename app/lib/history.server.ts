import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { consumptionEvent, importBatch, importItem, libraryEntry } from "../db/schema";
import { addConsumptionEvent, upsertLibraryEntry } from "./catalog.server";
import { getSeriesFollow, setSeriesFollowStatus, suppressSeriesSuggestion } from "./follows.server";
import { filmOf, numbered, seasonsOf, SERVICE_KEYS, SERVICES, type Choice, type HistoryStatus, type Match, type MatchStub, type Service } from "./history";
import { addReading, readingsOf } from "./read-dates.server";
import { listMovie, listSeasons } from "./screen.server";
import { recordUndo } from "./undo.server";
import type { HistoryItem, HistorySeason } from "./netflix";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.length <= 500;
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v));
const listOf = <T>(v: unknown, is: (x: unknown) => x is T): v is T[] => Array.isArray(v) && v.every(is);

const isSitting = (v: unknown): v is HistoryItem["sittings"][number] => isObj(v) && isDay(v.day) && isCount(v.seconds);
const isSeason = (v: unknown): v is HistorySeason => isObj(v) && isText(v.label) && (v.number === null || isCount(v.number))
  && listOf(v.episodes, isCount) && isCount(v.others) && isCount(v.seconds) && isDay(v.first) && isDay(v.last) && isDay(v.done)
  && (v.names === undefined || listOf(v.names, isText));
const isItem = (v: unknown): v is HistoryItem => isObj(v) && isText(v.key) && isText(v.name) && typeof v.also === "boolean"
  && listOf(v.sittings, isSitting) && listOf(v.seasons, isSeason)
  && ((v.kind === "movie" && v.sittings.length > 0) || (v.kind === "tv" && v.seasons.length > 0));

/** What the browser made of the file, or null when it isn't that. */
export function parseItems(json: string): HistoryItem[] | null {
  try {
    const v: unknown = JSON.parse(json);
    return listOf(v, isItem) && v.length ? v : null;
  } catch {
    return null;
  }
}

/** The one batch that holds this service's history. */
export const historyBatch = (db: Db, service: Service): number | null =>
  db.select({ id: importBatch.id }).from(importBatch).where(eq(importBatch.source, service)).get()?.id ?? null;

/** The part of an item that was not in what the user already added, or null when that was all of it. */
function newIn(item: HistoryItem, added: HistoryItem[]): HistoryItem | null {
  const labels = new Set(added.flatMap((a) => a.seasons.map((s) => s.label)));
  const lastDay = added.flatMap((a) => a.sittings.map((s) => s.day)).sort().at(-1) ?? "";
  const rest = { ...item, seasons: item.seasons.filter((s) => !labels.has(s.label)), sittings: item.sittings.filter((s) => s.day > lastDay) };
  return rest.seasons.length || rest.sittings.length ? rest : null;
}

/**
 * Keeps the items for review. A title waiting for a decision takes the new figures; one left out stays out; one added comes
 * back with only what is new, so loading a file twice adds nothing.
 */
export function stageHistory(db: Db, service: Service, items: HistoryItem[]): { added: number; updated: number; known: number } {
  return db.transaction(() => {
    const batchId = historyBatch(db, service) ?? db.insert(importBatch).values({ source: service, status: "done" }).returning().get().id;
    const rows = new Map<string, { id: number; status: string; raw: string; item: HistoryItem }[]>();
    for (const r of db.select().from(importItem).where(eq(importItem.batchId, batchId)).all()) {
      const item = JSON.parse(r.raw) as HistoryItem;
      rows.set(item.key, [...(rows.get(item.key) ?? []), { id: r.id, status: r.status, raw: r.raw, item }]);
    }
    const counts = { added: 0, updated: 0, known: 0 };
    for (const whole of items) {
      const had = rows.get(whole.key) ?? [];
      const item = had.some((r) => r.status === "skipped") ? null : newIn(whole, had.filter((r) => r.status === "resolved").map((r) => r.item));
      const open = had.find((r) => r.status !== "resolved" && r.status !== "skipped");
      const raw = JSON.stringify(item);
      if (!item || open?.raw === raw) counts.known++;
      else if (open) {
        // Episodes known by name need numbers, so its match is asked for again.
        const again = item.seasons.some((s) => s.names?.length) ? { status: "pending" as const } : {};
        db.update(importItem).set({ raw, ...again, updatedAt: new Date().toISOString() }).where(eq(importItem.id, open.id)).run();
        counts.updated++;
      } else {
        db.insert(importItem).values({ batchId, raw }).run();
        counts.added++;
      }
    }
    return counts;
  });
}

export type HistoryRow = { id: number; status: typeof importItem.$inferSelect.status; workId: number | null; item: HistoryItem; match: Match | MatchStub | null; choice: Choice };

function parseRow(r: typeof importItem.$inferSelect): HistoryRow {
  const match = r.candidates ? JSON.parse(r.candidates) as Match | MatchStub : null;
  return { id: r.id, status: r.status, workId: r.workId, item: numbered(JSON.parse(r.raw), match), match, choice: r.choice ? JSON.parse(r.choice) : {} };
}

export function historyRows(db: Db, service: Service, ids?: number[]): HistoryRow[] {
  const batchId = historyBatch(db, service);
  if (batchId === null) return [];
  return db.select().from(importItem).where(and(eq(importItem.batchId, batchId), ids && inArray(importItem.id, ids))).orderBy(importItem.id).all().map(parseRow);
}

/** The match itself, for a row waiting for a decision; null once only its number is kept. */
export const fullMatch = (r: HistoryRow): Match | null => (r.match && "at" in r.match ? r.match : null);

const stub = (m: Match | MatchStub | null): MatchStub | null => {
  if (!m?.kind) return null;
  if ("id" in m) return m;
  return m.kind === "movie" ? { kind: "movie", id: m.movie.id } : { kind: "tv", id: m.show.id };
};

function decide(db: Db, r: HistoryRow, status: "resolved" | "skipped", workId: number | null = null): void {
  // A guess left out is no answer: put back, it is looked for again.
  const kept = status === "skipped" && fullMatch(r)?.guess ? null : stub(r.match);
  db.update(importItem).set({ status, workId, candidates: kept && JSON.stringify(kept), updatedAt: new Date().toISOString() }).where(eq(importItem.id, r.id)).run();
}

type Viewing = { status: HistoryStatus; stoppedAt: number | null; days: string[]; first: string; last: string; finish?: boolean };

/**
 * Writes down what was watched. Something with a status keeps it, unless the user says to mark it watched. It gains dates only
 * if it was watched and has none, or has some from viewing history. Something given up on has no date of its own; the record of
 * when it was last watched is kept.
 */
function recordViewing(db: Db, service: Service, workId: number, v: Viewing): void {
  const raw = { first: v.first, last: v.last };
  const add = (occurredAt: string | undefined, added: boolean) =>
    addConsumptionEvent(db, workId, { source: service, occurredAt, rawData: JSON.stringify(added ? { ...raw, added } : raw) });
  const entry = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get();
  if (!entry) {
    upsertLibraryEntry(db, workId, { status: v.status, lastEpisode: v.status === "read" || v.status === "want_to_read" ? null : v.stoppedAt });
    if (v.status === "read") for (const day of v.days) add(day, true);
    else add(undefined, true);
    return;
  }
  const finish = v.finish && entry.status !== "read";
  if (finish) upsertLibraryEntry(db, workId, { status: "read", lastEpisode: null, statusOverridden: true });
  else if (entry.status !== "read" || v.status !== "read") return;
  const events = db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).all();
  const had = readingsOf(db, workId).map((r) => r.date);
  if (events.length && !had.length) {
    addReading(db, workId, v.days[0]);
    for (const day of v.days.slice(1)) add(day, false);
  } else if (finish || !events.length || events.some((e) => (SERVICE_KEYS as string[]).includes(e.source))) {
    for (const day of v.days) if (!had.includes(day)) add(day, false);
  }
}

/** What adding this row would write, or null when it isn't matched or every season is taken out. */
function toAdd(r: HistoryRow) {
  const match = r.status === "needs_review" ? fullMatch(r) : null;
  if (match?.kind === "movie") return { at: match.at, movie: match.movie, film: filmOf(r.item, match.movie, r.choice) };
  if (match?.kind !== "tv") return null;
  const seasons = seasonsOf(r.item, match.show, r.choice).seasons.filter((s) => !s.off);
  return seasons.length ? { at: match.at, show: match.show, seasons } : null;
}

function addRow(db: Db, service: Service, r: HistoryRow, what: NonNullable<ReturnType<typeof toAdd>>): void {
  // What TMDB said is as old as the lookup.
  const asked = new Date(what.at);
  if (what.film) {
    const { workId } = listMovie(db, what.movie, asked);
    recordViewing(db, service, workId, { ...what.film, stoppedAt: null, days: what.film.viewings, finish: r.choice.finish });
    decide(db, r, "resolved", workId);
    return;
  }
  const { seriesId, byNumber } = listSeasons(db, what.show, asked);
  const known = [...byNumber.values()].some((id) => db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).get());
  for (const s of what.seasons) recordViewing(db, service, byNumber.get(s.number)!, { ...s, days: [s.done], finish: r.choice.seasons?.[s.number]?.finish });
  if (r.choice.follow) setSeriesFollowStatus(db, seriesId, "active");
  // Hundreds of old shows would bury the ones worth following.
  else if (!known && !getSeriesFollow(db, seriesId)) suppressSeriesSuggestion(db, seriesId);
  decide(db, r, "resolved");
}

const label = (did: string, rows: HistoryRow[], after = "") => `${did} ${rows.length === 1 ? `"${rows[0].item.name}"` : rows.length}${after}`;

/** Adds what these rows say was watched, as one thing to undo. */
export function addRows(db: Db, service: Service, ids: number[]): { added: number } {
  const rows = historyRows(db, service, ids).filter(toAdd);
  if (rows.length) recordUndo(db, { label: label("Added", rows, ` from ${SERVICES[service].name}`), path: SERVICES[service].path }, () => rows.forEach((r) => addRow(db, service, r, toAdd(r)!)));
  return { added: rows.length };
}

/** Sets these rows aside without adding them. */
export function leaveOut(db: Db, service: Service, ids: number[]): { left: number } {
  const rows = historyRows(db, service, ids).filter((r) => r.status === "needs_review" || r.status === "unresolved");
  if (rows.length) recordUndo(db, { label: label("Left out", rows), path: SERVICES[service].path }, () => rows.forEach((r) => decide(db, r, "skipped")));
  return { left: rows.length };
}

/** A row left out goes back to be looked up, by its number if it had a match. */
export function putBack(db: Db, service: Service, id: number): void {
  db.update(importItem).set({ status: "pending", updatedAt: new Date().toISOString() })
    .where(and(eq(importItem.id, id), eq(importItem.batchId, historyBatch(db, service) ?? 0), eq(importItem.status, "skipped"))).run();
}

/** The last day viewing history has for this film or season. */
export function lastWatched(db: Db, workId: number): string | null {
  return db.$client.prepare("SELECT MAX(json_extract(raw_data, '$.last')) FROM consumption_event WHERE work_id = ? AND source IN (SELECT value FROM json_each(?))").pluck().get(workId, JSON.stringify(SERVICE_KEYS)) as string | null;
}
