import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, importBatch, importItem, jobRun, libraryEntry } from "../app/db/schema";
import { processBatch } from "../app/lib/import.server";
import {
  addScannedBooks, createBatchFromPhoto, finishScan, recordVisionUsage, scanBatch, scanCost, totalVisionSpend,
  waitingScans,
} from "../app/lib/scan.server";
import type { MetadataProvider, WorkCandidate } from "../app/providers/types";
import { PRICES } from "../app/lib/vision-pricing";

beforeEach(() => {
  process.env.SCANS_DIR = mkdtempSync(join(tmpdir(), "scans-"));
});
afterEach(() => {
  delete process.env.SCANS_DIR;
});

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const image = { bytes: jpeg, width: 2576, height: 1932 };

const dune: WorkCandidate = {
  provider: "fake", externalId: "S-DUNE", title: "Dune", authors: ["Frank Herbert"], isbns: [],
};
const provider: MetadataProvider = {
  name: "fake",
  async searchWorks({ title }) { return title === "Dune" ? [dune] : []; },
  async lookupByIsbn() { return null; },
};

test("createBatchFromPhoto stores the image and one item per book", () => {
  const db = createTestDb();
  const { batchId, bookCount } = createBatchFromPhoto(db, [
    { title: "Dune", authors: ["Frank Herbert"] },
    { title: "Jhereg", authors: ["Steven Brust"] },
  ], image);

  expect(bookCount).toBe(2);
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  expect(batch.source).toBe("photo");
  expect(batch.imageWidth).toBe(2576);
  expect(batch.imageHeight).toBe(1932);
  // Filename derives from the batch id, never from anything the user supplied.
  expect(batch.imagePath).toBe(join(process.env.SCANS_DIR!, `${batchId}.jpg`));
  expect(readFileSync(batch.imagePath!)).toEqual(jpeg);

  const items = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(items).toHaveLength(2);
  expect(JSON.parse(items[0].raw)).toEqual({ title: "Dune", authors: ["Frank Herbert"] });
});

test("createBatchFromPhoto refuses an empty extraction", () => {
  const db = createTestDb();
  expect(() => createBatchFromPhoto(db, [], image)).toThrow(/no books/);
  expect(db.select().from(importBatch).all()).toHaveLength(0);
});

test("recordVisionUsage stores the price snapshot alongside the tokens", () => {
  const db = createTestDb();
  recordVisionUsage(db, { model: "claude-opus-5-6", inputTokens: 4784, outputTokens: 1102 }, 14);
  const [run] = db.select().from(jobRun).all();
  expect(run.type).toBe("vision_scan");
  expect(run.status).toBe("done");
  expect(JSON.parse(run.summary!)).toEqual({
    model: "claude-opus-5-6",
    inputTokens: 4784,
    outputTokens: 1102,
    inputPricePerMTok: 4,
    outputPricePerMTok: 20,
    books: 14,
  });
});

test("totalVisionSpend sums using each run's own recorded prices", () => {
  const db = createTestDb();
  recordVisionUsage(db, { model: "claude-opus-5-6", inputTokens: 1_000_000, outputTokens: 0 }, 1);
  recordVisionUsage(db, { model: "claude-haiku-5-5", inputTokens: 1_000_000, outputTokens: 0 }, 1);

  // Mutate the live price table after recording, so a buggy implementation that priced
  // from PRICES instead of the row's own snapshot would be caught: it would blend in
  // these new rates instead of returning the total at the recorded rates.
  const originalOpus = PRICES["claude-opus-5-6"];
  const originalHaiku = PRICES["claude-haiku-5-5"];
  try {
    PRICES["claude-opus-5-6"] = { input: 999, output: 999 };
    PRICES["claude-haiku-5-5"] = { input: 999, output: 999 };

    const total = totalVisionSpend(db);
    expect(total.scans).toBe(2);
    expect(total.usd).toBeCloseTo(4.1, 10); // $4 at Opus rates + $0.10 at Haiku rates, unaffected by the mutation
    expect(total.since).not.toBeNull();
  } finally {
    PRICES["claude-opus-5-6"] = originalOpus;
    PRICES["claude-haiku-5-5"] = originalHaiku;
  }
});

