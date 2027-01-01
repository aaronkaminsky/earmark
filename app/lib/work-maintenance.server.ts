import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { consumptionEvent, creator, edition, externalId, libraryEntry, series, seriesWork, work, workCreator } from "../db/schema";
import type { GroupedComparison } from "./series-standing";
import { combineEntries, combineSeriesLinks, type MergeOutcome, type MergePreview, type WorkSnapshot } from "./merge-entries";

export function workSnapshot(db: Db, workId: number): WorkSnapshot | null {
  const [w] = db.select().from(work).where(eq(work.id, workId)).all();
  if (!w) return null;
  const authors = db.selectDistinct({ name: creator.name }).from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, workId)).all()
    .map((r) => r.name);
  const editions = db.select({ isbn13: edition.isbn13, isbn10: edition.isbn10 }).from(edition).where(eq(edition.workId, workId)).all();
  const [e] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
  const events = db.select({ occurredAt: consumptionEvent.occurredAt }).from(consumptionEvent)
    .where(eq(consumptionEvent.workId, workId)).all();
  const dated = events.map((ev) => ev.occurredAt).filter((d): d is string => !!d).sort();
  const seriesLinks = db.select({ seriesId: series.id, seriesName: series.name, position: seriesWork.position })
    .from(seriesWork).innerJoin(series, eq(series.id, seriesWork.seriesId)).where(eq(seriesWork.workId, workId)).all();
  const links = db.select({ provider: externalId.provider, value: externalId.value }).from(externalId)
    .where(and(eq(externalId.entityType, "work"), eq(externalId.entityId, workId))).all();
  return {
    id: w.id,
    title: w.title,
    mediaType: w.mediaType,
    firstPublicationYear: w.firstPublicationYear,
    authors,
    isbns: editions.map((x) => x.isbn13 ?? x.isbn10).filter((i): i is string => !!i),
    editionCount: editions.length,
    entry: e ? { status: e.status, rating: e.rating, notes: e.notes, statusOverridden: e.statusOverridden } : null,
    eventCount: events.length,
    lastReadAt: dated.at(-1) ?? null,
    series: seriesLinks,
    links,
  };
}

function outcome(kept: WorkSnapshot, dropped: WorkSnapshot): MergeOutcome {
  return {
    entry: combineEntries(kept.entry, dropped.entry),
    eventCount: kept.eventCount + dropped.eventCount,
    series: combineSeriesLinks(kept.series, dropped.series),
    authors: [...new Set([...kept.authors, ...dropped.authors])],
    isbns: [...new Set([...kept.isbns, ...dropped.isbns])],
    links: [...kept.links, ...dropped.links],
  };
}

export function mergePreview(db: Db, currentId: number, otherId: number): MergePreview | null {
  if (currentId === otherId) return null;
  const current = workSnapshot(db, currentId);
  const other = workSnapshot(db, otherId);
  if (!current || !other) return null;
  const defaultKeepId = current.eventCount === other.eventCount
    ? Math.min(current.id, other.id)
    : current.eventCount > other.eventCount ? current.id : other.id;
  return {
    current,
    other,
    defaultKeepId,
    outcomes: { [current.id]: outcome(current, other), [other.id]: outcome(other, current) },
  };
}

/** For each series entry that several of your books match, a preview of merging the first of them with each other one. */
export function copyPreviews(db: Db, compare: GroupedComparison | null): MergePreview[] {
  return (compare?.groups ?? []).flatMap((g) => g.rows).flatMap((row) => {
    if (row.kind !== "duplicate") return [];
    const [first, ...others] = row.works;
    return others.map((w) => mergePreview(db, first.workId, w.workId)).filter((p) => p !== null);
  });
}
