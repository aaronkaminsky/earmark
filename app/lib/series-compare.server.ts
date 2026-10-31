import { and, eq, ne } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { externalId, release, series, seriesWork, work } from "../db/schema";
import type { SeriesMember, SeriesSource, WorkCandidate } from "../providers/types";
import { ingestCandidate, recordManualRead, upsertLibraryEntry } from "./catalog.server";
import { getSeriesFollow } from "./follows.server";
import type { LibraryStatus } from "./import.server";
import { matchKey } from "./normalize";
import { compareSeries, type Comparison, type LibraryWork, type ReleaseRef } from "./series-compare";

function matchedSeries(db: Db, seriesId: number) {
  const s = db.select().from(series).where(eq(series.id, seriesId)).get();
  if (!s || (s.hardcoverStatus !== "matched" && s.hardcoverStatus !== "manual") || s.hardcoverSeriesId == null) return null;
  return s;
}

/**
 * The series compared with its Hardcover list, or null when the series is not matched or (with
 * cacheOnly) the list is not cached. With cacheOnly, an uncached ISBN simply has no isbnBookId.
 */
export async function loadComparison(
  db: Db, source: SeriesSource, seriesId: number, opts: { cacheOnly: boolean },
): Promise<Comparison | null> {
  const s = matchedSeries(db, seriesId);
  if (!s) return null;
  const members = await source.listMembers(String(s.hardcoverSeriesId), { cacheOnly: opts.cacheOnly });
  if (!members) return null;
  const rows = db.$client.prepare(
    `SELECT w.id workId, w.title, sw.position, le.status,
            (SELECT c.name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id
             WHERE wc.work_id = w.id ORDER BY wc.rowid LIMIT 1) author,
            (SELECT x.value FROM external_id x
             WHERE x.entity_type = 'work' AND x.entity_id = w.id AND x.provider = 'hardcover' ORDER BY x.id LIMIT 1) linkedBookId,
            (SELECT COALESCE(e.isbn_13, e.isbn_10) FROM edition e
             WHERE e.work_id = w.id AND COALESCE(e.isbn_13, e.isbn_10) IS NOT NULL ORDER BY e.id LIMIT 1) isbn
     FROM series_work sw
     JOIN work w ON w.id = sw.work_id
     LEFT JOIN library_entry le ON le.work_id = w.id
     WHERE sw.series_id = ?`,
  ).all(seriesId) as (Omit<LibraryWork, "isbnBookId"> & { isbn: string | null })[];
  const isbns = [...new Set(rows.map((r) => r.isbn).filter((i): i is string => !!i))];
  const books = isbns.length ? await source.booksByIsbn(isbns, { cacheOnly: opts.cacheOnly }) : new Map();
  const works: LibraryWork[] = rows.map(({ isbn, ...r }) => ({ ...r, isbnBookId: isbn ? books.get(isbn)?.bookId ?? null : null }));
  const f = getSeriesFollow(db, seriesId);
  const releases: ReleaseRef[] = f
    ? db.select({ id: release.id, matchKey: release.matchKey, state: release.state }).from(release)
      .where(eq(release.followId, f.id)).all()
    : [];
  return compareSeries(members, works, releases);
}

/** userFacing: shown back on the page. Otherwise the input was invalid or forged: a 400. */
export class CompareError extends Error {
  constructor(message: string, readonly userFacing: boolean) {
    super(message);
    this.name = "CompareError";
  }
}

async function memberOf(db: Db, source: SeriesSource, seriesId: number, bookId: string) {
  const s = matchedSeries(db, seriesId);
  if (!s) throw new CompareError("This series is not matched on Hardcover.", true);
  const members = await source.listMembers(String(s.hardcoverSeriesId));
  const member = members?.find((m) => m.externalId === bookId);
  if (!member) throw new CompareError("That book is not in this series' Hardcover list.", false);
  return { s, member };
}

const memberKey = (m: SeriesMember) => matchKey(m.title, m.authors[0]);

function markRelease(db: Db, seriesId: number, member: SeriesMember, state: "added" | "dismissed") {
  const f = getSeriesFollow(db, seriesId);
  if (!f) return;
  db.update(release).set({ state, updatedAt: new Date().toISOString() })
    .where(and(eq(release.followId, f.id), eq(release.matchKey, memberKey(member)))).run();
}

function inSeries(db: Db, seriesId: number, workId: number): boolean {
  return !!db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, seriesId), eq(seriesWork.workId, workId))).get();
}

