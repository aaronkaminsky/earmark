import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { importBatch, importItem } from "../db/schema";
import type { HistoryItem, HistorySeason } from "./netflix";

/** The source of the one batch that holds viewing history, and of the viewings that come from it. */
export const NETFLIX = "netflix";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.length <= 500;
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v));
const listOf = <T>(v: unknown, is: (x: unknown) => x is T): v is T[] => Array.isArray(v) && v.every(is);

const isSitting = (v: unknown): v is HistoryItem["sittings"][number] => isObj(v) && isDay(v.day) && isCount(v.seconds);
const isSeason = (v: unknown): v is HistorySeason => isObj(v) && isText(v.label) && (v.number === null || isCount(v.number))
  && listOf(v.episodes, isCount) && isCount(v.others) && isCount(v.seconds) && isDay(v.first) && isDay(v.last) && isDay(v.done);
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

export const netflixBatch = (db: Db): number | null =>
  db.select({ id: importBatch.id }).from(importBatch).where(eq(importBatch.source, NETFLIX)).get()?.id ?? null;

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
export function stageHistory(db: Db, items: HistoryItem[]): { added: number; updated: number; known: number } {
  return db.transaction(() => {
    const batchId = netflixBatch(db) ?? db.insert(importBatch).values({ source: NETFLIX, status: "done" }).returning().get().id;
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
        db.update(importItem).set({ raw, updatedAt: new Date().toISOString() }).where(eq(importItem.id, open.id)).run();
        counts.updated++;
      } else {
        db.insert(importItem).values({ batchId, raw }).run();
        counts.added++;
      }
    }
    return counts;
  });
}
