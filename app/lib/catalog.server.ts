import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { Priority } from "./priority";
import { notFound } from "./action-error";
import type { Db } from "../db/client.server";
import {
  collectionContent, consumptionEvent, creator, edition, externalId, importItem, libraryEntry,
  series, seriesWork, work, workCoverImage, workCreator,
} from "../db/schema";
import { isRefused, mergeDetails } from "./book-details.server";
import { mergeCovers } from "./covers.server";
import type { WorkCandidate } from "../providers/types";
import type { SeriesKind } from "./series-kinds";
import type { LibraryStatus } from "./import.server";
import { sortNewBook } from "./graphic-novels.server";
import { isWatching, READING_SQL, type MediaType } from "./media";
import { combineEntries } from "./merge-entries";
import { addWorkToSeries, createSeries } from "./series.server";
import { nameFits, sameTitle } from "./scan-title";
import { cleanIsbn, looseDuplicateKey, matchKey, otherIsbnForm } from "./normalize";

type FindByMatchKey = (key: string, skip?: (workId: number) => boolean) => number | null;

const titledWorks = (db: Db) => db.$client.prepare(
  `SELECT w.id, w.title, c.name FROM work w
   LEFT JOIN work_creator wc ON wc.work_id = w.id
   LEFT JOIN creator c ON c.id = wc.creator_id`,
).all() as { id: number; title: string; name: string | null }[];

export function findWorkByMatchKey(db: Db, key: string, skip: (workId: number) => boolean = () => false): number | null {
  for (const r of titledWorks(db)) {
    if (matchKey(r.title, r.name ?? undefined) === key && !skip(r.id)) return r.id;
  }
  return null;
}

/** `findWorkByMatchKey` for many keys: reads the titles once, on the first. Only for as long as no book is added or changed. */
export function matchKeyFinder(db: Db): FindByMatchKey {
  let byKey: Map<string, number[]> | null = null;
  return (key, skip = () => false) => {
    if (!byKey) {
      byKey = new Map();
      for (const r of titledWorks(db)) {
        const k = matchKey(r.title, r.name ?? undefined);
        const ids = byKey.get(k);
        if (ids) ids.push(r.id);
        else byKey.set(k, [r.id]);
      }
    }
    return byKey.get(key)?.find((id) => !skip(id)) ?? null;
  };
}

/** Sources whose ids name a work, not an edition: two different ids from one of them are two different books. */
const WORK_LEVEL_SOURCES = new Set(["openlibrary", "hardcover"]);

/** The work already carries a different id from the candidate's work-level source, so a title match is a different book. */
function hasOtherWorkId(db: Db, workId: number, provider: string, value: string): boolean {
  if (!WORK_LEVEL_SOURCES.has(provider)) return false;
  return db.select().from(externalId).where(and(
    eq(externalId.entityType, "work"), eq(externalId.entityId, workId), eq(externalId.provider, provider),
  )).all().some((r) => r.value !== value);
}

export function findByExternalId(db: Db, provider: string, value: string): number | null {
  const [row] = db.select().from(externalId).where(and(
    eq(externalId.provider, provider), eq(externalId.value, value), eq(externalId.entityType, "work"),
  )).all();
  return row?.entityId ?? null;
}

/** The provider of a candidate that is a book already in the library; its id is the work's own. */
export const LIBRARY = "library";

/**
 * The library book a scanned spine names, as a candidate, or null. No source is asked, so it also finds books none
 * of them has. Needs an author, and exactly one fit: a title alone, or two copies, would be a guess.
 */
export function findOwnedByScan(db: Db, book: { title: string; authors: string[] }): WorkCandidate | null {
  if (!book.authors.length) return null;
  const rows = db.$client.prepare(
    `SELECT w.id, w.title, c.name FROM work w
     JOIN library_entry le ON le.work_id = w.id
     JOIN work_creator wc ON wc.work_id = w.id
     JOIN creator c ON c.id = wc.creator_id
     WHERE w.media_type IN ${READING_SQL}`,
  ).all() as { id: number; title: string; name: string }[];
  const fits = rows.filter((r) => sameTitle(r.title, book.title) && book.authors.some((a) => nameFits(a, r.name)));
  if (new Set(fits.map((r) => r.id)).size !== 1) return null;
  const { id, title } = fits[0];
  return {
    provider: LIBRARY, externalId: String(id), title, isbns: [],
    authors: rows.filter((r) => r.id === id).map((r) => r.name),
  };
}

