import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { collectionContent, collectionStory, externalId, libraryEntry, series, seriesWork, work } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import type { CollectedIn } from "./collected-in";
import { hardcoverSaysCollection } from "./collection-answer.server";
import { collectionListing } from "./collection-listing.server";
import { matchKey, stripParentheticals } from "./normalize";

/** Of these works, the ones that are collections now: ticks are kept when a book is told it isn't one. */
async function collectionsAmong(db: Db, source: SeriesSource | null, workIds: number[]): Promise<CollectedIn[]> {
  if (!workIds.length) return [];
  const rows = db.select({ workId: work.id, title: work.title, status: libraryEntry.status, answer: work.isCollection })
    .from(work).leftJoin(libraryEntry, eq(libraryEntry.workId, work.id))
    .where(inArray(work.id, workIds)).orderBy(work.title).all();
  const out: CollectedIn[] = [];
  for (const { answer, ...c } of rows) if (answer ?? await hardcoverSaysCollection(db, source, c.workId)) out.push(c);
  return out;
}

/** The collections whose ticked contents include this book, by its Hardcover links. */
export async function collectionsHolding(db: Db, source: SeriesSource | null, workId: number): Promise<CollectedIn[]> {
  const ids = db.selectDistinct({ id: collectionContent.collectionWorkId }).from(collectionContent)
    .innerJoin(externalId, and(eq(externalId.value, collectionContent.hardcoverBookId), eq(externalId.provider, "hardcover"),
      eq(externalId.entityType, "work"), eq(externalId.entityId, workId))).all().map((r) => r.id);
  return collectionsAmong(db, source, ids.filter((id) => id !== workId));
}

/**
 * The collections that hold each row's book, by row id; rows in none are absent. A row has no Hardcover id, so it
 * matches by title and author. Ticked books get theirs from the cached Hardcover lists; a typed story has its
 * collection's authors.
 */
export async function collectionsForRows(
  db: Db, source: SeriesSource | null, rows: readonly { id: number; title: string; authors: string[] }[],
): Promise<Record<number, CollectedIn[]>> {
  const out: Record<number, CollectedIn[]> = {};
  if (!rows.length) return out;
  const ids = [
    ...db.selectDistinct({ id: collectionContent.collectionWorkId }).from(collectionContent).all(),
    ...db.selectDistinct({ id: collectionStory.collectionWorkId }).from(collectionStory).all(),
  ].map((r) => r.id);
  for (const c of await collectionsAmong(db, source, [...new Set(ids)])) {
    const inSeries = db.select({ id: series.id, name: series.name }).from(seriesWork)
      .innerJoin(series, eq(series.id, seriesWork.seriesId)).where(eq(seriesWork.workId, c.workId)).all();
    const own = creatorNames(db, c.workId);
    const keys = new Set((await collectionListing(db, source, c.workId, inSeries)).flatMap((l) => l.books)
      .flatMap((b) => keysOf(b.listTitle, b.authors.length ? b.authors : own)));
    for (const r of rows) if (keysOf(r.title, r.authors).some((k) => keys.has(k))) (out[r.id] ??= []).push(c);
  }
  return out;
}

const keysOf = (title: string, authors: string[]) =>
  authors.flatMap((a) => [matchKey(title, a), matchKey(stripParentheticals(title), a)]);

function creatorNames(db: Db, workId: number): string[] {
  return (db.$client.prepare("SELECT c.name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id WHERE wc.work_id = ?")
    .all(workId) as { name: string }[]).map((c) => c.name);
}
