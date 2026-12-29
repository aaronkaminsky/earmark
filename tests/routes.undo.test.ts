import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeAll, beforeEach, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

const lib = async () => ({
  db: (await import("../app/db/client.server")).getDb(),
  schema: await import("../app/db/schema"),
  ...(await import("../app/lib/catalog.server")),
  ...(await import("../app/lib/undo.server")),
});

beforeEach(async () => {
  const { db, schema } = await lib();
  db.delete(schema.undoAction).run();
});

let n = 0;
async function book(title: string): Promise<number> {
  const { db, ingestCandidate, upsertLibraryEntry } = await lib();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: `U${++n}`, title, authors: ["A"], isbns: [] });
  upsertLibraryEntry(db, workId, { status: "read" });
  return workId;
}
const exists = async (id: number) => {
  const { db, schema } = await lib();
  return !!db.select().from(schema.work).where(eq(schema.work.id, id)).get();
};

async function request(path: string, fields?: Record<string, string>): Promise<Request> {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const body = fields && new FormData();
  for (const [k, v] of Object.entries(fields ?? {})) body!.set(k, v);
  return new Request(`http://x${path}`, { method: fields ? "POST" : "GET", body, headers: { Cookie: (await createSessionCookie("pw"))! } });
}
const waiting = async () => {
  const { db, undoable } = await lib();
  return undoable(db).map((u) => u.label);
};
const undoPost = async (id: number | string) => {
  const { action } = await import("../app/routes/_app.undo");
  return (await (action as any)({ request: await request("/undo", { id: String(id) }), params: {} })) as any;
};
const latestId = async () => {
  const { db, undoSummary } = await lib();
  return undoSummary(db).latest!.id;
};

test("removing a book from its page can be undone, and leads back to it", async () => {
  const id = await book("Undo Me");
  const { action } = await import("../app/routes/_app.works.$id");
  const res = await (action as any)({ request: await request(`/works/${id}`, { intent: "remove_work" }), params: { id: String(id) } });
  expect(res.headers.get("location")).toBe("/library");
  expect(await exists(id)).toBe(false);
  expect(await waiting()).toEqual(['Removed "Undo Me"']);
  expect(await undoPost(await latestId())).toEqual({ undone: 'Removed "Undo Me"', path: `/works/${id}` });
  expect(await exists(id)).toBe(true);
});

test("merging from a book's page can be undone, and leads to the book that had gone", async () => {
  const keep = await book("Keeper"), drop = await book("Dropped");
  const { action } = await import("../app/routes/_app.works.$id");
  const res = await (action as any)({
    request: await request(`/works/${drop}`, { intent: "merge_work", keepId: String(keep), otherId: String(drop) }), params: { id: String(drop) },
  });
  expect(res.headers.get("location")).toBe(`/works/${keep}`);
  expect(await waiting()).toEqual(['Merged "Dropped" into "Keeper"']);
  expect(await undoPost(await latestId())).toMatchObject({ path: `/works/${drop}` });
  expect([await exists(keep), await exists(drop)]).toEqual([true, true]);
});

test("a Tidy up merge is one undo, naming one book or counting several", async () => {
  const { action } = await import("../app/routes/_app.tidy");
  const tidy = async (targetId: number, sources: number[]) => (action as any)({
    request: await request("/tidy", { intent: "merge_duplicate_work", targetId: String(targetId), sourceIds: sources.join(",") }), params: {},
  });
  const a = await book("Tidy A"), b = await book("Tidy B"), c = await book("Tidy C"), d = await book("Tidy D");
  await tidy(a, [b]);
  await tidy(a, [c, d]);
  expect(await waiting()).toEqual(['Merged 2 books into "Tidy A"', 'Merged "Tidy B" into "Tidy A"']);
  expect(await undoPost(await latestId())).toMatchObject({ path: "/tidy" });
  expect([await exists(b), await exists(c), await exists(d)]).toEqual([false, true, true]);
});