test("recordVisionUsage stores an off-allowlist served model honestly, with no price snapshot", () => {
  const db = createTestDb();
  recordVisionUsage(db, { servedBy: "claude-opus-4-1", inputTokens: 500, outputTokens: 90 }, 3);
  const [run] = db.select().from(jobRun).all();
  expect(JSON.parse(run.summary!)).toEqual({
    model: "claude-opus-4-1",
    inputTokens: 500,
    outputTokens: 90,
    books: 3,
  });
});

test("totalVisionSpend skips a run served by an off-allowlist model without corrupting the total", () => {
  const db = createTestDb();
  recordVisionUsage(db, { model: "claude-opus-5-6", inputTokens: 1_000_000, outputTokens: 0 }, 1);
  // A server-side fallback that landed on a model outside PRICES: recordVisionUsage stores
  // it with model set from servedBy and no price fields, so this exercises the same
  // structural-incompleteness guard as the "{}" case above, via the real recording path.
  recordVisionUsage(db, { servedBy: "claude-opus-4-1", inputTokens: 1_000_000, outputTokens: 1_000_000 }, 1);
  recordVisionUsage(db, { model: "claude-haiku-5-5", inputTokens: 1_000_000, outputTokens: 0 }, 1);

  const total = totalVisionSpend(db);
  expect(total.scans).toBe(2); // the off-allowlist run is skipped, not counted
  expect(Number.isFinite(total.usd)).toBe(true);
  expect(total.usd).toBeCloseTo(4.1, 10); // $4 at Opus rates + $0.10 at Haiku rates only
});

test("totalVisionSpend ignores an unparseable summary rather than throwing", () => {
  const db = createTestDb();
  recordVisionUsage(db, { model: "claude-opus-5-6", inputTokens: 1_000_000, outputTokens: 0 }, 1);
  db.insert(jobRun).values({ type: "vision_scan", status: "done", summary: "{not json" }).run();
  const total = totalVisionSpend(db);
  expect(total.scans).toBe(1);
  expect(total.usd).toBeCloseTo(4, 10);
});

test("totalVisionSpend ignores a structurally incomplete summary rather than emitting NaN", () => {
  const db = createTestDb();
  recordVisionUsage(db, { model: "claude-opus-5-6", inputTokens: 1_000_000, outputTokens: 0 }, 1);
  db.insert(jobRun).values({ type: "vision_scan", status: "done", summary: "{}" }).run();
  const total = totalVisionSpend(db);
  expect(total.scans).toBe(1);
  expect(Number.isFinite(total.usd)).toBe(true);
  expect(total.usd).toBeCloseTo(4, 10);
});

test("totalVisionSpend is zero on a fresh database", () => {
  const db = createTestDb();
  expect(totalVisionSpend(db)).toEqual({ usd: 0, scans: 0, since: null });
});

test("scanBatch returns the batch with its items and parsed extraction", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  await processBatch(db, batchId, [provider]);

  const out = scanBatch(db, batchId)!;
  expect(out.batch.imageWidth).toBe(2576);
  expect(out.items).toHaveLength(1);
  expect(out.items[0].book).toEqual({ title: "Dune", authors: ["Frank Herbert"] });
  expect(out.items[0].candidates).toEqual([{ ...dune, existing: null }]);
});

test("scanBatch returns null for an unknown batch", () => {
  const db = createTestDb();
  expect(scanBatch(db, 999999)).toBeNull();
});

