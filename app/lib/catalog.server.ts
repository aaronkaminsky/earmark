import { and, eq, inArray, or } from "drizzle-orm";
import type { Db } from "../db/client.server";
import {
  consumptionEvent, creator, edition, externalId, libraryEntry,
  series, seriesWork, work, workCreator,
} from "../db/schema";
import type { WorkCandidate } from "../providers/types";
import { cleanIsbn, matchKey, normalizeSeriesName } from "./normalize";

export function findWorkByMatchKey(db: Db, key: string): number | null {
  const rows = db.$client.prepare(
    `SELECT w.id, w.title, c.name FROM work w
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id`,
  ).all() as { id: number; title: string; name: string | null }[];
  for (const r of rows) {
    if (matchKey(r.title, r.name ?? undefined) === key) return r.id;
  }
  return null;
}

function findByExternalId(db: Db, provider: string, value: string): number | null {
  const [row] = db.select().from(externalId).where(and(
    eq(externalId.provider, provider), eq(externalId.value, value), eq(externalId.entityType, "work"),
  )).all();
  return row?.entityId ?? null;
}

function findByIsbns(db: Db, isbns: string[]): number | null {
  if (!isbns.length) return null;
  const [row] = db.select().from(edition)
    .where(or(inArray(edition.isbn13, isbns), inArray(edition.isbn10, isbns))).all();
  return row?.workId ?? null;
}

export function ingestCandidate(db: Db, c: WorkCandidate): { workId: number; created: boolean } {
  const isbns = c.isbns.map((i) => cleanIsbn(i)).filter((i): i is string => !!i);
  const existing =
    findByExternalId(db, c.provider, c.externalId) ??
    findByIsbns(db, isbns) ??
    findWorkByMatchKey(db, matchKey(c.title, c.authors[0]));
  if (existing) {
    db.insert(externalId)
      .values({ entityType: "work", entityId: existing, provider: c.provider, value: c.externalId })
      .onConflictDoNothing().run();
    return { workId: existing, created: false };
  }

  const [w] = db.insert(work).values({
    title: c.title,
    firstPublicationYear: c.firstPublicationYear,
    ...(c.mediaType ? { mediaType: c.mediaType } : {}),
  }).returning().all();

  for (const name of c.authors) {
    db.insert(creator).values({ name }).onConflictDoNothing().run();
    const [cr] = db.select().from(creator).where(eq(creator.name, name)).all();
    db.insert(workCreator).values({ workId: w.id, creatorId: cr.id }).onConflictDoNothing().run();
  }

  const isbn13 = isbns.find((i) => i.length === 13) ?? null;
  const isbn10 = isbns.find((i) => i.length === 10) ?? null;
  if (isbn13 || isbn10) {
    db.insert(edition).values({ workId: w.id, isbn13, isbn10, coverUrl: c.coverUrl }).run();
  }

  db.insert(externalId)
    .values({ entityType: "work", entityId: w.id, provider: c.provider, value: c.externalId })
    .onConflictDoNothing().run();

  if (c.seriesName) {
    const mediaType = c.mediaType ?? "book";
    const wanted = normalizeSeriesName(c.seriesName);
    const match = db.select().from(series).all()
      .find((s) => s.mediaType === mediaType && normalizeSeriesName(s.name) === wanted);
    let seriesId: number;
    if (match) {
      seriesId = match.id;
    } else {
      const [s] = db.insert(series).values({ name: c.seriesName, mediaType }).returning().all();
      seriesId = s.id;
    }
    db.insert(seriesWork).values({ seriesId, workId: w.id, position: c.seriesPosition })
      .onConflictDoNothing().run();
  }

  return { workId: w.id, created: true };
}

export function upsertLibraryEntry(
  db: Db,
  workId: number,
  patch: {
    status?: "want_to_read" | "in_progress" | "read" | "abandoned";
    rating?: number | null;
    notes?: string | null;
    statusOverridden?: boolean;
  },
): { entryId: number; existed: boolean } {
  const [existing] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
  if (existing) {
    db.update(libraryEntry).set({ ...patch, updatedAt: new Date().toISOString() })
      .where(eq(libraryEntry.id, existing.id)).run();
    return { entryId: existing.id, existed: true };
  }
  const [row] = db.insert(libraryEntry).values({ workId, ...patch }).returning().all();
  return { entryId: row.id, existed: false };
}

export function addConsumptionEvent(
  db: Db,
  workId: number,
  e: { source: "sjpl" | "manual" | "barcode" | "vision"; occurredAt?: string; rawData?: string; editionId?: number; sourceOrdinal?: number },
): void {
  db.insert(consumptionEvent).values({ workId, ...e }).run();
}