test("undo refuses politely when it is too late or out of order", async () => {
  expect(await undoPost("nonsense")).toMatchObject({ init: { status: 400 } });
  expect(await undoPost(99999)).toMatchObject({ data: { error: "That can no longer be undone." }, init: { status: 410 } });
  const { db, recordUndo, mergeWorks, deleteWork } = await lib();
  const a = await book("Order A"), b = await book("Order B");
  recordUndo(db, { label: "First", path: "/" }, () => mergeWorks(db, a, b));
  const first = await latestId();
  recordUndo(db, { label: "Second", path: "/" }, () => deleteWork(db, a));
  expect(await undoPost(first)).toMatchObject({ data: { error: "Undo this first: Second" }, init: { status: 409 } });
});

const nameOf = async (kind: "series" | "creator", id: number) => {
  const { db, schema } = await lib();
  return db.select().from(schema[kind]).where(eq(schema[kind].id, id)).get()?.name;
};
const add = async (kind: "series" | "creator", name: string) => {
  const { db, schema } = await lib();
  return db.insert(schema[kind]).values({ name }).returning().get().id;
};
const post = async (kind: "series" | "creators", id: number, fields: Record<string, string>) => {
  const { action } = kind === "series" ? await import("../app/routes/_app.series_.$id") : await import("../app/routes/_app.creators_.$id");
  return (action as any)({ request: await request(`/${kind}/${id}`, fields), params: { id: String(id) } });
};

test("deleting and merging series can be undone, and leads to the series that had gone", async () => {
  const doomed = await add("series", "Doomed Saga");
  await post("series", doomed, { intent: "delete_series" });
  expect(await nameOf("series", doomed)).toBeUndefined();
  expect(await waiting()).toEqual(['Deleted series "Doomed Saga"']);
  expect(await undoPost(await latestId())).toEqual({ undone: 'Deleted series "Doomed Saga"', path: `/series/${doomed}` });
  expect(await nameOf("series", doomed)).toBe("Doomed Saga");

  const kept = await add("series", "Kept Saga");
  await post("series", doomed, { intent: "merge", targetId: String(kept) });
  expect(await waiting()).toEqual(['Merged series "Doomed Saga" into "Kept Saga"']);
  expect(await undoPost(await latestId())).toMatchObject({ path: `/series/${doomed}` });
  expect(await nameOf("series", doomed)).toBe("Doomed Saga");
});

test("deleting and merging creators can be undone, and leads to the creator that had gone", async () => {
  const doomed = await add("creator", "Doomed Writer");
  await post("creators", doomed, { intent: "delete_creator" });
  expect(await nameOf("creator", doomed)).toBeUndefined();
  expect(await waiting()).toEqual(['Deleted creator "Doomed Writer"']);
  expect(await undoPost(await latestId())).toEqual({ undone: 'Deleted creator "Doomed Writer"', path: `/creators/${doomed}` });
  expect(await nameOf("creator", doomed)).toBe("Doomed Writer");

  const kept = await add("creator", "Kept Writer");
  await post("creators", kept, { intent: "merge_creator", sourceId: String(doomed) });
  expect(await waiting()).toEqual(['Merged creator "Doomed Writer" into "Kept Writer"']);
  expect(await undoPost(await latestId())).toMatchObject({ path: `/creators/${doomed}` });
  expect(await nameOf("creator", doomed)).toBe("Doomed Writer");
});

test("the creator page says a merge can be undone", async () => {
  const id = await add("creator", "Says So");
  await add("creator", "Someone Else");
  const route = await import("../app/routes/_app.creators_.$id");
  const data = await (route.loader as any)({ request: await request(`/creators/${id}`), params: { id: String(id) } });
  const Stub = createRoutesStub([{ id: "c", path: "/creators/:id", Component: route.default as any, loader: () => data }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: [`/creators/${id}`], hydrationData: { loaderData: { c: data } } }));
  expect(html).toContain("and then deleted. You can undo this for an hour.");
});

