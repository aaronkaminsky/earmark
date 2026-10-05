import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { follow, followSuppression } from "../db/schema";

export const FOLLOW_STATUSES = ["active", "archived"] as const;
export type FollowStatus = (typeof FOLLOW_STATUSES)[number];

export function getSeriesFollow(db: Db, seriesId: number) {
  const [row] = db.select().from(follow)
    .where(and(eq(follow.targetType, "series"), eq(follow.targetId, seriesId))).all();
  return row ?? null;
}

export function setSeriesFollowStatus(db: Db, seriesId: number, status: FollowStatus): void {
  const existing = getSeriesFollow(db, seriesId);
  if (existing) {
    db.update(follow).set({ status, updatedAt: new Date().toISOString() })
      .where(eq(follow.id, existing.id)).run();
  } else {
    db.insert(follow).values({ targetType: "series", targetId: seriesId, status }).run();
  }
}

export function getCreatorFollow(db: Db, creatorId: number) {
  const [row] = db.select().from(follow)
    .where(and(eq(follow.targetType, "creator"), eq(follow.targetId, creatorId))).all();
  return row ?? null;
}

export function setCreatorFollowStatus(db: Db, creatorId: number, status: FollowStatus): void {
  const existing = getCreatorFollow(db, creatorId);
  if (existing) {
    db.update(follow).set({ status, updatedAt: new Date().toISOString() })
      .where(eq(follow.id, existing.id)).run();
  } else {
    db.insert(follow).values({ targetType: "creator", targetId: creatorId, status }).run();
  }
}

export function listSeriesFollows(db: Db) {
  return db.$client.prepare(
    `SELECT f.id, f.last_checked_at lastCheckedAt, s.id seriesId, s.name seriesName
     FROM follow f JOIN series s ON s.id = f.target_id
     WHERE f.target_type = 'series' AND f.status = 'active'
     ORDER BY s.name`,
  ).all() as { id: number; lastCheckedAt: string | null; seriesId: number; seriesName: string }[];
}

export function listCreatorFollows(db: Db) {
  return db.$client.prepare(
    `SELECT f.id, f.last_checked_at lastCheckedAt, c.id creatorId, c.name creatorName
     FROM follow f JOIN creator c ON c.id = f.target_id
     WHERE f.target_type = 'creator' AND f.status = 'active'
     ORDER BY c.name`,
  ).all() as { id: number; lastCheckedAt: string | null; creatorId: number; creatorName: string }[];
}

export function suggestedFollows(db: Db, limit = 5) {
  return db.$client.prepare(
    `SELECT s.id seriesId, s.name, count(*) readCount
     FROM series s
     JOIN series_work sw ON sw.series_id = s.id
     JOIN library_entry le ON le.work_id = sw.work_id AND le.status = 'read'
     WHERE NOT EXISTS (SELECT 1 FROM follow f WHERE f.target_type = 'series' AND f.target_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM follow_suppression fs
                       WHERE fs.target_type = 'series' AND fs.target_id = s.id)
     GROUP BY s.id, s.name
     HAVING count(*) >= 2
     ORDER BY count(*) DESC, s.name
     LIMIT ?`,
  ).all(limit) as { seriesId: number; name: string; readCount: number }[];
}

export function suppressSeriesSuggestion(db: Db, seriesId: number): void {
  db.insert(followSuppression)
    .values({ targetType: "series", targetId: seriesId })
    .onConflictDoNothing().run();
}