test("addScannedBooks applies the per-book status and records a vision event", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  await processBatch(db, batchId, [provider]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();

  const added = addScannedBooks(db, batchId, [
    { itemId: item.id, candidateIndex: 0, status: "want_to_read" },
  ]);

  expect(added).toBe(1);
  const [entry] = db.select().from(libraryEntry).all();
  expect(entry.status).toBe("want_to_read");
  const [ev] = db.select().from(consumptionEvent).all();
  expect(ev.source).toBe("vision");
});

test("addScannedBooks is a no-op on a replayed submission — no duplicate history", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  await processBatch(db, batchId, [provider]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  const choices = [{ itemId: item.id, candidateIndex: 0, status: "want_to_read" }];

  const first = addScannedBooks(db, batchId, choices);
  const second = addScannedBooks(db, batchId, choices);

  expect(first).toBe(1);
  expect(second).toBe(0);
  expect(db.select().from(libraryEntry).all()).toHaveLength(1);
  expect(db.select().from(consumptionEvent).all()).toHaveLength(1);
});

test("addScannedBooks rejects an item from another batch and writes nothing", async () => {
  const db = createTestDb();
  const mine = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  const theirs = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  await processBatch(db, theirs.batchId, [provider]);
  const [foreign] = db.select().from(importItem).where(eq(importItem.batchId, theirs.batchId)).all();

  expect(() => addScannedBooks(db, mine.batchId, [
    { itemId: foreign.id, candidateIndex: 0, status: "read" },
  ])).toThrow(/batch/);
  expect(db.select().from(libraryEntry).all()).toHaveLength(0);
});

test("addScannedBooks rejects a bad status and a bad candidate index", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  await processBatch(db, batchId, [provider]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();

  expect(() => addScannedBooks(db, batchId, [
    { itemId: item.id, candidateIndex: 0, status: "on_the_shelf" },
  ])).toThrow(/status/);
  expect(() => addScannedBooks(db, batchId, [
    { itemId: item.id, candidateIndex: 7, status: "read" },
  ])).toThrow(/candidate/);
  expect(db.select().from(libraryEntry).all()).toHaveLength(0);
});

test("addScannedBooks rolls back an earlier valid choice when a later one is rejected", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(db, [
    { title: "Dune", authors: ["Frank Herbert"] },
    { title: "Jhereg", authors: ["Steven Brust"] },
  ], image);
  await processBatch(db, batchId, [provider]);
  const items = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  const [good, bad] = items;

  expect(() => addScannedBooks(db, batchId, [
    { itemId: good.id, candidateIndex: 0, status: "want_to_read" },
    { itemId: bad.id, candidateIndex: 7, status: "read" },
  ])).toThrow(/candidate/);

  expect(db.select().from(libraryEntry).all()).toHaveLength(0);
  expect(db.select().from(consumptionEvent).all()).toHaveLength(0);
});

test("scanBatch flags a candidate already in the library", async () => {
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = createTestDb();

  const owned: WorkCandidate = {
    provider: "openlibrary", externalId: "OL7W", title: "Piranesi",
    authors: ["Susanna Clarke"], isbns: [],
  };
  const { workId } = ingestCandidate(db, owned);
  upsertLibraryEntry(db, workId, { status: "read" });

  const { batchId } = createBatchFromPhoto(
    db,
    [{ title: "Piranesi", authors: ["Susanna Clarke"] }, { title: "Unowned", authors: [] }],
    { bytes: jpeg, width: 100, height: 100 },
  );
  const [a, b] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({ status: "needs_review", candidates: JSON.stringify([owned]) })
    .where(eq(importItem.id, a.id)).run();
  db.update(importItem).set({
    status: "needs_review",
    candidates: JSON.stringify([{ ...owned, externalId: "OL8W", title: "Unowned" }]),
  }).where(eq(importItem.id, b.id)).run();

  const found = scanBatch(db, batchId)!;
  expect(found.items[0].candidates[0].existing).toEqual({ workId, status: "read" });
  expect(found.items[1].candidates[0].existing).toBeNull();
});

