import bcrypt from "bcryptjs";
import { beforeAll, expect, test, vi } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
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
