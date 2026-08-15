import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { importBatch, importItem, libraryEntry, consumptionEvent, jobRun, series, seriesWork } from "../app/db/schema";
import { createBatchFromJsonl, processBatch, resolveItemWithCandidate, retryItem, skipItem } from "../app/lib/import.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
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
  expect(stats).toEqual({ auto: 2, duplicate: 0, needsReview: 0, unresolved: 1, requeued: 0, degraded: 0 });
  expect(db.select().from(libraryEntry).all()).toHaveLength(2);
  expect(db.select().from(consumptionEvent).all()).toHaveLength(2);
  expect(db.select().from(jobRun).all()[0]).toMatchObject({ type: "import", status: "done" });

  const again = await processBatch(db, batchId, [provider]);
  expect(again).toEqual({ auto: 0, duplicate: 0, needsReview: 0, unresolved: 0, requeued: 0, degraded: 0 });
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
  expect(stats).toEqual({ auto: 1, duplicate: 0, needsReview: 0, unresolved: 1, requeued: 0, degraded: 0 });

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

/** Stages a photo batch the way Task 7's createBatchFromPhoto will. */
function stagePhotoBatch(db: ReturnType<typeof createTestDb>, books: { title: string; authors: string[] }[]) {
  const [batch] = db.insert(importBatch).values({ source: "photo" }).returning().all();
  for (const b of books) {
    db.insert(importItem).values({ batchId: batch.id, raw: JSON.stringify(b) }).run();
  }
  return batch.id;
}

test("a photo batch resolves without putting anything in the library", async () => {
  const db = createTestDb();
  const batchId = stagePhotoBatch(db, [{ title: "Dune", authors: ["Frank Herbert"] }]);
  const exact: WorkCandidate = {
    provider: "fake", externalId: "P-DUNE", title: "Dune", authors: ["Frank Herbert"], isbns: [],
  };
  const p: MetadataProvider = {
    name: "fake", async searchWorks() { return [exact]; }, async lookupByIsbn() { return null; },
  };

  const stats = await processBatch(db, batchId, [p]);

  // An exact match is recorded as a single pre-selected candidate, never as `auto`.
  expect(stats.auto).toBe(0);
  expect(stats.needsReview).toBe(1);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("needs_review");
  expect(JSON.parse(item.candidates!)).toEqual([exact]);
  expect(item.workId).toBeNull();
  expect(db.select().from(libraryEntry).all()).toHaveLength(0);
  expect(db.select().from(consumptionEvent).all()).toHaveLength(0);
});

test("a photo batch still reports an unresolvable book", async () => {
  const db = createTestDb();
  const batchId = stagePhotoBatch(db, [{ title: "A Book Nobody Stocks", authors: [] }]);
  const p: MetadataProvider = {
    name: "fake", async searchWorks() { return []; }, async lookupByIsbn() { return null; },
  };
  const stats = await processBatch(db, batchId, [p]);
  expect(stats.unresolved).toBe(1);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("unresolved");
});

test("an SJPL batch still attaches exact matches, unchanged", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromJsonl(db, jsonl);
  const stats = await processBatch(db, batchId, [provider]);
  expect(stats.auto).toBe(2);
  expect(db.select().from(libraryEntry).all()).toHaveLength(2);
  const [ev] = db.select().from(consumptionEvent).all();
  expect(ev.source).toBe("sjpl");
});

