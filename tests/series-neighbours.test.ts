import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, libraryEntry, series, seriesWork, work } from "../app/db/schema";
import { seriesNeighbours } from "../app/lib/series-neighbours.server";

type Db = ReturnType<typeof createTestDb>;
const saga = (db: Db, name: string) => db.insert(series).values({ name }).returning().get().id;
const add = (db: Db, seriesId: number, title: string, position: number | null, kind: "main" | "stories" | null = null) => {
  const id = db.insert(work).values({ title }).returning().get().id;
  db.insert(seriesWork).values({ seriesId, workId: id, position, kind }).run();
  return id;
};

test("two books each side by number, with status and the latest dated read", () => {
  const db = createTestDb();
  const s = saga(db, "Saga");
  const ids = [10, 1, 2, 3, 4, 5].map((n) => add(db, s, `B${n}`, n));
  const [, , two, three, four] = ids;
  add(db, s, "Side Story", 3.5, "stories");
  add(db, s, "Unnumbered", null);
  db.insert(libraryEntry).values([{ workId: two, status: "read" }, { workId: four, status: "want_to_read" }]).run();
  db.insert(consumptionEvent).values([
    { workId: two, source: "manual", occurredAt: "2024-03-09" }, { workId: two, source: "manual", occurredAt: "2020-01-01" }, { workId: two, source: "manual" },
  ]).run();
  const [list] = seriesNeighbours(db, three);
  expect({ seriesId: list.seriesId, name: list.name }).toEqual({ seriesId: s, name: "Saga" });
  expect(list.rows.map((r) => [r.title, r.position, r.status, r.readAt, r.current])).toEqual([
    ["B1", 1, null, null, false], ["B2", 2, "read", "2024-03-09", false], ["B3", 3, null, null, true],
    ["B4", 4, "want_to_read", null, false], ["B5", 5, null, null, false],
  ]);
  expect(seriesNeighbours(db, four)[0].rows.map((r) => r.title)).toEqual(["B2", "B3", "B4", "B5", "B10"]);
});

test("one list per series; none for a book that is alone, unnumbered or not a main book", () => {
  const db = createTestDb();
  const [a, b] = [saga(db, "A"), saga(db, "B")];
  const x = add(db, a, "X", 1);
  const alone = add(db, b, "Alone", 1);
  expect(seriesNeighbours(db, alone)).toEqual([]);
  add(db, a, "Y", 2);
  db.insert(seriesWork).values({ seriesId: b, workId: x, position: 2 }).run();
  expect(seriesNeighbours(db, x).map((l) => l.name)).toEqual(["A", "B"]);
  expect(seriesNeighbours(db, add(db, a, "No Number", null))).toEqual([]);
  expect(seriesNeighbours(db, add(db, a, "Story", 1.5, "stories"))).toEqual([]);
});
