import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { creator, work, workCreator } from "../app/db/schema";
import { setCreatorFollowStatus } from "../app/lib/follows.server";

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

test("creators loader lists creators and honours q, works and sort", async () => {
  const db = getDb();
  const [a] = db.insert(creator).values({ name: "Alpha Author" }).returning().all();
  db.insert(creator).values({ name: "Beta Blank" }).run();
  const [w] = db.insert(work).values({ title: "Alpha Book" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: a.id }).run();

  const { loader } = await import("../app/routes/_app.creators");
  const all = await (loader as any)({ request: await authedRequest("http://x/creators") });
  expect(all.rows.map((r: any) => r.name)).toContain("Alpha Author");
  expect(all.rows.find((r: any) => r.name === "Alpha Author").workCount).toBe(1);

  const filtered = await (loader as any)({ request: await authedRequest("http://x/creators?q=beta") });
  expect(filtered.rows.map((r: any) => r.name)).toEqual(["Beta Blank"]);

  const none = await (loader as any)({ request: await authedRequest("http://x/creators?works=none") });
  expect(none.rows.map((r: any) => r.name)).toContain("Beta Blank");
  expect(none.rows.map((r: any) => r.name)).not.toContain("Alpha Author");
});

test("creators loader ignores a sort it does not offer", async () => {
  const { loader } = await import("../app/routes/_app.creators");
  const data = await (loader as any)({ request: await authedRequest("http://x/creators?sort=nonsense") });
  expect(Array.isArray(data.rows)).toBe(true);
});

test("?follow=active lists only actively followed creators", async () => {
  const db = getDb();
  const [a] = db.insert(creator).values({ name: "Fol Active" }).returning().all();
  const [b] = db.insert(creator).values({ name: "Fol Archived" }).returning().all();
  db.insert(creator).values({ name: "Fol None" }).run();
  setCreatorFollowStatus(db, a.id, "active");
  setCreatorFollowStatus(db, b.id, "archived");

  const { loader } = await import("../app/routes/_app.creators");
  const followed = await (loader as any)({ request: await authedRequest("http://x/creators?q=Fol%20&follow=active") });
  expect(followed.rows.map((r: any) => r.name)).toEqual(["Fol Active"]);

  const all = await (loader as any)({ request: await authedRequest("http://x/creators?q=Fol%20") });
  expect(all.rows.map((r: any) => r.name)).toEqual(["Fol Active", "Fol Archived", "Fol None"]);
});

test("?follow=archived lists only creators with an archived follow", async () => {
  const db = getDb();
  const [a] = db.insert(creator).values({ name: "Zed Active" }).returning().all();
  const [b] = db.insert(creator).values({ name: "Zed Archived" }).returning().all();
  db.insert(creator).values({ name: "Zed None" }).run();
  setCreatorFollowStatus(db, a.id, "active");
  setCreatorFollowStatus(db, b.id, "archived");

  const { loader } = await import("../app/routes/_app.creators");
  const archived = await (loader as any)({ request: await authedRequest("http://x/creators?q=Zed%20&follow=archived") });
  expect(archived.rows.map((r: any) => r.name)).toEqual(["Zed Archived"]);

  const all = await (loader as any)({ request: await authedRequest("http://x/creators?q=Zed%20") });
  expect(all.rows.map((r: any) => r.name)).toEqual(["Zed Active", "Zed Archived", "Zed None"]);
});
