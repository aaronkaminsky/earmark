import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { collectionContent, collectionItem, externalId, libraryEntry, pairingRejection, release, series, seriesMemberShown, seriesWork, work } from "../db/schema";
import type { IsbnBook, SeriesMember, SeriesSource, WorkCandidate } from "../providers/types";
import { deleteWork, ingestCandidate, recordManualRead, upsertLibraryEntry } from "./catalog.server";
import { collectionStories } from "./collection-stories.server";
import { collectionContents, itemBooks, workIdOfBook } from "./collection-contents.server";
import { finishAdded, finishWorks, type StatusWas } from "./collection-finish.server";
import { getSeriesFollow } from "./follows.server";
import type { LibraryStatus } from "./import.server";
import { matchKey } from "./normalize";
import { notOutYet } from "./release-date";
import { compareSeries, inListLink, type LibraryWork, type ReleaseRef } from "./series-compare";
import {
  visibleMembers, type GroupedMember, type GroupKind, type SeriesGroup, type SeriesGrouping,
} from "./series-groups";
import { findGroup, markReadUpTo, missingMembers } from "./series-bulk";
import { setStatus } from "./read-dates.server";
import { answersFor, clearAnswers, keepPosition, markUnlistedOk, rejectPairing } from "./series-answers.server";
import { sortNewBook } from "./graphic-novels.server";
import { addWorkToSeries } from "./series.server";
import { shownBookIds } from "./series-shown.server";
import { applyContents, holdingCollections } from "./series-contents";
import { allRows, applyKinds, groupComparison, type GroupedComparison } from "./series-standing";
import { recordUndo, removedBook } from "./undo.server";
import { noteFutureRelease } from "./unpublished.server";
import { workSnapshot } from "./work-maintenance.server";

