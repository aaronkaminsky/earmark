import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeAll, beforeEach, expect, test } from "vitest";
import type { WorkCandidate } from "../app/providers/types";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});
beforeEach(() => {
  process.env.SCANS_DIR = mkdtempSync(join(tmpdir(), "scans-"));
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function candidate(over: Partial<WorkCandidate> = {}): WorkCandidate {
  return {
    provider: "openlibrary", externalId: "OL1W", title: "Piranesi",
    authors: ["Susanna Clarke"], isbns: [], ...over,
  };
}

/** Builds a batch whose items cover every group the page renders. */
async function fixture() {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = getDb();

  const owned = candidate({ externalId: "OL-OWNED", title: "Owned Book" });
  const { workId } = ingestCandidate(db, owned);
  upsertLibraryEntry(db, workId, { status: "read" });

  const { batchId } = createBatchFromPhoto(db, [
    { title: "Ambiguous", authors: [] },
    { title: "Ready", authors: [] },
    { title: "Owned Book", authors: [] },
    { title: "Missing", authors: [] },
  ], { bytes: jpeg, width: 2576, height: 1932 });

  const items = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  const set = (id: number, values: Record<string, unknown>) =>
    db.update(importItem).set(values).where(eq(importItem.id, id)).run();

  set(items[0].id, {
    status: "needs_review",
    candidates: JSON.stringify([
      candidate({ externalId: "OL-A", title: "Ambiguous One" }),
      candidate({ externalId: "OL-B", title: "Ambiguous Two" }),
    ]),
  });
  set(items[1].id, {
    status: "needs_review",
    candidates: JSON.stringify([candidate({ externalId: "OL-R", title: "Ready" })]),
  });
  set(items[2].id, { status: "needs_review", candidates: JSON.stringify([owned]) });
  set(items[3].id, { status: "unresolved", error: "no match" });

  return { batchId, items, workId };
}

function groupOf(data: any, key: string) {
  return data.groups.find((g: any) => g.key === key)?.items ?? [];
}

test("groups every row by the decision it needs", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });

  expect(groupOf(data, "pick").map((i: any) => i.book.title)).toEqual(["Ambiguous"]);
  expect(groupOf(data, "ready").map((i: any) => i.book.title)).toEqual(["Ready"]);
  expect(groupOf(data, "owned").map((i: any) => i.book.title)).toEqual(["Owned Book"]);
  expect(groupOf(data, "no_match").map((i: any) => i.book.title)).toEqual(["Missing"]);
  expect(groupOf(data, "added")).toEqual([]);
});

test("an owned book reports the entry it already has", async () => {
  const { batchId, workId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });

  expect(groupOf(data, "owned")[0].candidates[0].existing).toEqual({ workId, status: "read" });
});

test("a multi-candidate row stays under pick even when one candidate is owned", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  const db = getDb();

  const owned = candidate({ externalId: "OL-DUP", title: "Owned Twice" });
  const { workId } = ingestCandidate(db, owned);
  upsertLibraryEntry(db, workId, { status: "read" });

  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Owned Twice", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({
    status: "needs_review",
    candidates: JSON.stringify([owned, candidate({ externalId: "OL-OTHER", title: "Other" })]),
  }).where(eq(importItem.id, item.id)).run();

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });

  expect(groupOf(data, "pick")).toHaveLength(1);
  expect(groupOf(data, "owned")).toHaveLength(0);
  expect(groupOf(data, "pick")[0].candidates[0].existing).not.toBeNull();
});

test("carries a valid status through and falls back on a bad one", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const good: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}?status=want_to_read`),
    params: { batchId: String(batchId) },
  });
  expect(good.status).toBe("want_to_read");

  const bad: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}?status=devoured`),
    params: { batchId: String(batchId) },
  });
  expect(bad.status).toBe("read");

  const absent: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(absent.status).toBe("read");
});

test("reports this scan's cost when one was recorded", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { recordVisionUsage } = await import("../app/lib/scan.server");
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  recordVisionUsage(
    getDb(), { model: "claude-sonnet-5-6", inputTokens: 4784, outputTokens: 900 }, 4, batchId,
  );

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.cost).toBeGreaterThan(0);
  expect(data.spend.scans).toBe(1);
});

test("cost is null, not zero, when no run named the batch", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.cost).toBeNull();
});

