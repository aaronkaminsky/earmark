import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { importBatch, importItem, libraryEntry, consumptionEvent, jobRun, series, seriesWork } from "../app/db/schema";
import { createBatchFromJsonl, processBatch, resolveItemWithCandidate, retryItem, skipItem } from "../app/lib/import.server";
import type { MetadataProvider, WorkCandidate } from "../app/providers/types";
import { eq } from "drizzle-orm";

const jsonl = readFileSync("tests/fixtures/sjpl-sample.jsonl", "utf8");

const incrementalists: WorkCandidate = {
  provider: "fake", externalId: "W-INC", title: "The Incrementalists",
  authors: ["Steven Brust"], isbns: ["9780765334220"],
};
const dune: WorkCandidate = {
  provider: "fake", externalId: "W-DUNE", title: "Dune", authors: ["Frank Herbert"], isbns: [],
};

const provider: MetadataProvider = {
  name: "fake",
  lookupByIsbn: async (isbn) => (isbn === "9780765334220" || isbn === "0765334224" ? incrementalists : null),
  searchWorks: async ({ title }) => (title === "Dune" ? [dune] : []),
};

test("createBatchFromJsonl stages every line", () => {
  const db = createTestDb();
  const { batchId, itemCount } = createBatchFromJsonl(db, jsonl);
  expect(itemCount).toBe(3);
  expect(db.select().from(importItem).where(eq(importItem.batchId, batchId)).all()).toHaveLength(3);
});

test("processBatch resolves, creates entries+events, is idempotent", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromJsonl(db, jsonl);
  const stats = await processBatch(db, batchId, [provider]);
  expect(stats).toEqual({ auto: 2, duplicate: 0, needsReview: 0, unresolved: 1 });
  expect(db.select().from(libraryEntry).all()).toHaveLength(2);
  expect(db.select().from(consumptionEvent).all()).toHaveLength(2);
  expect(db.select().from(jobRun).all()[0]).toMatchObject({ type: "import", status: "done" });

  const again = await processBatch(db, batchId, [provider]);
  expect(again).toEqual({ auto: 0, duplicate: 0, needsReview: 0, unresolved: 0 });
  expect(db.select().from(libraryEntry).all()).toHaveLength(2);
});

test("re-borrow becomes duplicate with extra event", async () => {
  const db = createTestDb();
  const line = jsonl.split("\n")[0];
  const first = createBatchFromJsonl(db, line);
  await processBatch(db, first.batchId, [provider]);
  const second = createBatchFromJsonl(db, line);
  const stats = await processBatch(db, second.batchId, [provider]);
  expect(stats.duplicate).toBe(1);
  expect(db.select().from(libraryEntry).all()).toHaveLength(1);
  expect(db.select().from(consumptionEvent).all()).toHaveLength(2);
});

test("processBatch isolates a per-item error instead of throwing", async () => {
  const db = createTestDb();
  const badLine =
    '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}\nnot json at all';
  const { batchId } = createBatchFromJsonl(db, badLine);
  const items = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  const bad = items.find((i) => i.status === "unresolved")!;
  expect(bad.error).toBe("invalid json");
  retryItem(db, bad.id);
  expect(db.select().from(importItem).where(eq(importItem.id, bad.id)).all()[0].status).toBe("pending");

  const stats = await processBatch(db, batchId, [provider]);
  expect(stats).toEqual({ auto: 1, duplicate: 0, needsReview: 0, unresolved: 1 });

  const badAfter = db.select().from(importItem).where(eq(importItem.id, bad.id)).all()[0];
  expect(badAfter.status).toBe("unresolved");
  expect(badAfter.error).not.toBeNull();

  expect(db.select().from(importBatch).where(eq(importBatch.id, batchId)).all()[0].status).toBe("done");
  expect(db.select().from(jobRun).all()[0]).toMatchObject({ type: "import", status: "done" });
});

test("review actions: resolve with candidate, skip", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromJsonl(db, jsonl);
  await processBatch(db, batchId, [provider]);
  const [unresolved] = db.select().from(importItem).where(eq(importItem.status, "unresolved")).all();
  resolveItemWithCandidate(db, unresolved.id, dune);
  expect(db.select().from(importItem).where(eq(importItem.id, unresolved.id)).all()[0].status).toBe("resolved");
  const fresh = createBatchFromJsonl(db, jsonl.split("\n")[2]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, fresh.batchId)).all();
  skipItem(db, item.id);
  expect(db.select().from(importItem).where(eq(importItem.id, item.id)).all()[0].status).toBe("skipped");
});

test("processBatch stamps source_ordinal from record_num", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromJsonl(
    db,
    '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[],"record_num":42}',
  );
  await processBatch(db, batchId, [provider]);
  const [ev] = db.select().from(consumptionEvent).all();
  expect(ev.sourceOrdinal).toBe(42);
});

test("resolveItemWithCandidate merges series parsed from the item's raw record", async () => {
  const db = createTestDb();
  const raw = JSON.stringify({
    title: "Dune / Frank Herbert.",
    authors: ["Herbert, Frank."],
    isbns: [],
    series: ["Dune chronicles ; bk. 1."],
  });
  const { batchId } = createBatchFromJsonl(db, raw);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  resolveItemWithCandidate(db, item.id, dune);
  const workId = db.select().from(importItem).where(eq(importItem.id, item.id)).all()[0].workId!;
  const [s] = db.select().from(series).where(eq(series.name, "Dune chronicles")).all();
  expect(s).toBeDefined();
  const [sw] = db.select().from(seriesWork)
    .where(eq(seriesWork.workId, workId)).all();
  expect(sw).toMatchObject({ seriesId: s.id, position: 1 });
});
