import { beforeAll, expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { duplicateDismissal, series, seriesWork, work } from "../app/db/schema";
import { deleteWork, mergeWorks } from "../app/lib/catalog.server";
import { KIND_LABEL, isSeriesKind } from "../app/lib/series-kinds";
import { mergeSeries, setSeriesKind, setWorkPosition, undoLastMerge } from "../app/lib/series.server";

beforeAll(() => {
  process.env.DATABASE_PATH = ":memory:";
});

function addWork(db: ReturnType<typeof createTestDb>, title: string) {
  return db.insert(work).values({ title }).returning().all()[0].id;
}

function addSeries(db: ReturnType<typeof createTestDb>, name: string) {
  return db.insert(series).values({ name }).returning().all()[0].id;
}

test("migration 0019 adds kind to series_work", () => {
  const db = createTestDb();
  const cols = db.$client.prepare("PRAGMA table_info(series_work)").all() as { name: string }[];
  expect(cols.map((c) => c.name)).toEqual(["series_id", "work_id", "position", "kind"]);
});

test("migration 0019 creates duplicate_dismissal", () => {
  const db = createTestDb();
  const cols = db.$client.prepare("PRAGMA table_info(duplicate_dismissal)").all() as { name: string }[];
  expect(cols.map((c) => c.name)).toEqual(["work_a", "work_b", "created_at"]);
});

test("setSeriesKind sets and clears a kind without touching position", () => {
  const db = createTestDb();
  const seriesId = addSeries(db, "Saga");
  const workId = addWork(db, "Book One");
  db.insert(seriesWork).values({ seriesId, workId, position: 2 }).run();

  setSeriesKind(db, seriesId, workId, "spinoff");
  let row = db.select().from(seriesWork).all()[0];
  expect(row.kind).toBe("spinoff");
  expect(row.position).toBe(2);

  setSeriesKind(db, seriesId, workId, null);
  row = db.select().from(seriesWork).all()[0];
  expect(row.kind).toBeNull();
  expect(row.position).toBe(2);
});

test("setWorkPosition leaves kind alone", () => {
  const db = createTestDb();
  const seriesId = addSeries(db, "Saga");
  const workId = addWork(db, "Book One");
  db.insert(seriesWork).values({ seriesId, workId, position: 1, kind: "stories" }).run();

  setWorkPosition(db, seriesId, workId, 3);
  const row = db.select().from(seriesWork).all()[0];
  expect(row.position).toBe(3);
  expect(row.kind).toBe("stories");
});

test("setSeriesKind only updates an existing membership", () => {
  const db = createTestDb();
  const seriesId = addSeries(db, "Saga");
  const workId = addWork(db, "Not A Member");

  setSeriesKind(db, seriesId, workId, "main");
  expect(db.select().from(seriesWork).all()).toHaveLength(0);
});

test("a work in two series holds two different kinds", () => {
  const db = createTestDb();
  const a = addSeries(db, "Series A");
  const b = addSeries(db, "Series B");
  const workId = addWork(db, "Crossover");
  db.insert(seriesWork).values([{ seriesId: a, workId }, { seriesId: b, workId }]).run();

  setSeriesKind(db, a, workId, "main");
  setSeriesKind(db, b, workId, "other");

  const rows = db.select().from(seriesWork).all();
  const kindOf = (seriesId: number) => rows.find((r) => r.seriesId === seriesId)?.kind;
  expect(kindOf(a)).toBe("main");
  expect(kindOf(b)).toBe("other");
});

test("isSeriesKind accepts the four kinds and rejects others", () => {
  expect(isSeriesKind("stories")).toBe(true);
  expect(isSeriesKind("main")).toBe(true);
  expect(isSeriesKind("spinoff")).toBe(true);
  expect(isSeriesKind("other")).toBe(true);
  expect(isSeriesKind("novella")).toBe(false);
});

test("KIND_LABEL matches the design labels", () => {
  expect(KIND_LABEL).toEqual({
    main: "Main series",
    spinoff: "Side story",
    stories: "Short story or novella",
    other: "Other book in this world",
  });
});

function kinds(db: ReturnType<typeof createTestDb>, seriesId: number, workId: number) {
  return db.select().from(seriesWork).all().find((r) => r.seriesId === seriesId && r.workId === workId)?.kind;
}

test("mergeWorks gives the target the source's kind in a series it was not in", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const target = addWork(db, "T");
  const source = addWork(db, "Src");
  db.insert(seriesWork).values({ seriesId: s, workId: source, kind: "stories" }).run();
  mergeWorks(db, target, source);
  expect(kinds(db, s, target)).toBe("stories");
});

