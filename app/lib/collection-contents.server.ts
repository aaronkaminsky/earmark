import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { collectionContent, collectionItem, externalId, work } from "../db/schema";
import type { CollectionContents } from "./series-contents";

const isBookLink = and(eq(externalId.provider, "hardcover"), eq(externalId.entityType, "work"));

/** The library book with this Hardcover id. */
export const workIdOfBook = (db: Db, bookId: string): number | null =>
  db.select({ id: externalId.entityId }).from(externalId).where(and(isBookLink, eq(externalId.value, bookId))).get()?.id ?? null;

/** The library books added to a collection on its own page, by the Hardcover ids they have. */
export const itemBooks = (db: Db) => db.select({ itemId: collectionItem.id, collectionWorkId: collectionItem.collectionWorkId, hardcoverBookId: externalId.value })
  .from(collectionItem).innerJoin(externalId, and(isBookLink, eq(externalId.entityId, collectionItem.workId))).all();

/** The library books a collection holds directly. */
export function storyWorkIds(db: Db, workId: number): number[] {
  const ticked = db.select({ id: externalId.entityId }).from(collectionContent)
    .innerJoin(externalId, and(isBookLink, eq(externalId.value, collectionContent.hardcoverBookId))).where(eq(collectionContent.collectionWorkId, workId)).all();
  const added = db.select({ id: collectionItem.workId }).from(collectionItem)
    .where(and(eq(collectionItem.collectionWorkId, workId), isNotNull(collectionItem.workId))).all();
  return [...new Set([...ticked, ...added].map((r) => r.id!))].filter((id) => id !== workId);
}

/** The Hardcover book ids each requested collection work holds, ticked or added, sorted; works with none are absent. */
export function collectionContents(db: Db, workIds: readonly number[]): CollectionContents {
  if (workIds.length === 0) return {};
  const held: Record<number, Set<string>> = {};
  for (const r of itemBooks(db)) if (workIds.includes(r.collectionWorkId)) (held[r.collectionWorkId] ??= new Set()).add(r.hardcoverBookId);
  for (const r of db.select().from(collectionContent).where(inArray(collectionContent.collectionWorkId, [...workIds])).all()) {
    (held[r.collectionWorkId] ??= new Set()).add(r.hardcoverBookId);
  }
  return Object.fromEntries(Object.entries(held).map(([id, books]) => [id, [...books].sort()]));
}

/** Every Hardcover book id held by a work currently flagged as a collection. */
export function containedBookIds(db: Db): Set<string> {
  const flagged = db.select({ id: work.id }).from(work).where(eq(work.isCollection, true)).all().map((r) => r.id);
  return new Set(Object.values(collectionContents(db, flagged)).flat());
}
