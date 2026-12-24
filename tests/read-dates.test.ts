import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import { createTestDb, type Db } from "../app/db/client.server";
import { consumptionEvent, libraryEntry, series, seriesWork, work } from "../app/db/schema";
import { addConsumptionEvent, recordManualRead, upsertLibraryEntry } from "../app/lib/catalog.server";
import { localDay } from "../app/lib/read-date";
import { addReading, changeReading, readingsOf, removeReading, setStatus } from "../app/lib/read-dates.server";
import { seriesNeighbours } from "../app/lib/series-neighbours.server";
import { seriesProgress } from "../app/lib/series.server";

let db: Db;
beforeEach(() => { db = createTestDb(); });
const book = (title = "Book") => db.insert(work).values({ title }).returning().get().id;
const events = (id: number) => db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, id)).all();
const dates = (id: number) => readingsOf(db, id).map((r) => r.date);
const statusOf = (id: number) => db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).get()?.status;

test("finishing a book in the library records today; pressing Read again does not", () => {
  const id = book();
  setStatus(db, id, "in_progress");
  expect(events(id)).toEqual([]);
  setStatus(db, id, "read");
  setStatus(db, id, "read");
  expect(dates(id)).toEqual([localDay()]);
  expect(db.select().from(libraryEntry).get()).toMatchObject({ status: "read", statusOverridden: true });
});

test("a book that is added as read has no date", () => {
  const id = book();
  setStatus(db, id, "read");
  expect([statusOf(id), dates(id)]).toEqual(["read", []]);
  const other = book("Other");
  recordManualRead(db, other, "read");
  recordManualRead(db, other, "in_progress");
  expect(events(other).map((e) => [e.source, e.occurredAt])).toEqual([["manual", null]]);
});

test("undoing Finished takes today's reading back, and leaves older and imported ones", () => {
  const id = book();
  setStatus(db, id, "want_to_read");
  addConsumptionEvent(db, id, { source: "manual", occurredAt: "2020" });
  addConsumptionEvent(db, id, { source: "sjpl", occurredAt: localDay() });
  setStatus(db, id, "read");
  expect(dates(id)).toEqual(["2020", localDay(), localDay()]);
  setStatus(db, id, "in_progress");
  expect(events(id).map((e) => e.source)).toEqual(["manual", "sjpl"]);
  expect(dates(id)).toEqual(["2020", localDay()]);
});

test("undoing Finished on a book with an undated import gives that import back, undated", () => {
  const id = book();
  setStatus(db, id, "want_to_read");
  addConsumptionEvent(db, id, { source: "sjpl" });
  setStatus(db, id, "read");
  expect(dates(id)).toEqual([localDay()]);
  setStatus(db, id, "want_to_read");
  expect(events(id).map((e) => [e.source, e.occurredAt])).toEqual([["sjpl", null]]);
});

test("the first date fills in an undated reading; later ones are added", () => {
  const id = book();
  addConsumptionEvent(db, id, { source: "sjpl", sourceOrdinal: 4 });
  addReading(db, id, "2019");
  expect(events(id)).toHaveLength(1);
  expect(events(id)[0]).toMatchObject({ source: "sjpl", occurredAt: "2019", sourceOrdinal: 4 });
  addReading(db, id, "2024-03");
  expect(dates(id)).toEqual(["2019", "2024-03"]);
});

test("a reading can be changed or removed; an imported one is only undated", () => {
  const id = book();
  addConsumptionEvent(db, id, { source: "sjpl", occurredAt: "2018-01-01" });
  addConsumptionEvent(db, id, { source: "manual", occurredAt: "2021-01-01" });
  const [imported, manual] = readingsOf(db, id);
  expect(changeReading(db, id, manual.id, "2022")).toBe(true);
  expect(dates(id)).toEqual(["2018-01-01", "2022"]);
  expect(removeReading(db, id, manual.id)).toBe(true);
  expect(removeReading(db, id, imported.id)).toBe(true);
  expect(events(id).map((e) => [e.source, e.occurredAt])).toEqual([["sjpl", null]]);
});

test("a reading of another book is refused", () => {
  const [id, other] = [book(), book("Other")];
  addConsumptionEvent(db, other, { source: "manual", occurredAt: "2021" });
  const [theirs] = readingsOf(db, other);
  expect([changeReading(db, id, theirs.id, "2022"), removeReading(db, id, theirs.id)]).toEqual([false, false]);
  expect(dates(other)).toEqual(["2021"]);
});

function unnumbered(...titles: string[]) {
  const s = db.insert(series).values({ name: "S" }).returning().get().id;
  const ids = titles.map((t) => book(t));
  for (const workId of ids) db.insert(seriesWork).values({ seriesId: s, workId }).run();
  return { s, ids };
}

test("a book just added as read is the latest in its series, though it has no date", () => {
  const { s, ids: [a, b] } = unnumbered("A", "B");
  for (const id of [a, b]) upsertLibraryEntry(db, id, { status: "read" });
  addConsumptionEvent(db, b, { source: "manual", occurredAt: "2024-03" });
  recordManualRead(db, a, "read");
  expect(seriesProgress(db, s).lastReadWorkId).toBe(a);
  // Saying it was long ago puts it back in its place.
  addReading(db, a, "2010");
  expect(seriesProgress(db, s).lastReadWorkId).toBe(b);
});

test("a book finished today comes after one added as read the same day", () => {
  const { s, ids: [a, b] } = unnumbered("A", "B");
  upsertLibraryEntry(db, a, { status: "want_to_read" });
  setStatus(db, a, "read");
  upsertLibraryEntry(db, b, { status: "read" });
  recordManualRead(db, b, "read");
  expect(seriesProgress(db, s).lastReadWorkId).toBe(a);
});

test("neighbours carry a day, never a timestamp", () => {
  const s = db.insert(series).values({ name: "S" }).returning().get().id;
  const ids = ["A", "B"].map((t) => book(t));
  ids.forEach((workId, i) => db.insert(seriesWork).values({ seriesId: s, workId, position: i + 1 }).run());
  const evening = new Date(2026, 10, 30, 23, 30);
  addConsumptionEvent(db, ids[0], { source: "manual", occurredAt: evening.toISOString() });
  expect(seriesNeighbours(db, ids[1])[0].rows[0].readAt).toBe("2026-11-30");
});
