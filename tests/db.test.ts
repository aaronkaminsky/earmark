import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { work, edition, libraryEntry } from "../app/db/schema";

test("schema round-trips a work with edition and entry", () => {
  const db = createTestDb();
  const [w] = db.insert(work).values({ title: "The Incrementalists" }).returning().all();
  db.insert(edition).values({ workId: w.id, isbn13: "9780765334220", format: "print" }).run();
  db.insert(libraryEntry).values({ workId: w.id, status: "read" }).run();
  const rows = db.select().from(work).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].mediaType).toBe("book");
});

test("consumption_event has source_ordinal", () => {
  const db = createTestDb();
  const cols = db.$client.prepare("PRAGMA table_info(consumption_event)").all() as { name: string }[];
  expect(cols.map((c) => c.name)).toContain("source_ordinal");
});