test("scanBatch reads the library's titles once, however many candidates, and still tells two works apart", async () => {
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = createTestDb();
  const fog: WorkCandidate = { provider: "openlibrary", externalId: "OL70W", title: "Fog", authors: ["Ada Quill"], isbns: [] };
  const ferry: WorkCandidate = { ...fog, externalId: "OL71W", title: "Night Ferry" };
  const [fogId, ferryId] = [fog, ferry].map((c) => {
    const { workId } = ingestCandidate(db, c);
    upsertLibraryEntry(db, workId, { status: "read" });
    return workId;
  });
  // Another source's ids, so only title and author can match.
  const elsewhere = (c: WorkCandidate): WorkCandidate => ({ ...c, provider: "googlebooks", externalId: `GB-${c.externalId}` });
  const { batchId } = createBatchFromPhoto(db, [{ title: "Fog", authors: [] }, { title: "Night Ferry", authors: [] }], { bytes: jpeg, width: 100, height: 100 });
  const items = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  // Same title and author under another id from a source whose ids name works: a different book.
  const sets = [[elsewhere(fog), { ...fog, externalId: "OL99W" }], [elsewhere(ferry), { ...ferry, title: "Salt Roads", externalId: "OL98W" }]];
  items.forEach((i, n) => db.update(importItem).set({ status: "needs_review", candidates: JSON.stringify(sets[n]) }).where(eq(importItem.id, i.id)).run());

  const prepare = db.$client.prepare.bind(db.$client);
  let reads = 0;
  db.$client.prepare = ((sql: string) => {
    if (/FROM work w\s+LEFT JOIN work_creator/.test(sql)) reads++;
    return prepare(sql);
  }) as typeof db.$client.prepare;
  const found = scanBatch(db, batchId)!;
  expect(found.items.map((i) => i.candidates.map((c) => c.existing?.workId ?? null))).toEqual([[fogId, null], [ferryId, null]]);
  expect(reads).toBe(1);
});

test("scanBatch reports a work with no library entry as not owned", async () => {
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const db = createTestDb();

  const candidate: WorkCandidate = {
    provider: "openlibrary", externalId: "OL9W", title: "Known But Unowned",
    authors: ["Someone"], isbns: [],
  };
  ingestCandidate(db, candidate); // a work exists; no library entry does

  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Known But Unowned", authors: ["Someone"] }],
    { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({ status: "needs_review", candidates: JSON.stringify([candidate]) })
    .where(eq(importItem.id, item.id)).run();

  expect(scanBatch(db, batchId)!.items[0].candidates[0].existing).toBeNull();
});

test("scanBatch reports the work an added item became", async () => {
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const db = createTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "openlibrary", externalId: "OL-ADDED", title: "Added Already",
    authors: [], isbns: [],
  });

  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Added Already", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(scanBatch(db, batchId)!.items[0].workId).toBeNull();

  db.update(importItem).set({ status: "resolved", workId })
    .where(eq(importItem.id, item.id)).run();
  expect(scanBatch(db, batchId)!.items[0].workId).toBe(workId);
});

test("scanBatch carries the unavailable providers of a requeued item", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({ unavailableProviders: JSON.stringify(["openlibrary"]) })
    .where(eq(importItem.id, item.id)).run();

  expect(scanBatch(db, batchId)!.items[0].unavailable).toEqual(["openlibrary"]);
});

test("scanBatch tolerates unparseable unavailable providers", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({ unavailableProviders: "{not json" })
    .where(eq(importItem.id, item.id)).run();

  expect(scanBatch(db, batchId)!.items[0].unavailable).toEqual([]);
});