test("mergeWorks keeps the target's kind on collision, fills it when unset", () => {
  const db = createTestDb();
  const s1 = addSeries(db, "S1");
  const s2 = addSeries(db, "S2");
  const target = addWork(db, "T");
  const source = addWork(db, "Src");
  db.insert(seriesWork).values([
    { seriesId: s1, workId: target, kind: "other" },
    { seriesId: s1, workId: source, kind: "stories" },
    { seriesId: s2, workId: target },
    { seriesId: s2, workId: source, kind: "stories" },
  ]).run();
  mergeWorks(db, target, source);
  expect(kinds(db, s1, target)).toBe("other");
  expect(kinds(db, s2, target)).toBe("stories");
});

test("mergeSeries keeps kinds, applies the collision rule, and undo restores the kind", () => {
  const db = createTestDb();
  const target = addSeries(db, "Target");
  const source = addSeries(db, "Source");
  const moved = addWork(db, "Moved");
  const both = addWork(db, "Both");
  db.insert(seriesWork).values([
    { seriesId: source, workId: moved, kind: "spinoff" },
    { seriesId: source, workId: both, kind: "stories" },
    { seriesId: target, workId: both },
  ]).run();
  mergeSeries(db, target, source);
  expect(kinds(db, target, moved)).toBe("spinoff");
  expect(kinds(db, target, both)).toBe("stories");

  undoLastMerge(db);
  const rows = db.select().from(seriesWork).all();
  const restored = rows.find((r) => r.workId === moved && r.seriesId !== target);
  expect(restored?.kind).toBe("spinoff");
});

test("mergeSeries keeps the target's kind when it already has one and the source differs", () => {
  const db = createTestDb();
  const target = addSeries(db, "Target");
  const source = addSeries(db, "Source");
  const both = addWork(db, "Both");
  db.insert(seriesWork).values([
    { seriesId: source, workId: both, kind: "stories" },
    { seriesId: target, workId: both, kind: "other" },
  ]).run();
  mergeSeries(db, target, source);
  expect(kinds(db, target, both)).toBe("other");
});

test("undoLastMerge restores null for an old snapshot without kind", () => {
  const db = createTestDb();
  const target = addSeries(db, "Target");
  const source = addSeries(db, "Source");
  const w = addWork(db, "W");
  db.insert(seriesWork).values({ seriesId: source, workId: w, kind: "main" }).run();
  mergeSeries(db, target, source);
  db.$client.prepare("UPDATE series_merge_undo SET moved_work_ids = ?").run(
    JSON.stringify([{ workId: w, position: null, wasOnTargetBefore: false }]),
  );
  undoLastMerge(db);
  const restored = db.select().from(seriesWork).all().find((r) => r.seriesId !== target);
  expect(restored?.kind).toBeNull();
});

test("mergeWorks re-keys dismissals to the target and never makes a self pair", () => {
  const db = createTestDb();
  const a = addWork(db, "A");
  const b = addWork(db, "B");
  const c = addWork(db, "C");
  db.insert(duplicateDismissal).values([
    { workA: Math.min(b, c), workB: Math.max(b, c) },
    { workA: Math.min(a, b), workB: Math.max(a, b) },
  ]).run();
  mergeWorks(db, a, b);
  const pairs = db.select().from(duplicateDismissal).all().map((r) => [r.workA, r.workB]);
  expect(pairs).toEqual([[Math.min(a, c), Math.max(a, c)]]);
});

test("deleteWork removes every dismissal pair holding the work", () => {
  const db = createTestDb();
  const a = addWork(db, "A");
  const b = addWork(db, "B");
  const c = addWork(db, "C");
  db.insert(duplicateDismissal).values([
    { workA: Math.min(a, c), workB: Math.max(a, c) },
    { workA: Math.min(b, c), workB: Math.max(b, c) },
    { workA: Math.min(a, b), workB: Math.max(a, b) },
  ]).run();
  deleteWork(db, c);
  const pairs = db.select().from(duplicateDismissal).all().map((r) => [r.workA, r.workB]);
  expect(pairs).toEqual([[Math.min(a, b), Math.max(a, b)]]);
});