export function matchedSeries(db: Db, seriesId: number) {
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
): Promise<GroupedComparison | null> {
  const s = matchedSeries(db, seriesId);
  if (!s) return null;
  const listOpts = { cacheOnly: opts.cacheOnly, mode: s.trackMode, shown: shownBookIds(db, s.id) };
  const hcId = String(s.hardcoverSeriesId);
  const grouping = source.listGrouping
    ? await source.listGrouping(hcId, listOpts)
    : ungrouped(await source.listMembers(hcId, listOpts));
  if (!grouping) return null;
  const members = visibleMembers(grouping);
  // Hidden and tag-only members still pair, so a book the user owns is never lost.
  const fallback = [...grouping.hidden.map((h) => h.member), ...grouping.tagged];
  const rows = db.$client.prepare(
    `SELECT w.id workId, w.title, sw.position, le.status,
            (SELECT c.name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id
             WHERE wc.work_id = w.id ORDER BY wc.rowid LIMIT 1) author,
            w.is_collection collection, sw.kind,
            w.unpublished, w.release_date releaseDate, w.first_publication_year year,
            (SELECT COALESCE(e.isbn_13, e.isbn_10) FROM edition e
             WHERE e.work_id = w.id AND COALESCE(e.isbn_13, e.isbn_10) IS NOT NULL ORDER BY e.id LIMIT 1) isbn
     FROM series_work sw
     JOIN work w ON w.id = sw.work_id
     LEFT JOIN library_entry le ON le.work_id = w.id
     WHERE sw.series_id = ?`,
  ).all(seriesId) as (Omit<LibraryWork, "isbnBookId" | "linkedBookId" | "inHardcoverList" | "collection" | "rejected" | "kept" | "unlistedOk" | "alsoIn" | "unpublished">
    & { isbn: string | null; collection: number; unpublished: number; releaseDate: string | null; year: number | null })[];
  const answers = answersFor(db, seriesId, rows.map((r) => r.workId));
  const alsoInByWork = new Map<number, NonNullable<LibraryWork["alsoIn"]>>();
  const alsoRows = db.$client.prepare(
    `SELECT sw.work_id workId, sw.series_id seriesId, s.name, sw.position FROM series_work sw
     JOIN series s ON s.id = sw.series_id
     WHERE sw.series_id <> ? AND sw.work_id IN (SELECT work_id FROM series_work WHERE series_id = ?)
     ORDER BY s.name, sw.series_id`,
  ).all(seriesId, seriesId) as { workId: number; seriesId: number; name: string; position: number | null }[];
  for (const a of alsoRows) {
    alsoInByWork.set(a.workId, [...(alsoInByWork.get(a.workId) ?? []), { seriesId: a.seriesId, name: a.name, position: a.position }]);
  }
  // A work can hold Hardcover links for other series' lists, or for a hidden edition, too: prefer a
  // visible member of this list, then a hidden or tag-only one.
  const memberIds = new Set(members.map((m) => m.externalId));
  const fallbackIds = new Set(fallback.map((m) => m.externalId));
  const linksByWork = new Map<number, string[]>();
  const linkRows = db.$client.prepare(
    `SELECT x.entity_id workId, x.value FROM external_id x
     WHERE x.entity_type = 'work' AND x.provider = 'hardcover'
       AND x.entity_id IN (SELECT work_id FROM series_work WHERE series_id = ?) ORDER BY x.id`,
  ).all(seriesId) as { workId: number; value: string }[];
  for (const l of linkRows) {
    if (answers.rejected.get(l.workId)?.has(l.value)) continue;
    linksByWork.set(l.workId, [...(linksByWork.get(l.workId) ?? []), l.value]);
  }
  const isbns = [...new Set(rows.map((r) => r.isbn).filter((i): i is string => !!i))];
  const books: Map<string, IsbnBook> = isbns.length ? await source.booksByIsbn(isbns, { cacheOnly: opts.cacheOnly }) : new Map();
  const hardcoverId = String(s.hardcoverSeriesId);
  const works: LibraryWork[] = rows.map((r) => {
    const { isbn, releaseDate, year, ...rest } = r;
    const book = isbn ? books.get(isbn) : undefined;
    return {
      ...rest, isbn, collection: r.collection == null ? null : !!r.collection,
      unpublished: r.unpublished || releaseDate || year ? notOutYet({ unpublished: !!r.unpublished, releaseDate, year }) : null,
      linkedBookId: inListLink(linksByWork.get(r.workId) ?? [], memberIds, fallbackIds), isbnBookId: book?.bookId ?? null,
      inHardcoverList: !!book?.series.some((x) => x.externalId === hardcoverId),
      rejected: [...(answers.rejected.get(r.workId) ?? [])], kept: answers.kept.get(r.workId) ?? null,
      unlistedOk: answers.ok.has(r.workId), alsoIn: alsoInByWork.get(r.workId) ?? [],
    };
  });
  const f = getSeriesFollow(db, seriesId);
  const releases: ReleaseRef[] = f
    ? db.select({ id: release.id, matchKey: release.matchKey, state: release.state }).from(release)
      .where(eq(release.followId, f.id)).all()
    : [];
  const grouped = groupComparison(grouping, compareSeries(members, works, releases, fallback), s.trackMode);
  const workIds = works.map((w) => w.workId);
  return applyKinds(applyContents(grouped, collectionContents(db, workIds), collectionStories(db, seriesId, workIds)));
}

