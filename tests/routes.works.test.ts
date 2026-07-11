import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

async function makeWork() {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const db = getDb();
  return ingestCandidate(db, {
    provider: "t", externalId: "WORKS1", title: "Some Book", authors: ["A"], isbns: [],
  }).workId;
}

test("action rejects an invalid status with 400", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("status", "not_a_status");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("action rejects an out-of-range rating with 400", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("status", "read");
  form.set("rating", "6");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("action rejects a non-integer rating with 400", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("status", "read");
  form.set("rating", "3.5");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("action accepts a valid status and rating", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("status", "read");
  form.set("rating", "5");
  const res = await (action as any)({
    request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
    params: { id: String(workId) },
  });
  expect(res).toBeNull();

  const { getDb } = await import("../app/db/client.server");
  const { libraryEntry } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
  expect(entry).toMatchObject({ status: "read", rating: 5, statusOverridden: true });
});

test("loader 404s for an unknown work id", async () => {
  const { loader } = await import("../app/routes/_app.works.$id");
  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest("http://x/works/999999"),
      params: { id: "999999" },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("loader 404s for a non-numeric work id", async () => {
  const { loader } = await import("../app/routes/_app.works.$id");
  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest("http://x/works/not-a-number"),
      params: { id: "not-a-number" },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});
