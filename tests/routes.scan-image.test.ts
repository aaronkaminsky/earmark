import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { beforeAll, beforeEach, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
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

test("serves the stored photograph for a photo batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { loader } = await import("../app/routes/scans.$batchId");

  const { batchId } = createBatchFromPhoto(
    getDb(), [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 10, height: 10 },
  );

  const res: any = await (loader as any)({
    request: await authedRequest(`http://x/scans/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("image/jpeg");
  expect(Buffer.from(await res.arrayBuffer())).toEqual(jpeg);
});

test("requires a session", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { loader } = await import("../app/routes/scans.$batchId");

  const { batchId } = createBatchFromPhoto(
    getDb(), [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 10, height: 10 },
  );

  let caught: any;
  try {
    await (loader as any)({
      request: new Request(`http://x/scans/${batchId}`),
      params: { batchId: String(batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(302);
  expect(caught.headers.get("Location")).toBe("/login");
});

test("404s for a non-photo batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { loader } = await import("../app/routes/scans.$batchId");

  const [batch] = getDb().insert(importBatch).values({ source: "sjpl" }).returning().all();

  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest(`http://x/scans/${batch.id}`),
      params: { batchId: String(batch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("404s when the file is gone", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { loader } = await import("../app/routes/scans.$batchId");

  const [batch] = getDb().insert(importBatch)
    .values({ source: "photo", imagePath: "/nowhere/at/all.jpg" }).returning().all();

  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest(`http://x/scans/${batch.id}`),
      params: { batchId: String(batch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("404s for a batch id that is not a number", async () => {
  const { loader } = await import("../app/routes/scans.$batchId");
  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest("http://x/scans/nope"),
      params: { batchId: "nope" },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});