/** A grouping for a source with no listGrouping: the positioned members as the main series, the rest as other. */
export function ungrouped(members: SeriesMember[] | null | undefined): SeriesGrouping | null | undefined {
  if (!members) return members;
  const as = (group: GroupKind) => (m: SeriesMember): GroupedMember =>
    ({ ...m, group, groupName: null, groupPosition: m.position, tags: [], compilation: false, anthology: false });
  const main = members.filter((m) => m.position != null).map(as("main"))
    .sort((a, b) => a.position! - b.position! || a.title.localeCompare(b.title));
  const other = members.filter((m) => m.position == null).map(as("other"))
    .sort((a, b) => a.title.localeCompare(b.title));
  const groups: SeriesGroup[] = [{ kind: "main" as const, name: null, members: main }, { kind: "other" as const, name: null, members: other }]
    .filter((g) => g.members.length > 0);
  return { groups, hidden: [], tagged: [] };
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
  const members = await source.listMembers(String(s.hardcoverSeriesId), { mode: s.trackMode, shown: shownBookIds(db, s.id) });
  const member = members?.find((m) => m.externalId === bookId);
  if (!member) throw new CompareError("That book is not in this series' Hardcover list.", false);
  return { s, member, members: members! };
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

function addMemberNow(db: Db, s: NonNullable<ReturnType<typeof matchedSeries>>, member: SeriesMember, status: LibraryStatus): number {
  const candidate: WorkCandidate = {
    provider: "hardcover", externalId: member.externalId, title: member.title, authors: member.authors,
    isbns: [], firstPublicationYear: member.releaseYear ?? undefined,
  };
  // ingestCandidate finds an existing work by link, ISBN or title before creating one, and writes
  // the identity link either way.
  const { workId, created } = ingestCandidate(db, candidate);
  addWorkToSeries(db, s.id, workId, member.position);
  if (created) sortNewBook(db, workId);
  // Hardcover's list has no ISBN, so this may be the only cover the book ever gets. Kept in its own
  // slot (never over an earlier one), so it outlives a user cover being set and removed; user and
  // edition covers outrank it on display.
  if (member.coverUrl) {
    db.update(work).set({ hardcoverCoverUrl: member.coverUrl })
      .where(and(eq(work.id, workId), isNull(work.hardcoverCoverUrl))).run();
  }
  // A work that already exists (found by link or title, e.g. it is also in another series) and
  // already has a library entry is the user's record: never overwrite its status or add a read event.
  const hasEntry = !created && !!db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get();
  if (!hasEntry) {
    upsertLibraryEntry(db, workId, { status });
    recordManualRead(db, workId, status);
  }
  noteFutureRelease(db, workId, member.releaseDate);
  markRelease(db, s.id, member, "added");
  return workId;
}

export async function addSeriesMember(
  db: Db, source: SeriesSource, seriesId: number, bookId: string, status: LibraryStatus,
): Promise<number> {
  const { s, member } = await memberOf(db, source, seriesId, bookId);
  return db.transaction(() => addMemberNow(db, s, member, status));
}

export const COLD_CACHE_MESSAGE =
  "Hardcover's list for this series isn't loaded, so nothing was changed. Choose Load Hardcover comparison in the Hardcover section, then try again.";
const STALE_PAGE_MESSAGE = "That part of the page is out of date. Reload and try again.";

/** Sets the user's status on a work in the series; finishing it records a reading. Returns what setStatus does. */
export function setSeriesWorkStatus(db: Db, seriesId: number, workId: number, status: LibraryStatus): StatusWas[] {
  if (!inSeries(db, seriesId, workId)) throw new CompareError("That book is not in this series.", false);
  return setStatus(db, workId, status);
}

/** A group of the cached comparison; an unmatched series, a cold cache or a stale key is a user-facing error. */
async function cachedGroup(db: Db, source: SeriesSource, seriesId: number, key: string) {
  const s = matchedSeries(db, seriesId);
  if (!s) throw new CompareError("This series is not matched on Hardcover.", true);
  const gc = await loadComparison(db, source, seriesId, { cacheOnly: true });
  if (!gc) throw new CompareError(COLD_CACHE_MESSAGE, true);
  const group = findGroup(gc, key);
  if (!group) throw new CompareError(STALE_PAGE_MESSAGE, true);
  return { s, group };
}

/** Marks read every unfinished work from the group's first row through bookId, undated: this catches up on the past. Returns them, and the stories elsewhere that collections among them finished. */
export async function markReadUpToHere(
  db: Db, source: SeriesSource, seriesId: number, key: string, bookId: string,
): Promise<{ marked: number[]; stories: StatusWas[] }> {
  const { group } = await cachedGroup(db, source, seriesId, key);
  const works = markReadUpTo(group, bookId);
  if (!works) throw new CompareError(STALE_PAGE_MESSAGE, true);
  const marked = works.map((w) => w.workId);
  const stories = db.transaction(() => {
    for (const id of marked) upsertLibraryEntry(db, id, { status: "read", statusOverridden: true });
    return finishWorks(db, marked);
  });
  return { marked, stories };
}

/** Adds every missing member of the group with the given status; returns how many were added. */
export async function addAllMissing(
  db: Db, source: SeriesSource, seriesId: number, key: string, status: LibraryStatus,
): Promise<number> {
  const { s, group } = await cachedGroup(db, source, seriesId, key);
  const members = missingMembers(group);
  db.transaction(() => {
    for (const m of members) addMemberNow(db, s, m, status);
  });
  return members.length;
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
  const { s, member, members } = await memberOf(db, source, seriesId, bookId);
  if (!inSeries(db, s.id, workId)) throw new CompareError("That book is not in this series.", false);
  const holder = db.select().from(externalId).where(and(eq(externalId.provider, "hardcover"),
    eq(externalId.entityType, "work"), eq(externalId.value, member.externalId))).get();
  if (holder && holder.entityId !== workId) {
    const other = db.select({ title: work.title }).from(work).where(eq(work.id, holder.entityId)).get();
    throw new CompareError(`"${member.title}" is already linked to "${other?.title ?? "another book"}".`, true);
  }
  db.transaction(() => {
    // Only links to other books of this list are replaced; a link into another series' list stays.
    const otherIds = members.filter((m) => m.externalId !== member.externalId).map((m) => m.externalId);
    if (otherIds.length) {
      db.delete(externalId).where(and(eq(externalId.provider, "hardcover"), eq(externalId.entityType, "work"),
        eq(externalId.entityId, workId), inArray(externalId.value, otherIds))).run();
    }
    if (!holder) {
      db.insert(externalId).values({ entityType: "work", entityId: workId, provider: "hardcover", value: member.externalId }).run();
    }
    markRelease(db, s.id, member, "added");
    db.delete(pairingRejection).where(and(eq(pairingRejection.workId, workId), eq(pairingRejection.hardcoverBookId, member.externalId))).run();
    clearAnswers(db, s.id, workId);
  });
}

/** The visible member of the list an identity-linked work is paired with, as loadComparison chooses it. */
async function linkedMember(db: Db, source: SeriesSource, s: NonNullable<ReturnType<typeof matchedSeries>>, workId: number, action: string) {
  if (!inSeries(db, s.id, workId)) throw new CompareError("That book is not in this series.", false);
  const links = db.select().from(externalId).where(and(eq(externalId.provider, "hardcover"),
    eq(externalId.entityType, "work"), eq(externalId.entityId, workId))).orderBy(externalId.id).all();
  if (!links.length) throw new CompareError(`Only a book linked to Hardcover can ${action}.`, false);
  const members = await source.listMembers(String(s.hardcoverSeriesId), { mode: s.trackMode, shown: shownBookIds(db, s.id) });
  // The same choice loadComparison makes, so "Use X" writes the member the page showed.
  const rejected = answersFor(db, s.id, [workId]).rejected.get(workId);
  const chosen = inListLink(links.map((l) => l.value).filter((v) => !rejected?.has(v)), new Set((members ?? []).map((m) => m.externalId)));
  const member = members?.find((m) => m.externalId === chosen);
  if (!member || member.position == null) throw new CompareError("Hardcover has no position for that book here.", false);
  return member;
}

/** Only an identity-linked work takes Hardcover's position; guessed pairings are never rewritten. */
export async function applyMemberPosition(db: Db, source: SeriesSource, seriesId: number, workId: number): Promise<void> {
  const s = matchedSeries(db, seriesId);
  if (!s) throw new CompareError("This series is not matched on Hardcover.", true);
  const member = await linkedMember(db, source, s, workId, "take Hardcover's position");
  db.update(seriesWork).set({ position: member.position })
    .where(and(eq(seriesWork.seriesId, s.id), eq(seriesWork.workId, workId))).run();
}

/** Records that the user keeps their own number for the book this work is linked to. */
export async function keepMemberPosition(db: Db, source: SeriesSource, seriesId: number, workId: number): Promise<void> {
  const s = matchedSeries(db, seriesId);
  if (!s) throw new CompareError("This series is not matched on Hardcover.", true);
  const member = await linkedMember(db, source, s, workId, "keep its number");
  keepPosition(db, s.id, workId, member.externalId, member.position!);
}

/** Lets an unpaired work stay in the series without a problem flag. */
export function markWorkUnlistedOk(db: Db, seriesId: number, workId: number): void {
  if (!inSeries(db, seriesId, workId)) throw new CompareError("That book is not in this series.", false);
  markUnlistedOk(db, seriesId, workId);
}

/** Records "this work is not that Hardcover book": unpairs it and stops it pairing again. */
export async function rejectWorkPairing(db: Db, source: SeriesSource, seriesId: number, workId: number, bookId: string): Promise<void> {
  await memberOf(db, source, seriesId, bookId);
  if (!inSeries(db, seriesId, workId)) throw new CompareError("That book is not in this series.", false);
  rejectPairing(db, seriesId, workId, bookId);
}

/**
 * Stores which of the series' visible members the collection work contains, replacing this series'
 * earlier ticks (ticks for books outside the list stay). Newly ticked members' pending releases on a
 * followed series become added. `alongside` runs in the same transaction, so a failure there saves nothing.
 * Newly ticked library books of a collection already Read become Read; returns what those were.
 */
export async function saveCollectionContents(
  db: Db, source: SeriesSource, seriesId: number, workId: number, bookIds: readonly string[],
  alongside?: () => void,
): Promise<StatusWas[]> {
  const s = matchedSeries(db, seriesId);
  if (!s) throw new CompareError("This series is not matched on Hardcover.", true);
  if (!inSeries(db, s.id, workId)) throw new CompareError("That book is not in this series.", false);
  const hcId = String(s.hardcoverSeriesId);
  const opts = { mode: s.trackMode, shown: shownBookIds(db, s.id) };
  const grouping = source.listGrouping ? await source.listGrouping(hcId, opts) : ungrouped(await source.listMembers(hcId, opts));
  const visible = grouping ? visibleMembers(grouping) : [];
  const byId = new Map(visible.map((m) => [m.externalId, m]));
  const ticked = [...new Set(bookIds)];
  if (ticked.some((id) => !byId.has(id))) throw new CompareError("That book is not in this series' Hardcover list.", false);
  const own = db.select({ value: externalId.value }).from(externalId).where(and(eq(externalId.provider, "hardcover"),
    eq(externalId.entityType, "work"), eq(externalId.entityId, workId))).all().map((r) => r.value);
  if (ticked.some((id) => own.includes(id))) throw new CompareError("A collection cannot contain itself.", false);
  return db.transaction(() => {
    alongside?.();
    const before = new Set(collectionContents(db, [workId])[workId]);
    // A book added on the collection's own page shows ticked here, so unticking it takes that away too.
    const unticked = itemBooks(db).filter((i) => i.collectionWorkId === workId && byId.has(i.hardcoverBookId) && !ticked.includes(i.hardcoverBookId));
    if (unticked.length) db.delete(collectionItem).where(inArray(collectionItem.id, unticked.map((i) => i.itemId))).run();
    if (visible.length) {
      db.delete(collectionContent).where(and(eq(collectionContent.collectionWorkId, workId),
        inArray(collectionContent.hardcoverBookId, visible.map((m) => m.externalId)))).run();
    }
    const now = new Date().toISOString();
    for (const id of ticked) db.insert(collectionContent).values({ collectionWorkId: workId, hardcoverBookId: id, createdAt: now }).run();
    if (ticked.length) db.update(work).set({ isCollection: true }).where(eq(work.id, workId)).run();
    const added = ticked.filter((id) => !before.has(id));
    const was = finishAdded(db, workId, added.map((id) => workIdOfBook(db, id)).filter((id) => id !== null));
    const f = getSeriesFollow(db, s.id);
    if (!f || !added.length) return was;
    const keys = added.map((id) => memberKey(byId.get(id)!));
    db.update(release).set({ state: "added", updatedAt: new Date().toISOString() })
      .where(and(eq(release.followId, f.id), inArray(release.matchKey, keys), inArray(release.state, ["new", "seen"]))).run();
    return was;
  });
}

/** Sets or clears the user's "treat as a collection" flag; ticks and typed stories stay either way. */
export function setTreatAsCollection(db: Db, seriesId: number, workId: number, on: boolean): void {
  if (!inSeries(db, seriesId, workId)) throw new CompareError("That book is not in this series.", false);
  db.update(work).set({ isCollection: on }).where(eq(work.id, workId)).run();
}

/** Deletes a separate owned work whose story another claimed collection already contains. */
export async function keepOnlyInCollection(
  db: Db, source: SeriesSource, seriesId: number, workId: number, confirmHistory: boolean,
): Promise<void> {
  const gc = await loadComparison(db, source, seriesId, { cacheOnly: false });
  const row = gc && allRows(gc).find((r) => (r.kind === "owned" || r.kind === "assumed") && r.work.workId === workId);
  if (!gc || !row || !holdingCollections(gc, row).length) throw new CompareError("That book is not in a collection here.", false);
  const snap = workSnapshot(db, workId);
  if (snap && snap.eventCount > 0 && !confirmHistory) {
    throw new CompareError("Tick the confirmation to delete read history", true);
  }
  // Collections that hold this very book go on holding its story, by the series' list.
  recordUndo(db, removedBook(snap!), () => {
    for (const { id } of db.select({ id: collectionItem.collectionWorkId }).from(collectionItem).where(eq(collectionItem.workId, workId)).all()) {
      db.insert(collectionContent).values({ collectionWorkId: id, hardcoverBookId: row.member.externalId, createdAt: new Date().toISOString() }).onConflictDoNothing().run();
    }
    deleteWork(db, workId);
  });
}

export async function showSeriesMember(db: Db, source: SeriesSource, seriesId: number, bookId: string): Promise<void> {
  const s = matchedSeries(db, seriesId);
  if (!s) throw new CompareError("This series is not matched on Hardcover.", true);
  const hcId = String(s.hardcoverSeriesId);
  const opts = { mode: s.trackMode, shown: shownBookIds(db, s.id) };
  const grouping = source.listGrouping ? await source.listGrouping(hcId, opts) : ungrouped(await source.listMembers(hcId, opts));
  if (!grouping?.hidden.some((h) => h.member.externalId === bookId)) {
    throw new CompareError("That book is not hidden in this series' Hardcover list.", false);
  }
  db.insert(seriesMemberShown).values({ seriesId: s.id, hardcoverBookId: bookId, createdAt: new Date().toISOString() })
    .onConflictDoNothing().run();
}

export function unshowSeriesMember(db: Db, seriesId: number, bookId: string): void {
  const removed = db.delete(seriesMemberShown)
    .where(and(eq(seriesMemberShown.seriesId, seriesId), eq(seriesMemberShown.hardcoverBookId, bookId))).run();
  if (removed.changes === 0) throw new CompareError("That book was not put back.", false);
}

export async function undismissSeriesMember(db: Db, source: SeriesSource, seriesId: number, bookId: string): Promise<void> {
  const { s, member } = await memberOf(db, source, seriesId, bookId);
  const f = getSeriesFollow(db, s.id);
  if (!f) throw new CompareError("Only a followed series can remember a dismissal.", false);
  const changed = db.update(release).set({ state: "seen", updatedAt: new Date().toISOString() })
    .where(and(eq(release.followId, f.id), eq(release.matchKey, memberKey(member)), eq(release.state, "dismissed"))).run();
  if (changed.changes === 0) throw new CompareError("That book is not dismissed.", false);
}