/** The book already here under exactly this title and first author. Films and shows don't count. */
export function findBookByTitle(db: Db, title: string, author?: string): number | null {
  const reading = new Set((db.$client.prepare(`SELECT id FROM work WHERE media_type IN ${READING_SQL}`).all() as { id: number }[]).map((r) => r.id));
  return findWorkByMatchKey(db, matchKey(title, author), (id) => !reading.has(id));
}

function findByIsbns(db: Db, isbns: string[]): number | null {
  if (!isbns.length) return null;
  const [row] = db.select().from(edition)
    .where(or(inArray(edition.isbn13, isbns), inArray(edition.isbn10, isbns))).all();
  return row?.workId ?? null;
}

/**
 * The identity chain `ingestCandidate` uses, without the insert: external id, then
 * isbn, then title+author. Exported so a caller can ask "do we already have this?"
 * — the scan review list has to answer that for every candidate before anything is
 * added, and must not create works as a side effect of asking. `byKey` is for a caller with many candidates.
 */
export function findExistingWork(
  db: Db, c: WorkCandidate, byKey: FindByMatchKey = (key, skip) => findWorkByMatchKey(db, key, skip),
): number | null {
  const isbns = c.isbns.map((i) => cleanIsbn(i)).filter((i): i is string => !!i);
  if (c.provider === LIBRARY) {
    const [own] = db.select({ id: work.id }).from(work).where(eq(work.id, Number(c.externalId))).all();
    if (own) return own.id;
  }
  return (
    findByExternalId(db, c.provider, c.externalId) ??
    findByIsbns(db, isbns) ??
    byKey(matchKey(c.title, c.authors[0]), (id) => hasOtherWorkId(db, id, c.provider, c.externalId))
  );
}

