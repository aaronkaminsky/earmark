import bcrypt from "bcryptjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, follow, libraryEntry, release, series, seriesWork, work, workCreator } from "../app/db/schema";
import { sideView } from "../app/lib/side.server";
import { tidyCount } from "../app/lib/tidy.server";

type TestDb = ReturnType<typeof createTestDb>;
type Type = "book" | "graphic_novel" | "movie" | "tv" | "podcast";
const shared = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../app/db/client.server", async (original) => ({ ...(await original<object>()), getDb: () => shared.db }));

let db: TestDb;
beforeEach(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  db = createTestDb();
  shared.db = db;
});

function add(title: string, mediaType: Type, over: { status?: "read" | "want_to_read" | "in_progress" | null; seriesId?: number; position?: number | null; year?: number | null; by?: string } = {}) {
  const id = db.insert(work).values({ title, mediaType, firstPublicationYear: over.year === undefined ? 2001 : over.year }).returning().get().id;
  if (over.status !== null) db.insert(libraryEntry).values({ workId: id, status: over.status ?? "read" }).run();
  if (over.seriesId) db.insert(seriesWork).values({ seriesId: over.seriesId, workId: id, position: over.position === undefined ? 1 : over.position }).run();
  if (over.by) {
    const c = db.insert(creator).values({ name: over.by }).returning().get().id;
    db.insert(workCreator).values({ workId: id, creatorId: c, role: "author" }).run();
  }
  return id;
}
const addSeries = (name: string, mediaType: Type = "book") => db.insert(series).values({ name, mediaType }).returning().get().id;

/** A request carrying the switch as the /side action set it. */
async function at(path: string, side?: string) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const session = (await createSessionCookie("pw"))!.split(";")[0];
  if (!side) return new Request(`http://x${path}`, { headers: { Cookie: session } });
  const { action } = await import("../app/routes/side");
  const form = new FormData();
  form.set("side", side);
  const res = await (action as any)({ request: new Request("http://x/side", { method: "POST", body: form, headers: { Cookie: session } }) });
  return new Request(`http://x${path}`, { headers: { Cookie: `${session}; ${res.headers.get("Set-Cookie")!.split(";")[0]}` } });
}
const load = async (mod: Promise<any>, path: string, side?: string) => (await mod).loader({ request: await at(path, side), params: {} });
const titles = (rows: { title?: string; name?: string }[]) => rows.map((r) => r.title ?? r.name).sort();

test("each side holds its own types; a mixed series is on both, a podcast on neither", () => {
  const mixed = addSeries("Harbor Lights");
  const empty = addSeries("Empty Shows", "tv");
  const book = add("Salt Roads", "book", { seriesId: mixed, by: "Ann Writer" });
  const comic = add("Salt Panels", "graphic_novel");
  const film = add("Night Ferry", "movie", { seriesId: mixed, by: "Di Rector" });
  const pod = add("Tide Talk", "podcast");
  const idle = db.insert(creator).values({ name: "No Works" }).returning().get().id;
  const [writer, director] = ["Ann Writer", "Di Rector"].map((n) => db.select().from(creator).all().find((c) => c.name === n)!.id);
  const [books, screen, both] = (["books", "screen", "both"] as const).map((s) => sideView(db, s));
  expect([book, comic, film, pod].map((id) => books.has("work", id))).toEqual([true, true, false, false]);
  expect([book, comic, film, pod].map((id) => screen.has("work", id))).toEqual([false, false, true, false]);
  expect([book, comic, film, pod].every((id) => both.has("work", id))).toBe(true);
  expect([mixed, empty].map((id) => books.has("series", id))).toEqual([true, false]);
  expect([mixed, empty].map((id) => screen.has("series", id))).toEqual([true, true]);
  expect([writer, director, idle].map((id) => books.has("creator", id))).toEqual([true, false, true]);
  expect([writer, director, idle].map((id) => screen.has("creator", id))).toEqual([false, true, true]);
});

test("the switch is remembered, starts on Both, and returns only to this app's own pages", async () => {
  const { sideOf } = await import("../app/lib/side.server");
  expect(await sideOf(await at("/"))).toBe("both");
  expect(await sideOf(await at("/", "screen"))).toBe("screen");
  const { action } = await import("../app/routes/side");
  const go = async (side: string, returnTo?: string) => {
    const form = new FormData();
    form.set("side", side);
    if (returnTo) form.set("returnTo", returnTo);
    const { headers } = await at("/");
    return (action as any)({ request: new Request("http://x/side", { method: "POST", body: form, headers }) });
  };
  expect((await go("books", "/library?q=salt")).headers.get("Location")).toBe("/library?q=salt");
  for (const away of ["https://elsewhere.example", "//elsewhere.example", "/\\elsewhere.example", undefined]) {
    expect((await go("books", away)).headers.get("Location")).toBe("/");
  }
  await expect(go("films")).rejects.toMatchObject({ status: 400 });
});

