import { eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { collectionContent, work } from "../db/schema";
import type { CollectionContents } from "./series-contents";

/** The ticked Hardcover book ids per requested collection work, sorted; works with none are absent. */
export function collectionContents(db: Db, workIds: readonly number[]): CollectionContents {
  if (workIds.length === 0) return {};
  const out: Record<number, string[]> = {};
  for (const r of db.select().from(collectionContent).where(inArray(collectionContent.collectionWorkId, [...workIds])).all()) {
    (out[r.collectionWorkId] ??= []).push(r.hardcoverBookId);
  }
  for (const ids of Object.values(out)) ids.sort();
  return out;
}

/** Every Hardcover book id ticked in a work currently flagged as a collection. */
export function containedBookIds(db: Db): Set<string> {
  return new Set(db.select({ id: collectionContent.hardcoverBookId }).from(collectionContent)
    .innerJoin(work, eq(work.id, collectionContent.collectionWorkId)).where(eq(work.treatAsCollection, true)).all().map((r) => r.id));
}