async function undoPage(): Promise<string> {
  const route = await import("../app/routes/_app.undo");
  const data = await (route.loader as any)({ request: await request("/undo") });
  const Stub = createRoutesStub([{ id: "u", path: "/undo", Component: route.default as any, loader: () => data }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/undo"], hydrationData: { loaderData: { u: data } } }));
}

test("the Undo page lists the last hour with a button each, except where another must come first", async () => {
  expect(await undoPage()).toContain("Nothing to undo");
  const { db, recordUndo, mergeWorks, deleteWork } = await lib();
  const a = await book("Page A"), b = await book("Page B");
  recordUndo(db, { label: "Older", path: "/" }, () => mergeWorks(db, a, b), Date.now() - 5 * 60_000);
  recordUndo(db, { label: "Newer", path: "/" }, () => deleteWork(db, a));
  const html = await undoPage();
  expect(html.indexOf("Newer")).toBeLessThan(html.indexOf("Older"));
  expect(html).toContain("just now");
  expect(html).toContain("5 minutes ago");
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).toContain("Undo this first: Newer");
});

test("the Undo page and its action need a login", async () => {
  const { loader, action } = await import("../app/routes/_app.undo");
  await expect((loader as any)({ request: new Request("http://x/undo") })).rejects.toMatchObject({ status: 302 });
  await expect((action as any)({ request: new Request("http://x/undo", { method: "POST", body: new FormData() }) })).rejects.toMatchObject({ status: 302 });
});

test("a followed show is stopped, not archived, on its page, in the list and in Undo", async () => {
  const { db, schema, undoable } = await lib();
  const { action, loader } = await import("../app/routes/_app.series");
  const page = await import("../app/routes/_app.series_.$id");
  const s = db.insert(schema.series).values({ name: "Undo Lights", mediaType: "tv" }).returning().get();
  // Films and seasons together make it Mixed; it is still something you watch.
  for (const mediaType of ["tv", "movie"] as const) {
    const w = db.insert(schema.work).values({ title: `Undo Lights ${mediaType}`, mediaType }).returning().get();
    db.insert(schema.seriesWork).values({ seriesId: s.id, workId: w.id }).run();
  }
  for (const status of ["active", "archived"]) await (action as any)({ request: await request("/series", { intent: "set_follow", seriesId: String(s.id), status }), params: {} });
  expect(undoable(db)[0].label).toBe('Stopped following "Undo Lights"');
  const { rows } = await (loader as any)({ request: await request("/series?q=Undo+Lights"), params: {} });
  expect(rows).toMatchObject([{ name: "Undo Lights", mediaType: "mixed", watching: true, followStatus: "archived" }]);
  const data = await (page.loader as any)({ request: await request(`/series/${s.id}`), params: { id: String(s.id) } });
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createRoutesStub } = await import("react-router");
  const Stub = createRoutesStub([{ id: "s", path: "/series/:id", Component: page.default as any, loader: () => data }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: [`/series/${s.id}`], hydrationData: { loaderData: { s: data } } }));
  expect(html).toContain("No longer following");
  expect(html).toContain(">Follow again<");
  expect(html).not.toMatch(/Archive/);
});

test("archiving or resuming a series can be undone; a first follow has nothing recorded", async () => {
  const { db, schema, undo, undoable } = await lib();
  const { action } = await import("../app/routes/_app.series");
  const s = db.insert(schema.series).values({ name: "Undo Roads" }).returning().get();
  const set = async (status: string) => (action as any)({ request: await request("/series", { intent: "set_follow", seriesId: String(s.id), status }), params: {} });
  const status = () => db.select().from(schema.follow).where(eq(schema.follow.targetId, s.id)).get()?.status;
  // A check may write on a new follow at any moment, and Undo would then leave it behind.
  await set("active");
  expect(await waiting()).toEqual([]);
  await set("archived");
  expect(await waiting()).toEqual(['Archived "Undo Roads"']);
  db.update(schema.follow).set({ lastCheckedAt: new Date().toISOString() }).where(eq(schema.follow.targetId, s.id)).run();
  undo(db, undoable(db)[0].id);
  expect(status()).toBe("active");
});
