import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { work } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

test("merge_duplicate_work merges the source works into the target and redirects", async () => {
  const db = getDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "L1", title: "Work Alpha", authors: ["A"], isbns: [],
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "t", externalId: "L2", title: "Work Beta", authors: ["A"], isbns: [],
  });
  const { action } = await import("../app/routes/_app.tidy");
  const form = new FormData();
  form.set("intent", "merge_duplicate_work");
  form.set("targetId", String(targetId));
  form.set("sourceIds", String(sourceId));
  const res = (await (action as any)({
    request: await authedRequest("http://x/tidy", { method: "POST", body: form }),
    params: {},
  })) as Response;
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/tidy");
  expect(db.select().from(work).where(eq(work.id, sourceId)).all()).toHaveLength(0);
  expect(db.select().from(work).where(eq(work.id, targetId)).all()).toHaveLength(1);
});

test("merge_duplicate_work merges multiple sourceIds from a group larger than two", async () => {
  const db = getDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "L3", title: "Group Alpha", authors: ["A"], isbns: [],
  });
  const { workId: source1 } = ingestCandidate(db, {
    provider: "t", externalId: "L4", title: "Group Beta", authors: ["A"], isbns: [],
  });
  const { workId: source2 } = ingestCandidate(db, {
    provider: "t", externalId: "L5", title: "Group Gamma", authors: ["A"], isbns: [],
  });
  const { action } = await import("../app/routes/_app.tidy");
  const form = new FormData();
  form.set("intent", "merge_duplicate_work");
  form.set("targetId", String(targetId));
  form.set("sourceIds", `${source1},${source2}`);
  await (action as any)({
    request: await authedRequest("http://x/tidy", { method: "POST", body: form }),
    params: {},
  });
  expect(db.select().from(work).where(eq(work.id, source1)).all()).toHaveLength(0);
  expect(db.select().from(work).where(eq(work.id, source2)).all()).toHaveLength(0);
  expect(db.select().from(work).where(eq(work.id, targetId)).all()).toHaveLength(1);
});

test("merge_duplicate_work rejects a non-numeric targetId with 400", async () => {
  const { action } = await import("../app/routes/_app.tidy");
  const form = new FormData();
  form.set("intent", "merge_duplicate_work");
  form.set("targetId", "not-a-number");
  form.set("sourceIds", "1");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/tidy", { method: "POST", body: form }),
      params: {},
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("merge_duplicate_work 404s when a source work doesn't exist", async () => {
  const db = getDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "L6", title: "Solo Work", authors: ["A"], isbns: [],
  });
  const { action } = await import("../app/routes/_app.tidy");
  const form = new FormData();
  form.set("intent", "merge_duplicate_work");
  form.set("targetId", String(targetId));
  form.set("sourceIds", "999999");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/tidy", { method: "POST", body: form }),
      params: {},
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("merge_duplicate_work rolls back the whole batch if a later sourceId in the same group fails", async () => {
  const db = getDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "L7", title: "Atomic Alpha", authors: ["A"], isbns: [],
  });
  const { workId: goodSourceId } = ingestCandidate(db, {
    provider: "t", externalId: "L8", title: "Atomic Beta", authors: ["A"], isbns: [],
  });
  const { action } = await import("../app/routes/_app.tidy");
  const form = new FormData();
  form.set("intent", "merge_duplicate_work");
  form.set("targetId", String(targetId));
  form.set("sourceIds", `${goodSourceId},999999`);
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/tidy", { method: "POST", body: form }),
      params: {},
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
  // The first (valid) merge in the batch must NOT have been committed.
  expect(db.select().from(work).where(eq(work.id, goodSourceId)).all()).toHaveLength(1);
});


test("the library loader returns only rows, their Borrow links, their total and where else to look", async () => {
  const { loader } = await import("../app/routes/_app.library");
  const data = (await (loader as any)({
    request: await authedRequest("http://x/library"),
    params: {},
  })) as Record<string, unknown>;
  expect(Object.keys(data)).toEqual(["rows", "borrow", "total", "elsewhere"]);
});

test("merge_duplicate_work leaves out a book already marked not a duplicate of the kept one", async () => {
  const db = getDb();
  const { dismissDuplicate } = await import("../app/lib/catalog.server");
  // The Crocodile case: the side story was answered "not a duplicate" of book 1, then a second
  // copy of book 1 arrived and Tidy shows all three together.
  const { workId: keptId } = ingestCandidate(db, {
    provider: "t", externalId: "L6", title: "Keepcheck Saga", authors: ["A"], isbns: [],
  });
  const { workId: copyId } = ingestCandidate(db, {
    provider: "t", externalId: "L7", title: "Keepcheck Saga Copy", authors: ["A"], isbns: [],
  });
  const { workId: sideId } = ingestCandidate(db, {
    provider: "t", externalId: "L8", title: "Keepcheck Saga: Side", authors: ["A"], isbns: [],
  });
  dismissDuplicate(db, sideId, [keptId]);
  const { action } = await import("../app/routes/_app.tidy");
  const form = new FormData();
  form.set("intent", "merge_duplicate_work");
  form.set("targetId", String(keptId));
  form.set("sourceIds", `${copyId},${sideId}`);
  const res = (await (action as any)({
    request: await authedRequest("http://x/tidy", { method: "POST", body: form }),
    params: {},
  })) as Response;
  expect(res.status).toBe(302);
  expect(db.select().from(work).where(eq(work.id, copyId)).all()).toHaveLength(0);
  expect(db.select().from(work).where(eq(work.id, sideId)).all()).toHaveLength(1);
  expect(db.select().from(work).where(eq(work.id, keptId)).all()).toHaveLength(1);
});