export async function addSeriesMember(
  db: Db, source: SeriesSource, seriesId: number, bookId: string, status: LibraryStatus,
): Promise<number> {
  const { s, member } = await memberOf(db, source, seriesId, bookId);
  const candidate: WorkCandidate = {
    provider: "hardcover", externalId: member.externalId, title: member.title, authors: member.authors,
    isbns: [], firstPublicationYear: member.releaseYear ?? undefined,
  };
  return db.transaction(() => {
    // ingestCandidate finds an existing work by link, ISBN or title before creating one, and writes
    // the identity link either way.
    const { workId } = ingestCandidate(db, candidate);
    db.insert(seriesWork).values({ seriesId: s.id, workId, position: member.position }).onConflictDoNothing().run();
    upsertLibraryEntry(db, workId, { status });
    recordManualRead(db, workId, status);
    markRelease(db, s.id, member, "added");
    return workId;
  });
}

export async function dismissSeriesMember(db: Db, source: SeriesSource, seriesId: number, bookId: string): Promise<void> {
  const { s, member } = await memberOf(db, source, seriesId, bookId);
  const f = getSeriesFollow(db, s.id);
  if (!f) throw new CompareError("Only a followed series can remember a dismissal.", false);
  const candidate: WorkCandidate = {
    provider: "hardcover", externalId: member.externalId, title: member.title, authors: member.authors, isbns: [],
    firstPublicationYear: member.releaseYear ?? undefined, seriesName: s.name, seriesPosition: member.position ?? undefined,
  };
  db.insert(release).values({
    followId: f.id, title: member.title, provider: "hardcover", providerRef: member.externalId, matchKey: memberKey(member),
    origin: "backlist", publicationDate: member.releaseDate ?? (member.releaseYear ? String(member.releaseYear) : null),
    rawData: JSON.stringify(candidate), state: "dismissed",
  }).onConflictDoUpdate({ target: [release.followId, release.matchKey], set: { state: "dismissed", updatedAt: new Date().toISOString() } })
    .run();
}

/** "This work is that book": records the identity link, replacing any other Hardcover link the work had. */
export async function linkWorkToMember(
  db: Db, source: SeriesSource, seriesId: number, workId: number, bookId: string,
): Promise<void> {
  const { s, member } = await memberOf(db, source, seriesId, bookId);
  if (!inSeries(db, s.id, workId)) throw new CompareError("That book is not in this series.", false);
  const holder = db.select().from(externalId).where(and(eq(externalId.provider, "hardcover"),
    eq(externalId.entityType, "work"), eq(externalId.value, member.externalId))).get();
  if (holder && holder.entityId !== workId) {
    const other = db.select({ title: work.title }).from(work).where(eq(work.id, holder.entityId)).get();
    throw new CompareError(`"${member.title}" is already linked to "${other?.title ?? "another book"}".`, true);
  }
  db.transaction(() => {
    db.delete(externalId).where(and(eq(externalId.provider, "hardcover"), eq(externalId.entityType, "work"),
      eq(externalId.entityId, workId), ne(externalId.value, member.externalId))).run();
    if (!holder) {
      db.insert(externalId).values({ entityType: "work", entityId: workId, provider: "hardcover", value: member.externalId }).run();
    }
    markRelease(db, s.id, member, "added");
  });
}

/** Only an identity-linked work takes Hardcover's position; guessed pairings are never rewritten. */
export async function applyMemberPosition(db: Db, source: SeriesSource, seriesId: number, workId: number): Promise<void> {
  const s = matchedSeries(db, seriesId);
  if (!s) throw new CompareError("This series is not matched on Hardcover.", true);
  if (!inSeries(db, s.id, workId)) throw new CompareError("That book is not in this series.", false);
  const link = db.select().from(externalId).where(and(eq(externalId.provider, "hardcover"),
    eq(externalId.entityType, "work"), eq(externalId.entityId, workId))).get();
  if (!link) throw new CompareError("Only a book linked to Hardcover can take Hardcover's position.", false);
  const members = await source.listMembers(String(s.hardcoverSeriesId));
  const member = members?.find((m) => m.externalId === link.value);
  if (!member || member.position == null) throw new CompareError("Hardcover has no position for that book here.", false);
  db.update(seriesWork).set({ position: member.position })
    .where(and(eq(seriesWork.seriesId, s.id), eq(seriesWork.workId, workId))).run();
}