export function ingestCandidate(db: Db, c: WorkCandidate): { workId: number; created: boolean } {
  const isbns = c.isbns.map((i) => cleanIsbn(i)).filter((i): i is string => !!i);
  const existing = findExistingWork(db, c);
  if (existing) {
    if (c.provider === LIBRARY) return { workId: existing, created: false };
    if (c.provider !== "hardcover" || !isRefused(db, existing, c.externalId)) {
      db.insert(externalId)
        .values({ entityType: "work", entityId: existing, provider: c.provider, value: c.externalId })
        .onConflictDoNothing().run();
    }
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
  const isbn10 = isbn13
    ? isbns.find((i) => i.length === 10 && i === otherIsbnForm(isbn13)) ?? null
    : isbns.find((i) => i.length === 10) ?? null;
  if (isbn13 || isbn10) {
    db.insert(edition).values({ workId: w.id, isbn13, isbn10, coverUrl: c.coverUrl }).run();
  }

  db.insert(externalId)
    .values({ entityType: "work", entityId: w.id, provider: c.provider, value: c.externalId })
    .onConflictDoNothing().run();

  if (c.seriesName) {
    const { seriesId } = createSeries(db, { name: c.seriesName, mediaType: c.mediaType ?? "book" });
    addWorkToSeries(db, seriesId, w.id, c.seriesPosition);
    sortNewBook(db, w.id);
  }

  return { workId: w.id, created: true };
}

export type HandBook = {
  title: string; authors: string[]; year: number | null; isbn: string | null;
  status: LibraryStatus; seriesId: number | null; position: number | null;
  /** The type the user chose. Left out, it is a book unless its series says otherwise. */
  mediaType?: MediaType;
};

/**
 * A book no source has, typed in by the user: no outside link, so nothing ever looks it up on its own.
 * An ISBN already in the library means the book is already here, so that book is returned unchanged; a
 * matching title is not enough (two volumes can share a title).
 */
export function addBookByHand(db: Db, input: HandBook): { workId: number; created: boolean } {
  const b = { ...input, isbn: input.isbn ? cleanIsbn(input.isbn) : null };
  return db.transaction(() => {
    if (b.isbn) {
      // Either length may be stored, so look for both forms of the typed ISBN.
      for (const isbn of [b.isbn, otherIsbnForm(b.isbn)]) {
        if (!isbn) continue;
        const col = isbn.length === 13 ? edition.isbn13 : edition.isbn10;
        const [found] = db.select({ workId: edition.workId }).from(edition).where(eq(col, isbn)).all();
        if (found) return { workId: found.workId, created: false };
      }
    }
    const [w] = db.insert(work).values({
      title: b.title, firstPublicationYear: b.year, ...(b.mediaType ? { mediaType: b.mediaType, typeOwn: true } : {}),
    }).returning().all();
    for (const name of b.authors) {
      db.insert(creator).values({ name }).onConflictDoNothing().run();
      const [cr] = db.select().from(creator).where(eq(creator.name, name)).all();
      db.insert(workCreator).values({ workId: w.id, creatorId: cr.id }).onConflictDoNothing().run();
    }
    if (b.isbn) {
      db.insert(edition).values({ workId: w.id, isbn13: b.isbn.length === 13 ? b.isbn : null, isbn10: b.isbn.length === 10 ? b.isbn : null }).run();
    }
    if (b.seriesId != null) {
      addWorkToSeries(db, b.seriesId, w.id, b.position);
      sortNewBook(db, w.id);
    }
    upsertLibraryEntry(db, w.id, { status: b.status });
    recordManualRead(db, w.id, b.status);
    return { workId: w.id, created: true };
  });
}

export function upsertLibraryEntry(
  db: Db,
  workId: number,
  patch: {
    status?: "want_to_read" | "in_progress" | "read" | "abandoned" | "excluded";
    rating?: number | null;
    notes?: string | null;
    statusOverridden?: boolean;
    priority?: Priority | null;
    prioritySetAt?: string;
    lastEpisode?: number | null;
  },
): { entryId: number; existed: boolean } {
  const [existing] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
  const now = new Date().toISOString();
  if (patch.priority !== undefined) patch = { ...patch, prioritySetAt: now };
  if (existing) {
    db.update(libraryEntry).set({ ...patch, updatedAt: now })
      .where(eq(libraryEntry.id, existing.id)).run();
    return { entryId: existing.id, existed: true };
  }
  const [row] = db.insert(libraryEntry).values({ workId, ...patch }).returning().all();
  return { entryId: row.id, existed: false };
}

export function addConsumptionEvent(
  db: Db,
  workId: number,
  e: { source: "sjpl" | "manual" | "barcode" | "vision" | "netflix" | "prime"; occurredAt?: string; rawData?: string; editionId?: number; sourceOrdinal?: number },
): void {
  db.insert(consumptionEvent).values({ workId, ...e }).run();
}

/** A book added as already read: recorded, but with no date, since nobody said when. See read-dates.server.ts. */
export function recordManualRead(db: Db, workId: number, status: LibraryStatus): void {
  if (status === "read") addConsumptionEvent(db, workId, { source: "manual" });
}

export function findDuplicateWorkGroups(db: Db): { key: string; works: { id: number; title: string }[] }[] {
  const rows = db.$client.prepare(
    `SELECT w.id, w.title, w.media_type mediaType, w.first_publication_year year, MIN(c.name) name
     FROM work w
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id
     GROUP BY w.id`,
  ).all() as { id: number; title: string; mediaType: string; year: number | null; name: string | null }[];
  const groups = new Map<string, { id: number; title: string }[]>();
  for (const r of rows) {
    // The loose key drops what follows a colon, which is all that tells one season from the next.
    const key = isWatching(r.mediaType) ? `${r.mediaType}|${matchKey(r.title)}|${r.year ?? ""}` : looseDuplicateKey(r.title, r.name ?? undefined);
    groups.set(key, [...(groups.get(key) ?? []), { id: r.id, title: r.title }]);
  }
  const dismissed = new Set(
    (db.$client.prepare("SELECT work_a a, work_b b FROM duplicate_dismissal").all() as { a: number; b: number }[])
      .map((d) => `${d.a}:${d.b}`),
  );
  const isDismissed = (x: number, y: number) => dismissed.has(`${Math.min(x, y)}:${Math.max(x, y)}`);
  return [...groups.entries()]
    .map(([key, works]) => ({
      key,
      works: works.filter((w) => works.some((o) => o.id !== w.id && !isDismissed(w.id, o.id))),
    }))
    .filter((g) => g.works.length > 1);
}

/** Records "these are not duplicates" for one book against each other; pairs are stored (min, max). */
export function dismissDuplicate(db: Db, workId: number, otherIds: number[]): void {
  db.transaction(() => {
    for (const other of otherIds) {
      if (other === workId) continue;
      db.run(sql`INSERT OR IGNORE INTO duplicate_dismissal (work_a, work_b)
        VALUES (${Math.min(workId, other)}, ${Math.max(workId, other)})`);
    }
  });
}

/** The books the user has said are not duplicates of this one. */
export function notDuplicatesOf(db: Db, workId: number): Set<number> {
  const rows = db.$client.prepare(
    "SELECT work_b other FROM duplicate_dismissal WHERE work_a = ? UNION SELECT work_a FROM duplicate_dismissal WHERE work_b = ?",
  ).all(workId, workId) as { other: number }[];
  return new Set(rows.map((r) => r.other));
}

export function mergeWorks(db: Db, targetId: number, sourceId: number): void {
  if (targetId === sourceId) return;
  db.transaction(() => {
    const [target] = db.select().from(work).where(eq(work.id, targetId)).all();
    const [source] = db.select().from(work).where(eq(work.id, sourceId)).all();
    if (!target || !source) throw notFound("work");

    db.update(edition).set({ workId: targetId }).where(eq(edition.workId, sourceId)).run();
    db.update(consumptionEvent).set({ workId: targetId }).where(eq(consumptionEvent.workId, sourceId)).run();
    db.update(importItem).set({ workId: targetId }).where(eq(importItem.workId, sourceId)).run();
    db.update(externalId).set({ entityId: targetId })
      .where(and(eq(externalId.entityType, "work"), eq(externalId.entityId, sourceId))).run();

    for (const wc of db.select().from(workCreator).where(eq(workCreator.workId, sourceId)).all()) {
      db.insert(workCreator).values({ workId: targetId, creatorId: wc.creatorId, role: wc.role })
        .onConflictDoNothing().run();
    }
    db.delete(workCreator).where(eq(workCreator.workId, sourceId)).run();

    for (const link of db.select().from(seriesWork).where(eq(seriesWork.workId, sourceId)).all()) {
      const [existing] = db.select().from(seriesWork)
        .where(and(eq(seriesWork.seriesId, link.seriesId), eq(seriesWork.workId, targetId))).all();
      if (!existing) {
        db.insert(seriesWork).values({ seriesId: link.seriesId, workId: targetId, position: link.position, kind: link.kind }).run();
      } else {
        const patch: { position?: number; kind?: SeriesKind } = {};
        if (existing.position === null && link.position !== null) patch.position = link.position;
        if (existing.kind === null && link.kind !== null) patch.kind = link.kind;
        if (Object.keys(patch).length) {
          db.update(seriesWork).set(patch)
            .where(and(eq(seriesWork.seriesId, link.seriesId), eq(seriesWork.workId, targetId))).run();
        }
      }
    }
    db.delete(seriesWork).where(eq(seriesWork.workId, sourceId)).run();

    db.run(sql`INSERT OR IGNORE INTO duplicate_dismissal (work_a, work_b, created_at)
      SELECT min(${targetId}, other), max(${targetId}, other), created_at FROM (
        SELECT work_b AS other, created_at FROM duplicate_dismissal WHERE work_a = ${sourceId}
        UNION ALL
        SELECT work_a AS other, created_at FROM duplicate_dismissal WHERE work_b = ${sourceId}
      ) WHERE other <> ${targetId}`);
    db.run(sql`DELETE FROM duplicate_dismissal WHERE work_a = ${sourceId} OR work_b = ${sourceId}`);

    db.run(sql`INSERT OR IGNORE INTO pairing_rejection (work_id, hardcover_book_id, created_at)
      SELECT ${targetId}, hardcover_book_id, created_at FROM pairing_rejection WHERE work_id = ${sourceId}`);
    db.run(sql`DELETE FROM pairing_rejection WHERE work_id = ${sourceId}`);
    db.run(sql`INSERT OR IGNORE INTO kept_position (series_id, work_id, hardcover_book_id, hardcover_position, created_at)
      SELECT series_id, ${targetId}, hardcover_book_id, hardcover_position, created_at FROM kept_position WHERE work_id = ${sourceId}`);
    db.run(sql`DELETE FROM kept_position WHERE work_id = ${sourceId}`);
    db.run(sql`INSERT OR IGNORE INTO unlisted_ok (series_id, work_id, created_at)
      SELECT series_id, ${targetId}, created_at FROM unlisted_ok WHERE work_id = ${sourceId}`);
    db.run(sql`DELETE FROM unlisted_ok WHERE work_id = ${sourceId}`);

    const [targetEntry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, targetId)).all();
    const [sourceEntry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, sourceId)).all();
    if (sourceEntry && !targetEntry) {
      db.update(libraryEntry).set({ workId: targetId }).where(eq(libraryEntry.id, sourceEntry.id)).run();
    } else if (sourceEntry && targetEntry) {
      const combined = combineEntries(targetEntry, sourceEntry)!;
      db.delete(libraryEntry).where(eq(libraryEntry.id, sourceEntry.id)).run();
      upsertLibraryEntry(db, targetId, {
        status: combined.status, rating: combined.rating, notes: combined.notes, statusOverridden: combined.statusOverridden,
        lastEpisode: targetEntry.lastEpisode ?? sourceEntry.lastEpisode,
      });
    }

    db.run(sql`INSERT OR IGNORE INTO collection_content (collection_work_id, hardcover_book_id, created_at)
      SELECT ${targetId}, hardcover_book_id, created_at FROM collection_content WHERE collection_work_id = ${sourceId}`);
    db.delete(collectionContent).where(eq(collectionContent.collectionWorkId, sourceId)).run();
    // The target's own collection answer wins; an unset one takes the source's.
    db.run(sql`UPDATE work SET is_collection = (SELECT is_collection FROM work WHERE id = ${sourceId})
      WHERE id = ${targetId} AND is_collection IS NULL`);
    // A release date is kept only while the target is still waiting for one.
    db.run(sql`UPDATE work SET release_date = (SELECT release_date FROM work WHERE id = ${sourceId})
      WHERE id = ${targetId} AND unpublished = 1 AND release_date IS NULL`);
    db.run(sql`UPDATE collection_story SET collection_work_id = ${targetId} WHERE collection_work_id = ${sourceId}`);
    db.run(sql`UPDATE collection_item SET collection_work_id = ${targetId} WHERE collection_work_id = ${sourceId}`);
    db.run(sql`UPDATE collection_item SET work_id = ${targetId} WHERE work_id = ${sourceId}`);
    db.run(sql`DELETE FROM collection_item WHERE work_id = collection_work_id`);
    if (source.typeOwn && !target.typeOwn) db.update(work).set({ mediaType: source.mediaType, typeOwn: true }).where(eq(work.id, targetId)).run();
    if (source.comicLabel) db.update(work).set({ comicLabel: true }).where(eq(work.id, targetId)).run();
    mergeCovers(db, targetId, sourceId);
    mergeDetails(db, targetId, sourceId);

    db.delete(work).where(eq(work.id, sourceId)).run();
  });
}

