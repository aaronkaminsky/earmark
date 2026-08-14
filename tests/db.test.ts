import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { work, edition, libraryEntry, follow, release, series, seriesMergeUndo } from "../app/db/schema";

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

test("follow.lastCheckedAt and release.rawData round-trip", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "S" }).run();
  const [s] = db.select().from(series).all();
  const [f] = db.insert(follow)
    .values({ targetType: "series", targetId: s.id, lastCheckedAt: "2026-07-16T00:00:00.000Z" })
    .returning().all();
  db.insert(release)
    .values({ followId: f.id, title: "T", provider: "p", providerRef: "r", rawData: "{\"title\":\"T\"}" })
    .run();
  expect(db.select().from(follow).all()[0].lastCheckedAt).toBe("2026-07-16T00:00:00.000Z");
  expect(db.select().from(release).all()[0].rawData).toBe("{\"title\":\"T\"}");
});

test("seriesMergeUndo round-trips all fields", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Target" }).run();
  const [t] = db.select().from(series).all();
  const [row] = db.insert(seriesMergeUndo).values({
    sourceName: "Source", sourceMediaType: "book", targetSeriesId: t.id,
    movedWorkIds: "[]", repointedFollowId: 7, deletedFollowStatus: null,
    deletedFollowLastCheckedAt: null, movedReleaseIds: null,
  }).returning().all();
  expect(row.sourceName).toBe("Source");
  expect(row.repointedFollowId).toBe(7);
  expect(row.deletedFollowStatus).toBeNull();
});

test("import_batch carries optional scan image metadata", () => {
  const db = createTestDb();
  const cols = db.$client.prepare("PRAGMA table_info(import_batch)").all() as { name: string }[];
  const names = cols.map((c) => c.name);
  expect(names).toContain("image_path");
  expect(names).toContain("image_width");
  expect(names).toContain("image_height");
});
