import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { creator, work, workCreator } from "../app/db/schema";
import { creatorDetail } from "../app/lib/creators.server";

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

async function post(id: number, fields: Record<string, string>) {
  const { action } = await import("../app/routes/_app.creators_.$id");
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return (await (action as any)({
    request: await authedRequest(`http://x/creators/${id}`, { method: "POST", body: form }),
    params: { id: String(id) },
  })) as Response;
}

test("creator detail loader returns the creator and their works", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Detail Author" }).returning().all();
  const [w] = db.insert(work).values({ title: "Detail Book" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: c.id }).run();

  const { loader } = await import("../app/routes/_app.creators_.$id");
  const data = await (loader as any)({
    request: await authedRequest(`http://x/creators/${c.id}`), params: { id: String(c.id) },
  });
  expect(data.creator.name).toBe("Detail Author");
  expect(data.creator.works.map((x: any) => x.title)).toEqual(["Detail Book"]);
});

test("creator detail loader 404s on an unknown id", async () => {
  const { loader } = await import("../app/routes/_app.creators_.$id");
  let caught: any;
  try {
    await (loader as any)({ request: await authedRequest("http://x/creators/999999"), params: { id: "999999" } });
  } catch (e) { caught = e; }
  expect(caught.status).toBe(404);
});

test("rename updates the creator and rejects a collision with 400", async () => {
  const db = getDb();
  const [a] = db.insert(creator).values({ name: "Rename Me" }).returning().all();
  db.insert(creator).values({ name: "Taken Name" }).run();

  const ok = await post(a.id, { intent: "rename", name: "Renamed Fine" });
  expect(ok.status).toBe(302);
  expect(creatorDetail(db, a.id)?.name).toBe("Renamed Fine");

  let caught: any;
  try { await post(a.id, { intent: "rename", name: "taken name" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
  expect(creatorDetail(db, a.id)?.name).toBe("Renamed Fine");
});

test("delete_creator removes a creator with no works and refuses one with works", async () => {
  const db = getDb();
  const [empty] = db.insert(creator).values({ name: "Delete Me" }).returning().all();
  const [busy] = db.insert(creator).values({ name: "Busy Person" }).returning().all();
  const [w] = db.insert(work).values({ title: "Busy Book" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: busy.id }).run();

  const ok = await post(empty.id, { intent: "delete_creator" });
  expect(ok.status).toBe(302);
  expect(ok.headers.get("location")).toBe("/creators");
  expect(creatorDetail(db, empty.id)).toBeNull();

  let caught: any;
  try { await post(busy.id, { intent: "delete_creator" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
  expect(creatorDetail(db, busy.id)).not.toBeNull();
});

test("an unknown intent is a 400", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Intent Test" }).returning().all();
  let caught: any;
  try { await post(c.id, { intent: "nonsense" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});
