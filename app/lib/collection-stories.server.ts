import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { collectionStory } from "../db/schema";
import { CompareError } from "./series-compare.server";
import type { CollectionStories, CollectionStory } from "./series-contents";

export function collectionStories(db: Db, seriesId: number, workIds: readonly number[]): CollectionStories {
  if (!workIds.length) return {};
  const rows = db.select().from(collectionStory)
    .where(and(eq(collectionStory.seriesId, seriesId), inArray(collectionStory.collectionWorkId, [...workIds])))
    .orderBy(collectionStory.id).all();
  const out: Record<number, CollectionStory[]> = {};
  for (const r of rows) (out[r.collectionWorkId] ??= []).push({ id: r.id, title: r.title, position: r.position });
  return out;
}

export function saveCollectionStories(
  db: Db, seriesId: number, workId: number,
  change: { remove: number[]; add: { title: string; position: number | null }[] },
): void {
  const mine = and(eq(collectionStory.seriesId, seriesId), eq(collectionStory.collectionWorkId, workId));
  db.transaction(() => {
    const existing = db.select().from(collectionStory).where(mine).all();
    const ids = new Set(existing.map((r) => r.id));
    if (change.remove.some((id) => !ids.has(id))) throw new CompareError("That story is not typed in for this book.", false);
    if (change.remove.length) db.delete(collectionStory).where(and(mine, inArray(collectionStory.id, change.remove))).run();
    const taken = new Set(existing.filter((r) => !change.remove.includes(r.id)).map((r) => r.title.toLowerCase()));
    for (const story of change.add) {
      const title = story.title.trim();
      if (!title || taken.has(title.toLowerCase())) continue;
      taken.add(title.toLowerCase());
      db.insert(collectionStory).values({
        collectionWorkId: workId, seriesId, title, position: story.position, createdAt: new Date().toISOString(),
      }).run();
    }
  });
}

export function removeCollectionStory(db: Db, seriesId: number, storyId: number): void {
  const removed = db.delete(collectionStory)
    .where(and(eq(collectionStory.id, storyId), eq(collectionStory.seriesId, seriesId))).run();
  if (removed.changes === 0) throw new CompareError("That story is not typed in for this series.", false);
}
