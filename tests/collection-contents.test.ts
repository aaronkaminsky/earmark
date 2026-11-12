import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { collectionContent, work } from "../app/db/schema";
import { deleteWork, ingestCandidate, mergeWorks } from "../app/lib/catalog.server";
import { collectionContents, containedBookIds } from "../app/lib/collection-contents.server";

type Db = ReturnType<typeof createTestDb>;
const add = (db: Db, title: string) =>
  ingestCandidate(db, { provider: "t", externalId: title, title, authors: ["Box Author"], isbns: [] }).workId;
const tick = (db: Db, workId: number, ...books: string[]) => {
  for (const b of books) db.insert(collectionContent).values({ collectionWorkId: workId, hardcoverBookId: b, createdAt: "2026-01-01" }).run();
};
const rows = (db: Db, workId: number) =>
  db.select().from(collectionContent).where(eq(collectionContent.collectionWorkId, workId)).all();

test("collectionContents returns each requested collection's ticks, sorted", () => {
  const db = createTestDb();
  const w1 = add(db, "Box One");
  const w2 = add(db, "Box Two");
  tick(db, w1, "HB9", "HB2");
  tick(db, w2, "HB5");
  expect(rows(db, w2)).toHaveLength(1);
  expect(collectionContents(db, [w1])).toEqual({ [w1]: ["HB2", "HB9"] });
});

test("mergeWorks moves the source's ticks to the target, ignoring duplicates", () => {
  const db = createTestDb();
  const target = add(db, "Box Target");
  const source = add(db, "Box Source");
  tick(db, target, "HB1");
  tick(db, source, "HB2", "HB1");
  expect(rows(db, source)).toHaveLength(2);
  mergeWorks(db, target, source);
  expect(collectionContents(db, [target])).toEqual({ [target]: ["HB1", "HB2"] });
  expect(rows(db, source)).toHaveLength(0);
});

test("deleteWork removes the work's ticks and leaves others", () => {
  const db = createTestDb();
  const w1 = add(db, "Box One");
  const w2 = add(db, "Box Two");
  tick(db, w1, "HB1");
  tick(db, w2, "HB2");
  expect(db.select().from(collectionContent).all()).toHaveLength(2);
  deleteWork(db, w1);
  expect(db.select().from(collectionContent).all().map((r) => [r.collectionWorkId, r.hardcoverBookId])).toEqual([[w2, "HB2"]]);
});

test("containedBookIds lists every ticked book", () => {
  const db = createTestDb();
  const w1 = add(db, "Box One");
  const w2 = add(db, "Box Two");
  db.update(work).set({ treatAsCollection: true }).run();
  expect(containedBookIds(db)).toEqual(new Set());
  tick(db, w1, "HB1");
  tick(db, w2, "HB2");
  expect(containedBookIds(db)).toEqual(new Set(["HB1", "HB2"]));
});

test("containedBookIds ignores ticks of a work that is not (or no longer) flagged as a collection", () => {
  const db = createTestDb();
  const on = add(db, "Box On");
  const off = add(db, "Box Off");
  tick(db, on, "HB1");
  tick(db, off, "HB2");
  db.update(work).set({ treatAsCollection: true }).where(eq(work.id, on)).run();
  expect(containedBookIds(db)).toEqual(new Set(["HB1"]));
  db.update(work).set({ treatAsCollection: false }).where(eq(work.id, on)).run();
  expect(containedBookIds(db)).toEqual(new Set());
});
