import { and, eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import {
  consumptionEvent, creator, edition, externalId, follow, importBatch, importItem,
  libraryEntry, release, series, seriesWork, work, workCreator,
} from "../app/db/schema";
import { addConsumptionEvent, deleteWork, ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { searchLibrary } from "../app/lib/search.server";
import { mergeSeries, undoLastMerge } from "../app/lib/series.server";

function seedTwo() {
  const db = createTestDb();
  const mk = (n: string, title: string, isbn: string) => {
    const { workId } = ingestCandidate(db, {
      provider: "openlibrary", externalId: `/works/OLDEL${n}W`, title, authors: ["Shared Author"],
      isbns: [isbn], seriesName: "Shared Series", seriesPosition: Number(n),
    });
    const [ed] = db.select().from(edition).where(eq(edition.workId, workId)).all();
    db.insert(externalId).values({ entityType: "edition", entityId: ed.id, provider: "hardcover", value: `ED-${n}` }).run();
    upsertLibraryEntry(db, workId, { status: "read", notes: `notes ${title}` });
    addConsumptionEvent(db, workId, { source: "manual", occurredAt: "2021-04-03", editionId: ed.id });
    return { workId, editionId: ed.id };
  };
  const a = mk("1", "Deletable Omnibus", "9780000000011");
  const b = mk("2", "Survivor Book", "9780000000028");
  const [batch] = db.insert(importBatch).values({ source: "sjpl" }).returning().all();
  const [itemA] = db.insert(importItem).values({ batchId: batch.id, raw: "{}", workId: a.workId, status: "auto" }).returning().all();
  const [itemB] = db.insert(importItem).values({ batchId: batch.id, raw: "{}", workId: b.workId, status: "auto" }).returning().all();
  const [s] = db.select().from(series).where(eq(series.name, "Shared Series")).all();
  const [f] = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().all();
  db.insert(release).values({ followId: f.id, provider: "fixture", providerRef: "R1", title: "Some Release", matchKey: "some release", state: "dismissed" }).run();
  return { db, a, b, itemA, itemB, seriesId: s.id };
}

test("deleteWork removes every row attached to the work, and nothing attached to its neighbour", () => {
  const { db, a, b, itemA, itemB, seriesId } = seedTwo();

  deleteWork(db, a.workId);

  const byWork = (w: number) => ({
    work: db.select().from(work).where(eq(work.id, w)).all().length,
    editions: db.select().from(edition).where(eq(edition.workId, w)).all().length,
    events: db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, w)).all().length,
    creators: db.select().from(workCreator).where(eq(workCreator.workId, w)).all().length,
    series: db.select().from(seriesWork).where(eq(seriesWork.workId, w)).all().length,
    entry: db.select().from(libraryEntry).where(eq(libraryEntry.workId, w)).all().length,
    workIds: db.select().from(externalId).where(and(eq(externalId.entityType, "work"), eq(externalId.entityId, w))).all().length,
  });
  expect(byWork(a.workId)).toEqual({ work: 0, editions: 0, events: 0, creators: 0, series: 0, entry: 0, workIds: 0 });
  // Positive control: the neighbour still has every one of those rows.
  expect(byWork(b.workId)).toEqual({ work: 1, editions: 1, events: 1, creators: 1, series: 1, entry: 1, workIds: 1 });

  const edIds = (id: number) => db.select().from(externalId)
    .where(and(eq(externalId.entityType, "edition"), eq(externalId.entityId, id))).all().length;
  expect(edIds(a.editionId)).toBe(0);
  expect(edIds(b.editionId)).toBe(1);

  const items = db.select().from(importItem).all();
  expect(items.find((i) => i.id === itemA.id)).toMatchObject({ workId: null, status: "auto" });
  expect(items.find((i) => i.id === itemB.id)).toMatchObject({ workId: b.workId, status: "auto" });

  expect(db.select().from(creator).where(eq(creator.name, "Shared Author")).all()).toHaveLength(1);
  expect(db.select().from(series).where(eq(series.id, seriesId)).all()).toHaveLength(1);
  expect(db.select().from(release).all()).toMatchObject([{ title: "Some Release", state: "dismissed" }]);
});

test("deleteWork drops the work from search, and the neighbour stays searchable", () => {
  const { db, a } = seedTwo();
  expect(searchLibrary(db, { q: "Deletable" }).map((r) => r.title)).toEqual(["Deletable Omnibus"]);
  deleteWork(db, a.workId);
  expect(searchLibrary(db, { q: "Deletable" })).toEqual([]);
  expect(searchLibrary(db, { q: "Survivor" }).map((r) => r.title)).toEqual(["Survivor Book"]);
});

test("deleteWork throws on a missing work", () => {
  const db = createTestDb();
  expect(() => deleteWork(db, 9999)).toThrow("work not found");
});

function seedSeriesMerge() {
  const db = createTestDb();
  const mk = (n: number) => ingestCandidate(db, {
    provider: "t", externalId: `UD${n}`, title: `Undo Delete ${n}`, authors: [], isbns: [],
    seriesName: "Undo Delete Source", seriesPosition: n,
  }).workId;
  const w1 = mk(1);
  const w2 = mk(2);
  const [target] = db.insert(series).values({ name: "Undo Delete Target" }).returning().all();
  const [source] = db.select().from(series).where(eq(series.name, "Undo Delete Source")).all();
  mergeSeries(db, target.id, source.id);
  return { db, w1, w2 };
}

test("control: undoing a series merge restores both moved works", () => {
  const { db, w1, w2 } = seedSeriesMerge();
  const restoredId = undoLastMerge(db);
  const ids = db.select().from(seriesWork).where(eq(seriesWork.seriesId, restoredId)).all().map((l) => l.workId).sort();
  expect(ids).toEqual([w1, w2].sort());
});

test("undoing a series merge after one moved work was deleted restores the rest", () => {
  const { db, w1, w2 } = seedSeriesMerge();
  deleteWork(db, w1);
  const restoredId = undoLastMerge(db);
  const ids = db.select().from(seriesWork).where(eq(seriesWork.seriesId, restoredId)).all().map((l) => l.workId);
  expect(ids).toEqual([w2]);
});

test("deleteWork only removes external ids of its own entity type, even when another entity shares the number", () => {
  const { db, a } = seedTwo();
  // Plant other-type external ids whose entity_id collides with the real edition id and work id.
  db.insert(externalId).values([
    { entityType: "creator", entityId: a.editionId, provider: "collide", value: "CE" },
    { entityType: "series", entityId: a.workId, provider: "collide", value: "SW" },
  ]).run();

  deleteWork(db, a.workId);

  const left = db.select().from(externalId).where(eq(externalId.provider, "collide")).all()
    .map((r) => `${r.entityType}:${r.entityId}:${r.value}`).sort();
  expect(left).toEqual([`creator:${a.editionId}:CE`, `series:${a.workId}:SW`].sort());
  // Positive control: the work's own edition external id really was deleted.
  expect(db.select().from(externalId)
    .where(and(eq(externalId.entityType, "edition"), eq(externalId.entityId, a.editionId))).all()).toHaveLength(0);
});