test("404s for an sjpl batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const [batch] = getDb().insert(importBatch).values({ source: "sjpl" }).returning().all();

  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest(`http://x/scan/${batch.id}`),
      params: { batchId: String(batch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("requires a session", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  let caught: any;
  try {
    await (loader as any)({
      request: new Request(`http://x/scan/${batchId}`),
      params: { batchId: String(batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(302);
});

function addForm(rows: { itemId: number; candidateIndex: number; status: string }[]) {
  const form = new FormData();
  form.set("intent", "add");
  for (const r of rows) {
    form.set(`include.${r.itemId}`, "on");
    form.set(`candidate.${r.itemId}`, String(r.candidateIndex));
    form.set(`status.${r.itemId}`, r.status);
  }
  return form;
}

test("add attaches only the checked rows, with their own statuses", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem, libraryEntry, work } = await import("../app/db/schema");
  const { batchId, items } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, {
      method: "POST",
      body: addForm([
        { itemId: items[0].id, candidateIndex: 1, status: "want_to_read" },
        { itemId: items[1].id, candidateIndex: 0, status: "read" },
      ]),
    }),
    params: { batchId: String(batchId) },
  });

  expect(res).toMatchObject({ added: 2 });

  const db = getDb();
  const rows = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(rows.find((r) => r.id === items[0].id)!.status).toBe("resolved");
  expect(rows.find((r) => r.id === items[1].id)!.status).toBe("resolved");
  expect(rows.find((r) => r.id === items[3].id)!.status).toBe("unresolved");

  const titles = db.select().from(work).all().map((w) => w.title);
  expect(titles).toContain("Ambiguous Two"); // candidateIndex 1, not 0
  const entries = db.select().from(libraryEntry).all();
  const ambiguous = db.select().from(work).all().find((w) => w.title === "Ambiguous Two")!;
  expect(entries.find((e) => e.workId === ambiguous.id)!.status).toBe("want_to_read");
});

test("added rows move to the added group", async () => {
  const { batchId, items } = await fixture();
  const { action, loader } = await import("../app/routes/_app.scan_.$batchId");

  await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, {
      method: "POST",
      body: addForm([{ itemId: items[1].id, candidateIndex: 0, status: "read" }]),
    }),
    params: { batchId: String(batchId) },
  });

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(groupOf(data, "added").map((i: any) => i.book.title)).toEqual(["Ready"]);
  expect(groupOf(data, "ready")).toEqual([]);
});

test("add with nothing checked reports it rather than throwing", async () => {
  const { batchId } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const form = new FormData();
  form.set("intent", "add");

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, { method: "POST", body: form }),
    params: { batchId: String(batchId) },
  });
  expect(res).toMatchObject({ error: expect.stringContaining("Nothing") });
});

test("add refuses an item belonging to another batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem, libraryEntry } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { batchId } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const db = getDb();

  const other = createBatchFromPhoto(
    db, [{ title: "Elsewhere", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [foreign] = db.select().from(importItem).where(eq(importItem.batchId, other.batchId)).all();
  db.update(importItem).set({
    status: "needs_review", candidates: JSON.stringify([candidate({ externalId: "OL-X" })]),
  }).where(eq(importItem.id, foreign.id)).run();

  const before = db.select().from(libraryEntry).all().length;

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, {
      method: "POST",
      body: addForm([{ itemId: foreign.id, candidateIndex: 0, status: "read" }]),
    }),
    params: { batchId: String(batchId) },
  });

  expect(res).toMatchObject({ error: expect.any(String) });
  expect(db.select().from(libraryEntry).all()).toHaveLength(before);
});

test("add refuses a status outside the allowlist and adds nothing", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { libraryEntry } = await import("../app/db/schema");
  const { batchId, items } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");

  const before = getDb().select().from(libraryEntry).all().length;

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, {
      method: "POST",
      body: addForm([
        { itemId: items[1].id, candidateIndex: 0, status: "read" },
        { itemId: items[2].id, candidateIndex: 0, status: "devoured" },
      ]),
    }),
    params: { batchId: String(batchId) },
  });

  expect(res).toMatchObject({ error: expect.any(String) });
  // addScannedBooks runs in one transaction: a bad row rolls the good one back too
  expect(getDb().select().from(libraryEntry).all()).toHaveLength(before);
});