test("scanCost prices the run recorded against a batch", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  recordVisionUsage(
    db,
    { model: "claude-sonnet-5-6", inputTokens: 4784, outputTokens: 900 },
    1,
    batchId,
  );

  const prices = PRICES["claude-sonnet-5-6"];
  const expected = (4784 / 1e6) * prices.input + (900 / 1e6) * prices.output;
  expect(scanCost(db, batchId)).toBeCloseTo(expected, 10);
  expect(totalVisionSpend(db).usd).toBeCloseTo(expected, 10);
});

test("scanCost is null for a batch with no recorded run", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  expect(scanCost(db, batchId)).toBeNull();
});

test("a scan recorded without a batch still counts toward the total", async () => {
  const db = createTestDb();
  recordVisionUsage(db, { model: "claude-haiku-5-5", inputTokens: 1600, outputTokens: 400 }, 0);
  expect(totalVisionSpend(db).scans).toBe(1);
  expect(scanCost(db, 999)).toBeNull();
});

test("scanCost ignores a run whose served model has no price", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  recordVisionUsage(
    db,
    { servedBy: "claude-something-unpriced", inputTokens: 1000, outputTokens: 100 },
    1,
    batchId,
  );
  expect(scanCost(db, batchId)).toBeNull();
});

function waitingFixture(
  db: ReturnType<typeof createTestDb>,
  titles: string[],
  statuses: string[],
  source: "photo" | "sjpl" = "photo",
) {
  const [batch] = db.insert(importBatch).values({ source }).returning().all();
  titles.forEach((title, i) => {
    db.insert(importItem).values({
      batchId: batch.id, raw: JSON.stringify({ title, authors: [] }), status: statuses[i] as never,
    }).run();
  });
  return batch.id;
}

test("waitingScans omits a batch whose items are all added", () => {
  const db = createTestDb();
  waitingFixture(db, ["A", "B"], ["resolved", "auto"]);
  expect(waitingScans(db)).toEqual([]);
});

test("waitingScans counts only open items and names only them", () => {
  const db = createTestDb();
  const id = waitingFixture(db, ["Added", "Left"], ["resolved", "unresolved"]);
  const [w] = waitingScans(db);
  expect(w).toMatchObject({ batchId: id, open: 1, titles: ["Left"] });
  expect(typeof w.createdAt).toBe("string");
});

test("waitingScans names at most three titles but counts them all", () => {
  const db = createTestDb();
  waitingFixture(db, ["A", "B", "C", "D"], ["pending", "needs_review", "unresolved", "pending"]);
  const [w] = waitingScans(db);
  expect(w.open).toBe(4);
  expect(w.titles).toEqual(["A", "B", "C"]);
});

test("waitingScans ignores sjpl batches and lists the newer photo batch first", () => {
  const db = createTestDb();
  const older = waitingFixture(db, ["Old"], ["needs_review"]);
  waitingFixture(db, ["Library"], ["needs_review"], "sjpl");
  const newer = waitingFixture(db, ["New"], ["needs_review"]);
  expect(waitingScans(db).map((w) => w.batchId)).toEqual([newer, older]);
});

test("finishScan sets open items aside, keeps added ones, and the batch stops waiting", () => {
  const db = createTestDb();
  const id = waitingFixture(db, ["A", "B", "C"], ["resolved", "needs_review", "unresolved"]);
  expect(finishScan(db, id)).toBe(2);
  const statuses = db.select().from(importItem).where(eq(importItem.batchId, id)).all()
    .map((i) => i.status);
  expect(statuses).toEqual(["resolved", "skipped", "skipped"]);
  expect(waitingScans(db)).toEqual([]);
});

test("finishScan on a batch with nothing open changes nothing", () => {
  const db = createTestDb();
  const id = waitingFixture(db, ["A", "S"], ["resolved", "skipped"]);
  expect(finishScan(db, id)).toBe(0);
});

test("finishScan refuses a batch that is not a photo batch", () => {
  const db = createTestDb();
  const id = waitingFixture(db, ["A"], ["needs_review"], "sjpl");
  expect(() => finishScan(db, id)).toThrow();
});
