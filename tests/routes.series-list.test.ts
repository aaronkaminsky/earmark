import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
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

async function seedSeries(name: string) {
  const db = getDb();
  const { series } = await import("../app/db/schema");
  ingestCandidate(db, { provider: "t", externalId: `${name}-1`, title: `${name} 1`, authors: [], isbns: [], seriesName: name });
  return db.select().from(series).all().find((s) => s.name === name)!.id;
}

test("newCount counts only new English-or-unknown releases on active follows", async () => {
  const db = getDb();
  const { release } = await import("../app/db/schema");
  const { setSeriesFollowStatus, getSeriesFollow } = await import("../app/lib/follows.server");
  const s1 = await seedSeries("NewCount Active");
  const s2 = await seedSeries("NewCount Archived");
  setSeriesFollowStatus(db, s1, "active");
  setSeriesFollowStatus(db, s2, "archived");
  const add = (seriesId: number, ref: string, state: "new" | "seen" | "dismissed", language: string | null) =>
    db.insert(release).values({
      followId: getSeriesFollow(db, seriesId)!.id, provider: "t", providerRef: ref, title: ref, matchKey: ref, state, language,
    }).run();
  add(s1, "a", "new", "en");
  add(s1, "b", "new", null);
  add(s1, "c", "new", "fr");
  add(s1, "d", "seen", "en");
  add(s1, "e", "dismissed", "en");
  add(s2, "f", "new", "en");
  const { loader } = await import("../app/routes/_app.series");
  const data = await (loader as any)({ request: await authedRequest("http://x/series?q=NewCount") });
  const byName = (n: string) => data.rows.find((r: any) => r.name === n);
  expect(byName("NewCount Active").newCount).toBe(2);
  expect(byName("NewCount Archived").newCount).toBe(0);
});

async function postFollow(fields: Record<string, string>) {
  const { action } = await import("../app/routes/_app.series");
  const res: any = await (action as any)({
    request: await authedRequest("http://x/series", { method: "POST", body: new URLSearchParams(fields) }),
  }).catch((e: unknown) => e);
  return res as Response;
}

test("set_follow follows, archives and resumes, and returns to the list with its query", async () => {
  const db = getDb();
  const { getSeriesFollow } = await import("../app/lib/follows.server");
  const id = await seedSeries("SetFollow Series");
  const post = (status: string) => postFollow({ intent: "set_follow", seriesId: String(id), status, returnTo: "?follow=none&q=dune" });
  const first = await post("active");
  expect(first.status).toBe(302);
  expect(first.headers.get("Location")).toBe("/series?follow=none&q=dune");
  expect(getSeriesFollow(db, id)!.status).toBe("active");
  expect((await post("archived")).status).toBe(302);
  expect(getSeriesFollow(db, id)!.status).toBe("archived");
  expect((await post("active")).status).toBe(302);
  expect(getSeriesFollow(db, id)!.status).toBe("active");
});

test.each([
  [{ status: "paused" }, 400],
  [{ seriesId: "x" }, 400],
  [{ seriesId: "99999" }, 404],
])("set_follow rejects %o", async (bad, code) => {
  const db = getDb();
  const { follow } = await import("../app/db/schema");
  const id = await seedSeries(`Reject ${JSON.stringify(bad)}`);
  const before = db.select().from(follow).all().length;
  const res = await postFollow({ intent: "set_follow", seriesId: String(id), status: "active", ...bad });
  expect(res.status).toBe(code);
  expect(db.select().from(follow).all().length).toBe(before);
});

test("an unknown intent is a 400", async () => {
  expect((await postFollow({ intent: "nope" })).status).toBe(400);
});

test.each(["https://evil.example/", "//evil.example", "/x"])("returnTo that is not a query string is ignored: %s", async (returnTo) => {
  const id = await seedSeries("Evil Return");
  const res = await postFollow({ intent: "set_follow", seriesId: String(id), status: "active", returnTo });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/series");
});

test("each row's menu offers the action for its state", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createRoutesStub } = await import("react-router");
  const route = await import("../app/routes/_app.series");
  const row = (id: number, name: string, followStatus: string | null, newCount: number, mediaType = "book") => ({
    id, name, mediaType, watching: mediaType !== "book", workCount: 1, followStatus, unreadCount: 0, newCount,
  });
  const data = { rows: [row(1, "Newish", "active", 3), row(2, "Plain", null, 0), row(3, "Shelved", "archived", 0),
    row(4, "Harbor Lights", "active", 0, "tv"), row(5, "Salt Roads", "archived", 0, "mixed")] };
  const Stub = createRoutesStub([{ id: "series", path: "/series", Component: route.default as any, loader: () => data }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: ["/series?q=x"], hydrationData: { loaderData: { series: data } } }));
  const rowHtml = (name: string) => html.split("<tr").find((t) => t.includes(`>${name}</a>`)) ?? "";
  const menuButtons = (name: string) => [...(rowHtml(name).match(/<details[\s\S]*<\/details>/)?.[0] ?? "").matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
  expect(menuButtons("Plain")).toEqual(["Follow"]);
  expect(menuButtons("Newish")).toEqual(["Archive"]);
  expect(menuButtons("Shelved")).toEqual(["Resume watching"]);
  expect(rowHtml("Shelved")).toContain(">archived<");
  expect(menuButtons("Harbor Lights")).toEqual(["Stop following"]);
  expect(menuButtons("Salt Roads")).toEqual(["Follow again"]);
  expect(rowHtml("Salt Roads")).toContain(">no longer following<");
  expect(rowHtml("Salt Roads")).not.toContain(">archived<");
  expect(rowHtml("Newish")).toContain("3 new");
  expect(rowHtml("Plain")).not.toContain(" new<");
  expect(rowHtml("Plain")).toContain('name="returnTo" value="?q=x"');
});

test("the unread badge shows main-series unread, with the total when it differs", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createRoutesStub } = await import("react-router");
  const route = await import("../app/routes/_app.series");
  const row = (id: number, name: string, mainUnreadCount: number, unreadCount: number) => ({
    id, name, mediaType: "book", workCount: 3, followStatus: "active", unreadCount, mainUnreadCount, newCount: 0,
  });
  const data = {
    rows: [row(1, "Mixed Kinds", 1, 3), row(2, "Main Only", 2, 2), row(3, "Stories Only", 0, 2)],
  };
  const Stub = createRoutesStub([{ id: "series", path: "/series", Component: route.default as any, loader: () => data }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: ["/series"], hydrationData: { loaderData: { series: data } } }));
  const rowHtml = (name: string) => html.split("<tr").find((t) => t.includes(`>${name}</a>`)) ?? "";
  expect(rowHtml("Mixed Kinds")).toContain("1 unread (3 total)");
  expect(rowHtml("Main Only")).toContain(">2 unread<");
  expect(rowHtml("Main Only")).not.toContain("total)");
  expect(rowHtml("Stories Only")).toContain("0 unread (2 total)");
});