test("retry refuses an item from another batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { batchId } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const db = getDb();

  const other = createBatchFromPhoto(
    db, [{ title: "Elsewhere", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [foreign] = db.select().from(importItem).where(eq(importItem.batchId, other.batchId)).all();
  db.update(importItem).set({ status: "unresolved" }).where(eq(importItem.id, foreign.id)).run();

  const form = new FormData();
  form.set("retryItemId", String(foreign.id));

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/scan/${batchId}`, { method: "POST", body: form }),
      params: { batchId: String(batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);

  const [after] = db.select().from(importItem).where(eq(importItem.id, foreign.id)).all();
  expect(after.status).toBe("unresolved");
});

test("retry requeues an item in this batch and reprocesses it", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { batchId, items } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const db = getDb();

  db.update(importItem).set({ unavailableProviders: JSON.stringify(["openlibrary"]) })
    .where(eq(importItem.id, items[3].id)).run();

  const form = new FormData();
  form.set("retryItemId", String(items[3].id));

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, { method: "POST", body: form }),
    params: { batchId: String(batchId) },
  });

  expect(res).toBeNull();
  // processBatch ran again: the item is no longer sitting on its stale outage record
  const [after] = db.select().from(importItem).where(eq(importItem.id, items[3].id)).all();
  expect(after.status).not.toBe("pending");
});

test("an unknown intent 400s", async () => {
  const { batchId } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const form = new FormData();
  form.set("intent", "delete-everything");

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/scan/${batchId}`, { method: "POST", body: form }),
      params: { batchId: String(batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("the action 404s on an sjpl batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { action } = await import("../app/routes/_app.scan_.$batchId");

  const [batch] = getDb().insert(importBatch).values({ source: "sjpl" }).returning().all();
  const form = new FormData();
  form.set("intent", "add");

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/scan/${batch.id}`, { method: "POST", body: form }),
      params: { batchId: String(batch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

function doneForm() {
  const form = new FormData();
  form.set("intent", "done");
  return form;
}

async function finish(batchId: number) {
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  return (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, { method: "POST", body: doneForm() }),
    params: { batchId: String(batchId) },
  });
}

test("done sets every open item aside and reports no open items", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const res: any = await finish(batchId);
  expect(res).not.toHaveProperty("error");

  const rows = getDb().select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(rows.map((r) => r.status)).toEqual(["skipped", "skipped", "skipped", "skipped"]);

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(groupOf(data, "set_aside")).toHaveLength(4);
  expect(data.groups.find((g: any) => g.key === "set_aside").label).toBe("Set aside");
  expect(data.open).toBe(0);
});

test("the loader counts open items before done", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.open).toBe(4);
});

test("a set-aside item with a candidate can still be added", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { batchId, items } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  await finish(batchId);

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, {
      method: "POST",
      body: addForm([{ itemId: items[1].id, candidateIndex: 0, status: "read" }]),
    }),
    params: { batchId: String(batchId) },
  });
  expect(res).toMatchObject({ added: 1 });
  const [row] = getDb().select().from(importItem).where(eq(importItem.id, items[1].id)).all();
  expect(row.status).toBe("resolved");
});

/** One scanned book, waiting to be looked up or already missed. */
async function scanned(title: string, authors: string[], status: "pending" | "unresolved" = "unresolved") {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const db = getDb();
  const { batchId } = createBatchFromPhoto(db, [{ title, authors }], { bytes: jpeg, width: 100, height: 100 });
  db.update(importItem).set({ status }).where(eq(importItem.batchId, batchId)).run();
  return { db, batchId };
}

async function shelve(title: string, authors: string[], mediaType: "book" | "movie" = "book") {
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { addBookByHand } = await import("../app/lib/catalog.server");
  const { workId } = addBookByHand(getDb(), { title, authors, year: null, isbn: null, status: "read", seriesId: null, position: null });
  getDb().update(work).set({ mediaType }).where(eq(work.id, workId)).run();
  return workId;
}

async function post(batchId: number, fields: Record<string, string>) {
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, { method: "POST", body: form }), params: { batchId: String(batchId) },
  });
}

async function load(batchId: number): Promise<any> {
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  return (loader as any)({ request: await authedRequest(`http://x/scan/${batchId}`), params: { batchId: String(batchId) } });
}

test("looking missed books up again finds one that is in the library though no source has it", async () => {
  const workId = await shelve("Vibe Testing", ["Gene Kimball", "Stevie Yegg"]);
  const { batchId } = await scanned("VIBE TESTING", ["Kimball"]);
  await post(batchId, { intent: "retry_missing" });
  const [row] = groupOf(await load(batchId), "owned");
  expect(row.candidates[0].existing).toEqual({ workId, status: "read" });
});

test("adding a book found in the library links to it, without a second copy or an outside id", async () => {
  const { externalId, importItem, work } = await import("../app/db/schema");
  const workId = await shelve("Owned By Hand", ["Ann Example"]);
  const { db, batchId } = await scanned("Owned By Hand", ["Ann Example"]);
  await post(batchId, { intent: "retry_missing" });
  const works = db.select().from(work).all().length;
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  await post(batchId, { intent: "add", [`include.${item.id}`]: "on", [`candidate.${item.id}`]: "0", [`status.${item.id}`]: "read" });
  expect(db.select().from(importItem).where(eq(importItem.id, item.id)).get()!.workId).toBe(workId);
  expect(db.select().from(work).all()).toHaveLength(works);
  expect(db.select().from(externalId).where(eq(externalId.entityId, workId)).all()).toEqual([]);
});

test("the library check needs an author, a book, the same volume, and only one answer", async () => {
  const { findOwnedByScan } = await import("../app/lib/catalog.server");
  const three = await shelve("Glory Days, Vol. 3", ["Nick Spence"]);
  await shelve("Filmed Thing", ["Some Director"], "movie");
  await shelve("Twin Title", ["Pat Twin"]);
  await shelve("Twin Title", ["Pat Twin"]);
  const { getDb } = await import("../app/db/client.server");
  const find = (title: string, ...authors: string[]) => findOwnedByScan(getDb(), { title, authors })?.externalId ?? null;
  expect(find("Glory Days 3", "Spence")).toBe(String(three));
  expect(find("Glory Days 4", "Spence")).toBeNull();
  expect(find("Glory Days 3")).toBeNull();
  expect(find("Glory Days 3", "Spencer")).toBeNull();
  expect(find("Filmed Thing", "Director")).toBeNull();
  expect(find("Twin Title", "Pat Twin")).toBeNull();
});

test("looking missed books up again leaves settled and set-aside rows alone", async () => {
  const { importItem } = await import("../app/db/schema");
  const { getDb } = await import("../app/db/client.server");
  const { batchId, items } = await fixture();
  getDb().update(importItem).set({ status: "skipped" }).where(eq(importItem.id, items[1].id)).run();
  await post(batchId, { intent: "retry_missing" });
  const after = getDb().select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(after.map((i) => i.status)).toEqual(["needs_review", "skipped", "needs_review", "unresolved"]);
});

test("the review page names statuses in words and still sends their codes", async () => {
  const { batchId, workId } = await fixture();
  const { getDb } = await import("../app/db/client.server");
  const { upsertLibraryEntry } = await import("../app/lib/catalog.server");
  upsertLibraryEntry(getDb(), workId, { status: "want_to_read" });
  const route = await import("../app/routes/_app.scan_.$batchId");
  const data = await (route.loader as any)({ request: await authedRequest(`http://x/scan/${batchId}`), params: { batchId: String(batchId) } });
  const Stub = createRoutesStub([{ id: "batch", path: "/scan/:batchId", Component: route.default as any, loader: () => data }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: [`/scan/${batchId}`], hydrationData: { loaderData: { batch: data } } }));
  expect(html).toContain("Already in your library — want to read");
  // A book you already have starts unticked; a new one starts ticked.
  const tick = (title: string) => html.match(new RegExp(`<input type="checkbox"[^>]*aria-label="Add ${title}"[^>]*>`))![0];
  expect(tick("Owned Book")).not.toContain("checked=");
  expect(tick("Ambiguous One")).toContain("checked=");
  const select = html.match(/<select[^>]*aria-label="Status for Ready"[\s\S]*?<\/select>/)![0];
  expect([...select.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]])).toEqual([
    ["read", "Read"], ["in_progress", "In progress"], ["want_to_read", "Want to read"], ["abandoned", "Abandoned"],
  ]);
});
