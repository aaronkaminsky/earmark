import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, keptPosition, pairingRejection, series, seriesWork, unlistedOk, work } from "../app/db/schema";
import { deleteWork, mergeWorks } from "../app/lib/catalog.server";
import { answersFor, clearAnswers, keepPosition, markUnlistedOk, rejectPairing } from "../app/lib/series-answers.server";
import { deleteSeries, mergeSeries } from "../app/lib/series.server";

type TestDb = ReturnType<typeof createTestDb>;

function addWork(db: TestDb, title: string) {
  return db.insert(work).values({ title }).returning().all()[0].id;
}
function addSeries(db: TestDb, name: string) {
  return db.insert(series).values({ name }).returning().all()[0].id;
}
function link(db: TestDb, workId: number, provider: string, value: string) {
  db.insert(externalId).values({ entityType: "work", entityId: workId, provider, value }).run();
}
function links(db: TestDb, workId: number) {
  return db.select().from(externalId).all().filter((r) => r.entityId === workId && r.entityType === "work")
    .map((r) => `${r.provider}:${r.value}`).sort();
}

test("migration 0022 creates the three answer tables", () => {
  const db = createTestDb();
  const cols = (t: string) => (db.$client.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
  expect(cols("pairing_rejection")).toEqual(["work_id", "hardcover_book_id", "created_at"]);
  expect(cols("kept_position")).toEqual(["series_id", "work_id", "hardcover_book_id", "hardcover_position", "created_at"]);
  expect(cols("unlisted_ok")).toEqual(["series_id", "work_id", "created_at"]);
});

test("rejectPairing deletes that link, keeps other links, records the rejection and clears the work's answers in the series", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const other = addSeries(db, "Other");
  const w = addWork(db, "W");
  link(db, w, "hardcover", "b1");
  link(db, w, "hardcover", "b2");
  link(db, w, "isbn", "b1");
  keepPosition(db, s, w, "b1", 3);
  markUnlistedOk(db, s, w);
  keepPosition(db, other, w, "b1", 4);

  rejectPairing(db, s, w, "b1");

  expect(links(db, w)).toEqual(["hardcover:b2", "isbn:b1"]);
  expect(db.select().from(pairingRejection).all()).toMatchObject([{ workId: w, hardcoverBookId: "b1" }]);
  expect(db.select().from(keptPosition).all().map((r) => r.seriesId)).toEqual([other]);
  expect(db.select().from(unlistedOk).all()).toEqual([]);

  rejectPairing(db, s, w, "b1");
  expect(db.select().from(pairingRejection).all()).toHaveLength(1);
});

test("answersFor returns rejections, kept positions and ok works for the series only", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const other = addSeries(db, "Other");
  const a = addWork(db, "A");
  const b = addWork(db, "B");
  const c = addWork(db, "C");
  rejectPairing(db, s, a, "x1");
  rejectPairing(db, s, a, "x2");
  keepPosition(db, s, b, "y1", 2.5);
  keepPosition(db, other, c, "y2", 9);
  markUnlistedOk(db, s, c);
  markUnlistedOk(db, other, a);

  const got = answersFor(db, s, [a, b, c]);
  expect(got.rejected).toEqual(new Map([[a, new Set(["x1", "x2"])]]));
  expect(got.kept).toEqual(new Map([[b, { bookId: "y1", position: 2.5 }]]));
  expect(got.ok).toEqual(new Set([c]));

  const none = answersFor(db, s, []);
  expect(none.rejected.size + none.kept.size + none.ok.size).toBe(0);
});

test("keepPosition overwrites an earlier keep", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const w = addWork(db, "W");
  keepPosition(db, s, w, "b1", 3);
  keepPosition(db, s, w, "b2", 4);
  expect(db.select().from(keptPosition).all()).toMatchObject([{ seriesId: s, workId: w, hardcoverBookId: "b2", hardcoverPosition: 4 }]);
});

test("clearAnswers deletes only that work's keep and ok rows in the series", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const w = addWork(db, "W");
  const v = addWork(db, "V");
  keepPosition(db, s, w, "b1", 3);
  markUnlistedOk(db, s, w);
  keepPosition(db, s, v, "b2", 5);
  clearAnswers(db, s, w);
  expect(db.select().from(keptPosition).all().map((r) => r.workId)).toEqual([v]);
  expect(db.select().from(unlistedOk).all()).toEqual([]);
});

test("merging works carries the source's answers to the target where it has none, and drops the source's", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const s2 = addSeries(db, "S2");
  const target = addWork(db, "T");
  const source = addWork(db, "Src");
  rejectPairing(db, s, source, "r1");
  keepPosition(db, s, target, "own", 1);
  keepPosition(db, s, source, "theirs", 2);
  keepPosition(db, s2, source, "moved", 7);
  markUnlistedOk(db, s, source);

  mergeWorks(db, target, source);

  expect(db.select().from(pairingRejection).all()).toMatchObject([{ workId: target, hardcoverBookId: "r1" }]);
  const kept = db.select().from(keptPosition).all().map((r) => `${r.seriesId}:${r.workId}:${r.hardcoverBookId}`).sort();
  expect(kept).toEqual([`${s}:${target}:own`, `${s2}:${target}:moved`]);
  expect(db.select().from(unlistedOk).all()).toMatchObject([{ seriesId: s, workId: target }]);
});

test("deleting a work deletes its answers", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const w = addWork(db, "W");
  const keep = addWork(db, "Keep");
  rejectPairing(db, s, w, "r1");
  keepPosition(db, s, w, "b", 1);
  markUnlistedOk(db, s, w);
  rejectPairing(db, s, keep, "r2");

  deleteWork(db, w);

  expect(db.select().from(pairingRejection).all().map((r) => r.workId)).toEqual([keep]);
  expect(db.select().from(keptPosition).all()).toEqual([]);
  expect(db.select().from(unlistedOk).all()).toEqual([]);
});

test("deleting a series deletes its kept positions and ok rows", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const other = addSeries(db, "Other");
  const w = addWork(db, "W");
  keepPosition(db, s, w, "b", 1);
  markUnlistedOk(db, s, w);
  keepPosition(db, other, w, "b", 2);
  markUnlistedOk(db, other, w);

  deleteSeries(db, s);

  expect(db.select().from(keptPosition).all().map((r) => r.seriesId)).toEqual([other]);
  expect(db.select().from(unlistedOk).all().map((r) => r.seriesId)).toEqual([other]);
});

test("merging series moves kept positions and ok rows to the target, the target's own winning", () => {
  const db = createTestDb();
  const target = addSeries(db, "Target");
  const source = addSeries(db, "Source");
  const w1 = addWork(db, "W1");
  const w2 = addWork(db, "W2");
  const w3 = addWork(db, "W3");
  for (const w of [w1, w2, w3]) db.insert(seriesWork).values({ seriesId: source, workId: w, position: 1 }).run();
  keepPosition(db, target, w1, "own", 1);
  keepPosition(db, source, w1, "theirs", 2);
  keepPosition(db, source, w2, "moved", 3);
  markUnlistedOk(db, source, w3);

  mergeSeries(db, target, source);

  const kept = db.select().from(keptPosition).all().map((r) => `${r.seriesId}:${r.workId}:${r.hardcoverBookId}`).sort();
  expect(kept).toEqual([`${target}:${w1}:own`, `${target}:${w2}:moved`]);
  expect(db.select().from(unlistedOk).all()).toMatchObject([{ seriesId: target, workId: w3 }]);
});
