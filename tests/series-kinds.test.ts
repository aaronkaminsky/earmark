import { beforeAll, expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { series, seriesWork, work } from "../app/db/schema";
import { KIND_LABEL, isSeriesKind } from "../app/lib/series-kinds";
import { setSeriesKind, setWorkPosition } from "../app/lib/series.server";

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