/**
 * Deletes a work and everything attached to it, in FK-safe order (foreign_keys is ON). Import
 * items keep their row with the pointer cleared; releases, creators and series are untouched.
 * The search_index row goes through the work_fts_ad trigger. A user's own removal goes through recordUndo.
 */
export function deleteWork(db: Db, workId: number): void {
  db.transaction(() => {
    const [w] = db.select().from(work).where(eq(work.id, workId)).all();
    if (!w) throw notFound("work");
    const editionIds = db.select({ id: edition.id }).from(edition).where(eq(edition.workId, workId)).all().map((e) => e.id);

    db.delete(consumptionEvent).where(eq(consumptionEvent.workId, workId)).run();
    if (editionIds.length) {
      db.delete(externalId)
        .where(and(eq(externalId.entityType, "edition"), inArray(externalId.entityId, editionIds))).run();
    }
    db.delete(edition).where(eq(edition.workId, workId)).run();
    db.delete(workCreator).where(eq(workCreator.workId, workId)).run();
    db.delete(seriesWork).where(eq(seriesWork.workId, workId)).run();
    db.run(sql`DELETE FROM duplicate_dismissal WHERE work_a = ${workId} OR work_b = ${workId}`);
    db.run(sql`DELETE FROM pairing_rejection WHERE work_id = ${workId}`);
    db.run(sql`DELETE FROM kept_position WHERE work_id = ${workId}`);
    db.run(sql`DELETE FROM unlisted_ok WHERE work_id = ${workId}`);
    db.delete(externalId).where(and(eq(externalId.entityType, "work"), eq(externalId.entityId, workId))).run();
    db.delete(libraryEntry).where(eq(libraryEntry.workId, workId)).run();
    db.update(importItem).set({ workId: null }).where(eq(importItem.workId, workId)).run();
    db.delete(workCoverImage).where(eq(workCoverImage.workId, workId)).run();
    db.delete(work).where(eq(work.id, workId)).run();
  });
}