test("resolveItemWithCandidate honours an explicit source and library status", async () => {
  const db = createTestDb();
  const batchId = stagePhotoBatch(db, [{ title: "Jhereg", authors: ["Steven Brust"] }]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  const candidate: WorkCandidate = {
    provider: "fake", externalId: "P-JHEREG", title: "Jhereg", authors: ["Steven Brust"], isbns: [],
  };

  resolveItemWithCandidate(db, item.id, candidate, { source: "vision", libraryStatus: "want_to_read" });

  const [entry] = db.select().from(libraryEntry).all();
  expect(entry.status).toBe("want_to_read");
  const [ev] = db.select().from(consumptionEvent).all();
  expect(ev.source).toBe("vision");
});

function outageProvider(name = "googlebooks"): MetadataProvider {
  return {
    name,
    async searchWorks() { throw new ProviderUnavailableError(name, 30_000, `${name} cooling down`); },
    async lookupByIsbn() { throw new ProviderUnavailableError(name, 30_000, `${name} cooling down`); },
  };
}

test("an item blocked by an outage stays pending and is retried by a later run", async () => {
  const db = createTestDb();
  const line = '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);

  const first = await processBatch(db, batchId, [outageProvider()]);
  expect(first.requeued).toBe(1);
  expect(first.unresolved).toBe(0);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("pending");
  expect(JSON.parse(item.unavailableProviders!)).toEqual(["googlebooks"]);

  const second = await processBatch(db, batchId, [provider]);
  expect(second.auto).toBe(1);
  const [after] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(after.status).toBe("auto");
  expect(after.unavailableProviders).toBeNull();
});

test("a needs_review produced during an outage is kept and flagged", async () => {
  const db = createTestDb();
  const line = '{"title":"Dune / F. H.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);
  const nearMatch: MetadataProvider = {
    name: "openlibrary",
    async searchWorks() {
      return [{ provider: "openlibrary", externalId: "OL2", title: "Dune Messiah", authors: ["Frank Herbert"], isbns: [] }];
    },
    async lookupByIsbn() { return null; },
  };
  const stats = await processBatch(db, batchId, [outageProvider(), nearMatch]);
  expect(stats.needsReview).toBe(1);
  expect(stats.degraded).toBe(1);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("needs_review");
  expect(JSON.parse(item.unavailableProviders!)).toEqual(["googlebooks"]);
  expect(item.candidates).not.toBeNull();
});

test("an auto match during an outage is not flagged", async () => {
  const db = createTestDb();
  const line = '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);
  const stats = await processBatch(db, batchId, [outageProvider(), provider]);
  expect(stats.auto).toBe(1);
  expect(stats.degraded).toBe(0);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("auto");
  expect(item.unavailableProviders).toBeNull();
});

test("a genuine miss with no outage is still unresolved", async () => {
  const db = createTestDb();
  const line = '{"title":"Nothing Matches This.","authors":[],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);
  const stats = await processBatch(db, batchId, [provider]);
  expect(stats.unresolved).toBe(1);
  expect(stats.requeued).toBe(0);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("unresolved");
  expect(item.unavailableProviders).toBeNull();
});

test("retryItem clears the outage flag", async () => {
  const db = createTestDb();
  const line = '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);
  await processBatch(db, batchId, [outageProvider()]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  retryItem(db, item.id);
  const [after] = db.select().from(importItem).where(eq(importItem.id, item.id)).all();
  expect(after.status).toBe("pending");
  expect(after.unavailableProviders).toBeNull();
});

test("an item requeued by an outage that later errors ends unresolved with the flag cleared", async () => {
  const db = createTestDb();
  const line = '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);

  const first = await processBatch(db, batchId, [outageProvider()]);
  expect(first.requeued).toBe(1);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("pending");
  expect(item.unavailableProviders).not.toBeNull();

  // Corrupt raw so the next run's JSON.parse throws and lands in the outer catch,
  // while the item still carries the stale outage flag set by the requeue above.
  db.update(importItem).set({ raw: "not json" }).where(eq(importItem.id, item.id)).run();

  const second = await processBatch(db, batchId, [provider]);
  expect(second.unresolved).toBe(1);
  const [after] = db.select().from(importItem).where(eq(importItem.id, item.id)).all();
  expect(after.status).toBe("unresolved");
  expect(after.error).not.toBeNull();
  expect(after.unavailableProviders).toBeNull();
});

test("skipItem clears the outage flag on a flagged needs_review item", async () => {
  const db = createTestDb();
  const line = '{"title":"Dune / F. H.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);
  const nearMatch: MetadataProvider = {
    name: "openlibrary",
    async searchWorks() {
      return [{ provider: "openlibrary", externalId: "OL2", title: "Dune Messiah", authors: ["Frank Herbert"], isbns: [] }];
    },
    async lookupByIsbn() { return null; },
  };
  const stats = await processBatch(db, batchId, [outageProvider(), nearMatch]);
  expect(stats.needsReview).toBe(1);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("needs_review");
  expect(item.unavailableProviders).not.toBeNull();

  skipItem(db, item.id);
  const [after] = db.select().from(importItem).where(eq(importItem.id, item.id)).all();
  expect(after.status).toBe("skipped");
  expect(after.unavailableProviders).toBeNull();
});