test("Library, Series, Creators and search keep to the side, and say what the other one has", async () => {
  const saltShow = addSeries("Salt", "tv");
  const saltBooks = addSeries("Salt Cycle");
  add("Salt Roads", "book", { seriesId: saltBooks, by: "Ann Salter" });
  add("Salt: Season 1", "tv", { seriesId: saltShow });
  add("Night Ferry", "movie");
  const library = import("../app/routes/_app.library");
  const seriesPage = import("../app/routes/_app.series");
  const creators = import("../app/routes/_app.creators");
  const search = import("../app/routes/search");

  expect(titles((await load(library, "/library")).rows)).toHaveLength(3);
  expect(titles((await load(library, "/library", "books")).rows)).toEqual(["Salt Roads"]);
  expect(await load(library, "/library", "screen")).toMatchObject({ total: 2, elsewhere: null });
  expect(await load(library, "/library?q=ferry", "books")).toMatchObject({ rows: [], total: 0, elsewhere: { side: "screen", count: 1 } });
  expect(await load(library, "/library?q=nothing", "books")).toMatchObject({ rows: [], elsewhere: null });

  expect(titles((await load(seriesPage, "/series", "books")).rows)).toEqual(["Salt Cycle"]);
  expect(titles((await load(seriesPage, "/series", "screen")).rows)).toEqual(["Salt"]);
  expect(await load(seriesPage, "/series?q=cycle", "screen")).toMatchObject({ rows: [], elsewhere: { side: "books", count: 1 } });
  expect(await load(creators, "/creators", "screen")).toMatchObject({ rows: [], elsewhere: { side: "books", count: 1 } });

  expect(await load(search, "/search?q=salt", "screen")).toMatchObject({ works: [{ title: "Salt: Season 1" }], series: [{ name: "Salt" }], creators: [], elsewhere: null });
  expect(await load(search, "/search?q=salt+roads", "screen")).toMatchObject({ works: [], elsewhere: { side: "books", count: 1 } });
});

test("a podcast is only in Both, and a search that finds just that says so", async () => {
  add("Tide Talk", "podcast");
  expect(await load(import("../app/routes/_app.library"), "/library?q=tide", "books")).toMatchObject({ rows: [], elsewhere: { side: "both", count: 1 } });
});

test("a side with many rows doesn't crowd out the other's in search or Recently changed", async () => {
  for (let i = 0; i < 12; i++) add(`Salt Volume ${i}`, "book");
  db.$client.exec("UPDATE library_entry SET created_at = '2030-01-01', updated_at = '2030-01-01'");
  add("Salt: Season 1", "tv");
  expect(titles((await load(import("../app/routes/search"), "/search?q=salt", "screen")).works)).toEqual(["Salt: Season 1"]);
  expect(titles((await load(import("../app/routes/_app._index"), "/", "screen")).recent)).toEqual(["Salt: Season 1"]);
  expect((await load(import("../app/routes/_app._index"), "/", "books")).recent).toHaveLength(8);
});

test("Now keeps to the side", async () => {
  const show = addSeries("Harbor Lights", "tv");
  const cycle = addSeries("Salt Cycle");
  for (const id of [show, cycle]) db.insert(follow).values({ targetType: "series", targetId: id, status: "active" }).run();
  add("Harbor Lights: Season 1", "tv", { seriesId: show, status: "want_to_read" });
  add("Salt Roads", "book", { seriesId: cycle, status: "want_to_read" });
  add("Reading Now", "book", { status: "in_progress" });
  const now = import("../app/routes/_app._index");
  const screen = await load(now, "/", "screen");
  expect(titles(screen.upNext.rows)).toEqual(["Harbor Lights: Season 1"]);
  expect(screen.reading).toEqual([]);
  const books = await load(now, "/", "books");
  expect(titles(books.upNext.rows)).toEqual(["Salt Roads"]);
  expect(titles(books.reading)).toEqual(["Reading Now"]);
  expect((await load(now, "/")).upNext.rows).toHaveLength(2);
});

