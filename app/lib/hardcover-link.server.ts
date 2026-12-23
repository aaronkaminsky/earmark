import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { externalId, pairingRejection, series } from "../db/schema";
import { ProviderAuthError, ProviderUnavailableError } from "../providers/http.server";
import type { SeriesSource } from "../providers/types";
import { chooseSeries, parseHardcoverSeriesRef, type SeriesVote } from "./series-match";

const PROVIDER = "hardcover";
export const UNMATCHED_RETRY_MS = 30 * 24 * 60 * 60 * 1000;

type WorkIsbn = { workId: number; isbn: string };

/** Each work in the series with its first ISBN; optionally only works with no Hardcover link yet. */
function seriesWorkIsbns(db: Db, seriesId: number, onlyUnlinked: boolean): WorkIsbn[] {
  return (db.$client.prepare(
    `SELECT sw.work_id workId,
            (SELECT COALESCE(e.isbn_13, e.isbn_10) FROM edition e
             WHERE e.work_id = sw.work_id AND COALESCE(e.isbn_13, e.isbn_10) IS NOT NULL
             ORDER BY e.id LIMIT 1) isbn
     FROM series_work sw
     WHERE sw.series_id = ?
       AND (? = 0 OR NOT EXISTS (SELECT 1 FROM external_id x
            WHERE x.entity_type = 'work' AND x.entity_id = sw.work_id AND x.provider = '${PROVIDER}'))
     ORDER BY sw.position IS NULL, sw.position, sw.work_id`,
  ).all(seriesId, onlyUnlinked ? 1 : 0) as { workId: number; isbn: string | null }[])
    .filter((r): r is WorkIsbn => !!r.isbn);
}

/** Links a work to its Hardcover book, unless the user said it isn't that book. */
export function linkWorkToBook(db: Db, workId: number, bookId: string): void {
  const rejected = db.select().from(pairingRejection)
    .where(and(eq(pairingRejection.workId, workId), eq(pairingRejection.hardcoverBookId, bookId))).get();
  if (rejected) return;
  db.insert(externalId).values({ entityType: "work", entityId: workId, provider: PROVIDER, value: bookId })
    .onConflictDoNothing().run();
}

/**
 * Looks the works up, links each to its Hardcover book, and returns every series those books
 * belong to as votes. The unique index on (provider, value, entity_type) lets one Hardcover book
 * link to only one work, so a duplicate's link is a no-op — slice 2 finds duplicates from the
 * cached lookups instead.
 */
async function lookUpAndLink(db: Db, source: SeriesSource, rows: WorkIsbn[]): Promise<SeriesVote[]> {
  if (!rows.length) return [];
  const found = await source.booksByIsbn(rows.map((r) => r.isbn));
  const votes = new Map<string, SeriesVote>();
  for (const r of rows) {
    const hit = found.get(r.isbn);
    if (!hit) continue;
    linkWorkToBook(db, r.workId, hit.bookId);
    for (const s of hit.series) {
      const v = votes.get(s.externalId) ?? { ...s, votes: 0 };
      v.votes++;
      votes.set(s.externalId, v);
    }
  }
  return [...votes.values()];
}

export async function linkSeriesWorks(db: Db, source: SeriesSource, seriesId: number): Promise<void> {
  await lookUpAndLink(db, source, seriesWorkIsbns(db, seriesId, true));
}

function getSeries(db: Db, seriesId: number) {
  const s = db.select().from(series).where(eq(series.id, seriesId)).get();
  if (!s) throw new Error("series not found");
  return s;
}

/** Matches the series automatically. Leaves a user's choice (manual or unlinked) alone. */
export async function resolveSeries(db: Db, source: SeriesSource, seriesId: number): Promise<void> {
  const s = getSeries(db, seriesId);
  if (s.hardcoverStatus === "manual" || s.hardcoverStatus === "unlinked") return;
  // All works, not only unlinked ones: a re-match after "Match now" needs their votes too. The
  // lookups are cached for 30 days, so repeating them is free.
  const votes = await lookUpAndLink(db, source, seriesWorkIsbns(db, seriesId, false));
  const choice = chooseSeries(s.name, votes);
  const checkedAt = new Date().toISOString();
  db.update(series).set(choice
    ? { hardcoverSeriesId: Number(choice.externalId), hardcoverName: choice.name, hardcoverSlug: choice.slug,
        hardcoverStatus: "matched", hardcoverCheckedAt: checkedAt }
    : { hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null,
        hardcoverStatus: "unmatched", hardcoverCheckedAt: checkedAt })
    // A user's Unlink or manual set during the lookup above must win.
    .where(and(eq(series.id, seriesId), or(isNull(series.hardcoverStatus), inArray(series.hardcoverStatus, ["matched", "unmatched"]))))
    .run();
}

export async function setSeriesManually(
  db: Db, source: SeriesSource, seriesId: number, input: string,
): Promise<{ error: string | null }> {
  getSeries(db, seriesId);
  const ref = parseHardcoverSeriesRef(input);
  if (!ref) return { error: "That isn't a Hardcover series URL or id." };
  let match;
  try {
    match = await source.findSeries(ref);
  } catch (e) {
    return { error: hardcoverErrorMessage(e) };
  }
  if (!match) return { error: "No Hardcover series found for that URL or id." };
  db.update(series).set({
    hardcoverSeriesId: Number(match.externalId), hardcoverName: match.name, hardcoverSlug: match.slug,
    hardcoverStatus: "manual", hardcoverCheckedAt: new Date().toISOString(),
  }).where(eq(series.id, seriesId)).run();
  try {
    await linkSeriesWorks(db, source, seriesId);
  } catch (e) {
    // The match is saved; linking catches up on the next check.
    console.error("linking works after a manual match failed:", e);
  }
  return { error: null };
}

export function unlinkSeries(db: Db, seriesId: number): void {
  db.update(series).set({ hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null, hardcoverStatus: "unlinked" })
    .where(eq(series.id, seriesId)).run();
}

export function clearSeriesMatch(db: Db, seriesId: number): void {
  db.update(series).set({ hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null,
    hardcoverStatus: null, hardcoverCheckedAt: null }).where(eq(series.id, seriesId)).run();
}

/** Every Hardcover book id linked to some library work. */
export function hardcoverBookIdsInLibrary(db: Db): Set<string> {
  return new Set(db.select({ v: externalId.value }).from(externalId)
    .where(and(eq(externalId.provider, PROVIDER), eq(externalId.entityType, "work"))).all().map((r) => r.v));
}

export function hardcoverErrorMessage(e: unknown): string {
  if (e instanceof ProviderAuthError) return "Hardcover rejected the API token — check HARDCOVER_API_TOKEN.";
  if (e instanceof ProviderUnavailableError) return "Hardcover is unavailable right now. Try again later.";
  return "Matching on Hardcover failed.";
}
