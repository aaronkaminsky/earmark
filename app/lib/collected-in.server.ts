import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { collectionContent, collectionItem, collectionStory, externalId, libraryEntry, work } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import type { CollectedIn } from "./collected-in";
import { hardcoverSaysCollection } from "./collection-answer.server";
import { authorsOf, collectionListing } from "./collection-listing.server";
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

/** The collections that hold this book: ticked, by its Hardcover links, or added as itself. */
export async function collectionsHolding(db: Db, source: SeriesSource | null, workId: number): Promise<CollectedIn[]> {
  const ids = db.selectDistinct({ id: collectionContent.collectionWorkId }).from(collectionContent)
    .innerJoin(externalId, and(eq(externalId.value, collectionContent.hardcoverBookId), eq(externalId.provider, "hardcover"),
      eq(externalId.entityType, "work"), eq(externalId.entityId, workId))).all().map((r) => r.id);
  const added = db.select({ id: collectionItem.collectionWorkId }).from(collectionItem).where(eq(collectionItem.workId, workId)).all().map((r) => r.id);
  return collectionsAmong(db, source, [...new Set([...ids, ...added])].filter((id) => id !== workId));
}

/**
 * The collections that hold each row's book, by row id; rows in none are absent. A row has no Hardcover id, so it
 * matches by title and author. Listed books have their own; a typed story has its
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
    ...db.selectDistinct({ id: collectionItem.collectionWorkId }).from(collectionItem).all(),
  ].map((r) => r.id);
  for (const c of await collectionsAmong(db, source, [...new Set(ids)])) {
    const own = authorsOf(db, c.workId);
    const keys = new Set((await collectionListing(db, source, c.workId)).stories
      .flatMap((b) => keysOf(b.listTitle, b.authors.length ? b.authors : own)));
    for (const r of rows) if (keysOf(r.title, r.authors).some((k) => keys.has(k))) (out[r.id] ??= []).push(c);
  }
  return out;
}

const keysOf = (title: string, authors: string[]) =>
  authors.flatMap((a) => [matchKey(title, a), matchKey(stripParentheticals(title), a)]);