test("Tidy up and its count agree on every side, and the sides add up", async () => {
  const show = addSeries("Harbor Lights", "tv");
  const cycle = addSeries("Salt Cycle");
  add("Harbor Lights: Season 1", "tv", { seriesId: show, position: null });
  add("Harbor Lights: Season 2", "tv", { seriesId: show });
  add("Salt Roads", "book", { seriesId: cycle, year: null, by: "Ann" });
  add("Night Ferry", "movie", { year: null });
  add("Night Ferry", "movie", { year: null });
  const f = db.insert(follow).values({ targetType: "series", targetId: cycle, status: "active" }).returning().get().id;
  db.insert(release).values({ followId: f, title: "Salt Tides", provider: "t", providerRef: "st", matchKey: "salt tides" }).run();
  const tidy = import("../app/routes/_app.tidy");
  const counted = (d: any) => d.duplicates.length + d.releases.groups.reduce((n: number, g: any) => n + g.rows.length, 0) + d.suggestions.length
    + d.waiting.length + d.comics.length + ["seriesPosition", "noCreators", "noYear", "newlyPublished", "sameNumber", "missingNumber"].reduce((n, k) => n + d.gaps[k].length, 0);
  const counts = { both: 0, books: 0, screen: 0 };
  for (const side of ["both", "books", "screen"] as const) {
    counts[side] = tidyCount(db, sideView(db, side));
    expect([side, counted(await load(tidy, "/tidy", side))]).toEqual([side, counts[side]]);
  }
  expect(counts).toEqual({ both: 7, books: 2, screen: 5 });
  expect((await load(import("../app/routes/_app"), "/", "screen"))).toMatchObject({ side: "screen", tidyCount: 5 });
  expect((await load(import("../app/routes/_app.releases"), "/releases", "screen"))).toMatchObject({ groups: [], elsewhere: { side: "books", count: 1 } });
});

/** The page as it is drawn, with its loader's data. */
async function draw(mod: Promise<any>, path: string, side: string) {
  const page = (await mod).default;
  const loaderData = await load(mod, path, side);
  const Stub = createRoutesStub([{ id: "page", path: path.split("?")[0], Component: page, loader: () => loaderData }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: [path], hydrationData: { loaderData: { page: loaderData } } }));
}

test("each list left empty shows what the other side has, with a button that switches", async () => {
  const cycle = addSeries("Salt Cycle");
  add("Salt Roads", "book", { seriesId: cycle, by: "Ann", status: "in_progress" });
  add("Salt Tides", "book", { seriesId: cycle, status: "want_to_read", position: 2 });
  const f = db.insert(follow).values({ targetType: "series", targetId: cycle, status: "active" }).returning().get().id;
  db.insert(release).values({ followId: f, title: "Salt Fog", provider: "t", providerRef: "sf", matchKey: "salt fog" }).run();
  const pages: [Promise<any>, string, number][] = [
    [import("../app/routes/_app.library"), "/library", 2], [import("../app/routes/_app.series"), "/series", 1],
    [import("../app/routes/_app.creators"), "/creators", 1], [import("../app/routes/_app.releases"), "/releases", 1],
    [import("../app/routes/_app._index"), "/", 1],
  ];
  for (const [mod, path, count] of pages) {
    const empty = await draw(mod, path, "screen");
    expect([path, empty.includes(`${count} in Books.`), empty.includes(">Show Books</button>")]).toEqual([path, true, true]);
    const full = await draw(mod, path, "books");
    expect([path, full.includes("Show Books"), full.includes("Show Movies")]).toEqual([path, false, false]);
  }
  expect(await draw(import("../app/routes/_app._index"), "/", "screen")).toContain(">Watching<");
});

test("Add opens on the chosen side unless the address says which", async () => {
  const page = import("../app/routes/_app.add");
  expect((await load(page, "/add", "screen")).screen).not.toBeNull();
  expect((await load(page, "/add?kind=books", "screen")).screen).toBeNull();
  // The book form sent empty stays the book form.
  expect((await load(page, "/add?q=", "screen")).screen).toBeNull();
  expect((await load(page, "/add?kind=screen", "books")).screen).not.toBeNull();
  vi.stubGlobal("fetch", async () => Response.json({}));
  expect((await load(page, "/add?q=salt", "screen")).screen).toBeNull();
  vi.unstubAllGlobals();
});

test("a link opens its page whichever side is chosen", async () => {
  const id = add("Salt Roads", "book");
  const { loader } = await import("../app/routes/_app.works.$id");
  const res = await (loader as any)({ request: await at(`/works/${id}`, "screen"), params: { id: String(id) } });
  expect(res.w.title).toBe("Salt Roads");
});
