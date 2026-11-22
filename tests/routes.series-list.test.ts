import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { ingestCandidate } from "../app/lib/catalog.server";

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

test("series list loader returns sorted, searchable rows", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "SL1", title: "List Book 1", authors: [], isbns: [], seriesName: "Listable Series" });
  const { loader } = await import("../app/routes/_app.series");
  const data = await (loader as any)({ request: await authedRequest("http://x/series") });
  expect(data.rows.some((r: any) => r.name === "Listable Series")).toBe(true);

  const filtered = await (loader as any)({ request: await authedRequest("http://x/series?q=Listable") });
  expect(filtered.rows.every((r: any) => r.name.includes("Listable"))).toBe(true);
});

test("series list loader filters by follow status and sorts by it", async () => {
  const db = getDb();
  const { follow, series } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  ingestCandidate(db, { provider: "t", externalId: "FL1", title: "FL Book 1", authors: [], isbns: [], seriesName: "Followed List Series" });
  ingestCandidate(db, { provider: "t", externalId: "FL2", title: "FL Book 2", authors: [], isbns: [], seriesName: "Unfollowed List Series" });
  const [followed] = db.select().from(series).where(eq(series.name, "Followed List Series")).all();
  db.insert(follow).values({ targetType: "series", targetId: followed.id, status: "active" }).run();

  const { loader } = await import("../app/routes/_app.series");
  const active = await (loader as any)({ request: await authedRequest("http://x/series?follow=active") });
  expect(active.rows.map((r: any) => r.name)).toContain("Followed List Series");
  expect(active.rows.every((r: any) => r.followStatus === "active")).toBe(true);

  const none = await (loader as any)({ request: await authedRequest("http://x/series?follow=none") });
  expect(none.rows.map((r: any) => r.name)).toContain("Unfollowed List Series");
  expect(none.rows.every((r: any) => r.followStatus === null)).toBe(true);

  const sorted = await (loader as any)({ request: await authedRequest("http://x/series?sort=followStatus") });
  const statuses = sorted.rows.map((r: any) => r.followStatus);
  expect(statuses.indexOf("active")).toBeLessThan(statuses.lastIndexOf(null));
});

test("series list loader ignores an unknown follow filter instead of erroring", async () => {
  const { loader } = await import("../app/routes/_app.series");
  const unfiltered = await (loader as any)({ request: await authedRequest("http://x/series") });
  const bogus = await (loader as any)({ request: await authedRequest("http://x/series?follow=bogus") });
  expect(bogus.rows.map((r: any) => r.name)).toEqual(unfiltered.rows.map((r: any) => r.name));
  expect(bogus.rows.length).toBeGreaterThan(0);
});

test("series list loader treats a wildcard search term literally", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "WLD1", title: "Wild Book", authors: [], isbns: [], seriesName: "Wildcard List Series" });
  const { loader } = await import("../app/routes/_app.series");
  const data = await (loader as any)({ request: await authedRequest("http://x/series?q=%25") });
  expect(data.rows).toEqual([]);
});

test("follow=next lists only followed series with something next", async () => {
  const db = getDb();
  const { series } = await import("../app/db/schema");
  const { upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const { setSeriesFollowStatus } = await import("../app/lib/follows.server");
  const seed = (name: string, readBoth: boolean) => {
    const ids = ["1", "2"].map((n, i) => ingestCandidate(db, {
      provider: "t", externalId: `${name}-${n}`, title: `${name} ${n}`, authors: [], isbns: [], seriesName: name, seriesPosition: i + 1,
    }).workId);
    upsertLibraryEntry(db, ids[0], { status: "read" });
    if (readBoth) upsertLibraryEntry(db, ids[1], { status: "read" });
    return db.select().from(series).all().find((s) => s.name === name)!.id;
  };
  setSeriesFollowStatus(db, seed("Next Alpha", false), "active");
  setSeriesFollowStatus(db, seed("Next Beta", true), "active");
  seed("Next Gamma", false);
  const { loader } = await import("../app/routes/_app.series");
  const data = await (loader as any)({ request: await authedRequest("http://x/series?follow=next&q=Next") });
  expect(data.rows.map((r: any) => r.name)).toEqual(["Next Alpha"]);
  const all = await (loader as any)({ request: await authedRequest("http://x/series?q=Next") });
  expect(all.rows).toHaveLength(3);
});
