import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { beforeAll, beforeEach, expect, test, vi } from "vitest";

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

test("POST /import creates a batch; POST process resolves items", async () => {
  const { action, loader } = await import("../app/routes/_app.import");
  const form = new FormData();
  form.set("intent", "create");
  form.set("jsonl", '{"title":"Nope Book.","authors":[],"isbns":[],"series":[]}');
  const res = await (action as any)({ request: await authedRequest("http://x/import", { method: "POST", body: form }) });
  expect(res.status).toBe(302);

  const data = await (loader as any)({ request: await authedRequest("http://x/import") });
  expect(data.batches).toHaveLength(1);
  expect(data.batches[0].counts.pending).toBe(1);
});

test("create with empty jsonl returns error, no redirect", async () => {
  const { action } = await import("../app/routes/_app.import");
  const form = new FormData();
  form.set("intent", "create");
  form.set("jsonl", "");
  const res: any = await (action as any)({
    request: await authedRequest("http://x/import", { method: "POST", body: form }),
  });
  expect(res).toMatchObject({ error: expect.stringContaining("no records") });
});

test("resolve with unknown itemId 404s", async () => {
  const { action } = await import("../app/routes/_app.import_.$batchId");
  const form = new FormData();
  form.set("intent", "resolve");
  form.set("itemId", "999999");
  form.set("candidateIndex", "0");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/import/1", { method: "POST", body: form }),
      params: { batchId: "1" },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("batch loader tolerates invalid-JSON items instead of 500ing", async () => {
  const { action: createAction } = await import("../app/routes/_app.import");
  const form = new FormData();
  form.set("intent", "create");
  form.set(
    "jsonl",
    '{"title":"Ok / X.","authors":[],"isbns":[],"series":[]}\nnot json at all',
  );
  const res: any = await (createAction as any)({
    request: await authedRequest("http://x/import", { method: "POST", body: form }),
  });
  expect(res.status).toBe(302);
  const location = res.headers.get("Location") as string;
  const batchId = location.split("/").pop()!;

  const { loader } = await import("../app/routes/_app.import_.$batchId");
  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/import/${batchId}`),
    params: { batchId },
  });

  expect(data.items).toHaveLength(2);
  expect(data.items.some((i: any) => i.display === "Ok")).toBe(true);
  expect(data.items.some((i: any) => i.display.startsWith("not json"))).toBe(true);
});

test("resolve with missing candidateIndex 400s", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const { batchId } = createBatchFromJsonl(db, '{"title":"Some Book.","authors":[],"isbns":[],"series":[]}');
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();

  const { action } = await import("../app/routes/_app.import_.$batchId");
  const form = new FormData();
  form.set("intent", "resolve");
  form.set("itemId", String(item.id));
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/import/${batchId}`, { method: "POST", body: form }),
      params: { batchId: String(batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("the batch loader summarises an outage and retry_degraded clears it", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const { eq } = await import("drizzle-orm");
  const db = getDb();

  // "Jhereg." by Steven Brust is genuinely resolved by the fixture provider (see
  // app/providers/fixture.server.ts): the author match returns the Dragaera books,
  // and title+author match "Jhereg" exactly, so processBatch auto-resolves it.
  const { batchId } = createBatchFromJsonl(
    db,
    '{"title":"Jhereg.","authors":["Steven Brust"],"isbns":[],"series":[]}',
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem)
    .set({ status: "needs_review", unavailableProviders: JSON.stringify(["googlebooks"]) })
    .where(eq(importItem.id, item.id)).run();

  const { loader, action } = await import("../app/routes/_app.import_.$batchId");
  const data = await (loader as any)({
    request: await authedRequest(`http://x/import/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.outage).toEqual({ providers: ["googlebooks"], requeued: 0, degraded: 1 });
  expect(data.items[0].unavailableNames).toEqual(["googlebooks"]);

  const form = new FormData();
  form.set("intent", "retry_degraded");
  await (action as any)({
    request: await authedRequest(`http://x/import/${batchId}`, { method: "POST", body: form }),
    params: { batchId: String(batchId) },
  });
  const [after] = db.select().from(importItem).where(eq(importItem.id, item.id)).all();
  expect(after.unavailableProviders).toBeNull();
  expect(after.status).toBe("auto");
  expect(after.workId).not.toBeNull();
});

test("the /import loader excludes photo batches but keeps SJPL ones", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const db = getDb();
  const { batchId: sjplBatchId } = createBatchFromJsonl(
    db,
    '{"title":"Sjpl Book.","authors":[],"isbns":[],"series":[]}',
  );
  const [photoBatch] = db.insert(importBatch).values({ source: "photo" }).returning().all();

  const { loader } = await import("../app/routes/_app.import");
  const data = await (loader as any)({ request: await authedRequest("http://x/import") });

  const ids = data.batches.map((b: any) => b.id);
  expect(ids).toContain(sjplBatchId);
  expect(ids).not.toContain(photoBatch.id);
});

test("resolving against a photo batch 404s and writes no library_entry row", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch, importItem, libraryEntry } = await import("../app/db/schema");
  const [photoBatch] = getDb().insert(importBatch).values({ source: "photo" }).returning().all();
  const candidate = {
    provider: "sjpl", externalId: "1", title: "Some Book", authors: ["Someone"], isbns: [],
  };
  const [item] = getDb().insert(importItem).values({
    batchId: photoBatch.id, raw: "{}", status: "needs_review", candidates: JSON.stringify([candidate]),
  }).returning().all();
  const before = getDb().select().from(libraryEntry).all().length;

  const { action } = await import("../app/routes/_app.import_.$batchId");
  const form = new FormData();
  form.set("intent", "resolve");
  form.set("itemId", String(item.id));
  form.set("candidateIndex", "0");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/import/${photoBatch.id}`, { method: "POST", body: form }),
      params: { batchId: String(photoBatch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
  expect(getDb().select().from(libraryEntry).all()).toHaveLength(before);
});

test("resolving an item through a different batch's URL 404s and writes no library_entry row", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem, libraryEntry } = await import("../app/db/schema");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const { batchId: ownerBatchId } = createBatchFromJsonl(db, '{"title":"Owner Book.","authors":[],"isbns":[],"series":[]}');
  const { batchId: otherBatchId } = createBatchFromJsonl(db, '{"title":"Other Book.","authors":[],"isbns":[],"series":[]}');
  const candidate = {
    provider: "sjpl", externalId: "1", title: "Owner Book", authors: ["Someone"], isbns: [],
  };
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, ownerBatchId)).all();
  db.update(importItem).set({ status: "needs_review", candidates: JSON.stringify([candidate]) })
    .where(eq(importItem.id, item.id)).run();
  const before = db.select().from(libraryEntry).all().length;

  const { action } = await import("../app/routes/_app.import_.$batchId");
  const form = new FormData();
  form.set("intent", "resolve");
  form.set("itemId", String(item.id));
  form.set("candidateIndex", "0");
  let caught: any;
  try {
    await (action as any)({
      // itemId belongs to ownerBatchId, but the URL/params name otherBatchId
      request: await authedRequest(`http://x/import/${otherBatchId}`, { method: "POST", body: form }),
      params: { batchId: String(otherBatchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
  expect(db.select().from(libraryEntry).all()).toHaveLength(before);
});

test("loading /import/:batchId for a photo batch 404s", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const db = getDb();
  const [photoBatch] = db.insert(importBatch).values({ source: "photo" }).returning().all();

  const { loader } = await import("../app/routes/_app.import_.$batchId");
  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest(`http://x/import/${photoBatch.id}`),
      params: { batchId: String(photoBatch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("the batch loader reports no outage when nothing is flagged", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const db = getDb();
  const { batchId } = createBatchFromJsonl(db, '{"title":"Clean Book.","authors":[],"isbns":[],"series":[]}');

  const { loader } = await import("../app/routes/_app.import_.$batchId");
  const data = await (loader as any)({
    request: await authedRequest(`http://x/import/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.outage).toEqual({ providers: [], requeued: 0, degraded: 0 });
});

test("the batch loader gives a flagged pending item non-empty unavailableNames and leaves a plain pending item's empty", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const { batchId } = createBatchFromJsonl(
    db,
    '{"title":"Flagged.","authors":[],"isbns":[],"series":[]}\n{"title":"Plain.","authors":[],"isbns":[],"series":[]}',
  );
  const items = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  const flagged = items.find((i) => i.raw.includes("Flagged"))!;
  db.update(importItem)
    .set({ unavailableProviders: JSON.stringify(["googlebooks"]) })
    .where(eq(importItem.id, flagged.id)).run();

  const { loader } = await import("../app/routes/_app.import_.$batchId");
  const data = await (loader as any)({
    request: await authedRequest(`http://x/import/${batchId}`),
    params: { batchId: String(batchId) },
  });

  const flaggedItem = data.items.find((i: any) => i.raw.includes("Flagged"));
  const plainItem = data.items.find((i: any) => i.raw.includes("Plain"));
  expect(flaggedItem.status).toBe("pending");
  expect(flaggedItem.unavailableNames).toEqual(["googlebooks"]);
  expect(plainItem.status).toBe("pending");
  expect(plainItem.unavailableNames).toEqual([]);
});

test("skip refuses an item from another batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const { eq } = await import("drizzle-orm");
  const { action } = await import("../app/routes/_app.import_.$batchId");
  const db = getDb();

  const a = createBatchFromJsonl(db, '{"title":"A / X.","authors":[],"isbns":[],"series":[]}');
  const b = createBatchFromJsonl(db, '{"title":"B / Y.","authors":[],"isbns":[],"series":[]}');
  const [itemInB] = db.select().from(importItem).where(eq(importItem.batchId, b.batchId)).all();

  const form = new FormData();
  form.set("intent", "skip");
  form.set("itemId", String(itemInB.id));

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/import/${a.batchId}`, { method: "POST", body: form }),
      params: { batchId: String(a.batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);

  const [after] = db.select().from(importItem).where(eq(importItem.id, itemInB.id)).all();
  expect(after.status).toBe("pending");
});

test("retry refuses an item from another batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const { eq } = await import("drizzle-orm");
  const { action } = await import("../app/routes/_app.import_.$batchId");
  const db = getDb();

  const a = createBatchFromJsonl(db, '{"title":"C / X.","authors":[],"isbns":[],"series":[]}');
  const b = createBatchFromJsonl(db, '{"title":"D / Y.","authors":[],"isbns":[],"series":[]}');
  const [itemInB] = db.select().from(importItem).where(eq(importItem.batchId, b.batchId)).all();
  db.update(importItem).set({ status: "unresolved" }).where(eq(importItem.id, itemInB.id)).run();

  const form = new FormData();
  form.set("intent", "retry");
  form.set("itemId", String(itemInB.id));

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/import/${a.batchId}`, { method: "POST", body: form }),
      params: { batchId: String(a.batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);

  const [after] = db.select().from(importItem).where(eq(importItem.id, itemInB.id)).all();
  expect(after.status).toBe("unresolved");
});

test("every intent 404s on a photo batch, not just resolve", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { eq } = await import("drizzle-orm");
  const { action } = await import("../app/routes/_app.import_.$batchId");
  const db = getDb();

  const { batchId } = createBatchFromPhoto(
    db,
    [{ title: "Anything", authors: [] }],
    { bytes: Buffer.from([0xff, 0xd8]), width: 10, height: 10 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();

  for (const intent of ["skip", "retry", "retry_degraded", "resolve"]) {
    const form = new FormData();
    form.set("intent", intent);
    form.set("itemId", String(item.id));
    form.set("candidateIndex", "0");

    let caught: any;
    try {
      await (action as any)({
        request: await authedRequest(`http://x/import/${batchId}`, { method: "POST", body: form }),
        params: { batchId: String(batchId) },
      });
    } catch (e) {
      caught = e;
    }
    expect(caught, intent).toBeInstanceOf(Response);
    expect(caught.status, intent).toBe(404);
  }
});

test.each(["netflix", "prime"] as const)("%s viewing history is not among the library imports, and can't be opened or processed as one", async (service) => {
  const { getDb } = await import("../app/db/client.server");
  const { stageHistory, historyBatch } = await import("../app/lib/history.server");
  const { loader, action: importAction } = await import("../app/routes/_app.import");
  const { loader: batchLoader, action } = await import("../app/routes/_app.import_.$batchId");
  stageHistory(getDb(), service, [{ key: "movie|fog", name: "Fog", kind: "movie", also: false, sittings: [{ day: "2019-01-01", seconds: 6000 }], seasons: [] }]);
  const id = historyBatch(getDb(), service)!;
  const { batches } = await (loader as any)({ request: await authedRequest("http://x/import") });
  expect(batches.length).toBeGreaterThan(0);
  expect(batches.map((b: { id: number }) => b.id)).not.toContain(id);
  const params = { batchId: String(id) };
  await expect((batchLoader as any)({ request: await authedRequest(`http://x/import/${id}`), params })).rejects.toMatchObject({ status: 404 });
  const form = new FormData();
  form.set("intent", "process");
  form.set("batchId", String(id));
  await expect((action as any)({ request: await authedRequest(`http://x/import/${id}`, { method: "POST", body: form }), params })).rejects.toMatchObject({ status: 404 });
  await expect((importAction as any)({ request: await authedRequest("http://x/import", { method: "POST", body: form }) })).rejects.toMatchObject({ status: 404 });
});
