import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { externalId, keptPosition, pairingRejection, unlistedOk } from "../db/schema";

function clearKeptAndOk(db: Db, seriesId: number, workId: number): void {
  db.delete(keptPosition).where(and(eq(keptPosition.seriesId, seriesId), eq(keptPosition.workId, workId))).run();
  db.delete(unlistedOk).where(and(eq(unlistedOk.seriesId, seriesId), eq(unlistedOk.workId, workId))).run();
}

export function rejectPairing(db: Db, seriesId: number, workId: number, bookId: string): void {
  db.transaction(() => {
    db.delete(externalId).where(and(
      eq(externalId.entityType, "work"), eq(externalId.entityId, workId),
      eq(externalId.provider, "hardcover"), eq(externalId.value, bookId),
    )).run();
    db.insert(pairingRejection).values({ workId, hardcoverBookId: bookId }).onConflictDoNothing().run();
    clearKeptAndOk(db, seriesId, workId);
  });
}

export function keepPosition(db: Db, seriesId: number, workId: number, bookId: string, hardcoverPosition: number): void {
  db.insert(keptPosition).values({ seriesId, workId, hardcoverBookId: bookId, hardcoverPosition })
    .onConflictDoUpdate({
      target: [keptPosition.seriesId, keptPosition.workId],
      set: { hardcoverBookId: bookId, hardcoverPosition, createdAt: sql`(datetime('now'))` },
    }).run();
}

export function markUnlistedOk(db: Db, seriesId: number, workId: number): void {
  db.insert(unlistedOk).values({ seriesId, workId }).onConflictDoNothing().run();
}

export function clearAnswers(db: Db, seriesId: number, workId: number): void {
  db.transaction(() => clearKeptAndOk(db, seriesId, workId));
}

export function answersFor(db: Db, seriesId: number, workIds: number[]): {
  rejected: Map<number, Set<string>>;
  kept: Map<number, { bookId: string; position: number }>;
  ok: Set<number>;
} {
  const rejected = new Map<number, Set<string>>();
  const kept = new Map<number, { bookId: string; position: number }>();
  if (!workIds.length) return { rejected, kept, ok: new Set() };
  for (const r of db.select().from(pairingRejection).where(inArray(pairingRejection.workId, workIds)).all()) {
    const set = rejected.get(r.workId) ?? new Set<string>();
    set.add(r.hardcoverBookId);
    rejected.set(r.workId, set);
  }
  for (const k of db.select().from(keptPosition)
    .where(and(eq(keptPosition.seriesId, seriesId), inArray(keptPosition.workId, workIds))).all()) {
    kept.set(k.workId, { bookId: k.hardcoverBookId, position: k.hardcoverPosition });
  }
  const ok = new Set(db.select({ id: unlistedOk.workId }).from(unlistedOk)
    .where(and(eq(unlistedOk.seriesId, seriesId), inArray(unlistedOk.workId, workIds))).all().map((r) => r.id));
  return { rejected, kept, ok };
}
