import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});
beforeEach(() => { vi.stubEnv("FIXTURE_PROVIDERS", "1"); vi.stubEnv("TMDB_TOKEN", ""); });
afterEach(async () => {
  vi.unstubAllEnvs();
  const { getDb } = await import("../app/db/client.server");
  getDb().$client.exec("DELETE FROM external_id; DELETE FROM series_work; DELETE FROM library_entry; DELETE FROM consumption_event; DELETE FROM release; DELETE FROM follow; DELETE FROM edition; DELETE FROM work; DELETE FROM series;");
});

const ROUTES = {
  add: () => import("../app/routes/_app.add"),
  works: () => import("../app/routes/_app.works.$id"),
  series: () => import("../app/routes/_app.series_.$id"),
  now: () => import("../app/routes/_app._index"),
  credits: () => import("../app/routes/_app.credits"),
};
const request = async (url: string, init?: RequestInit) => {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  return new Request(`http://x${url}`, { ...init, headers: { Cookie: (await createSessionCookie("pw"))! } });
};
async function post(route: "add" | "works", url: string, fields: Record<string, string>, id = "") {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const { action } = await ROUTES[route]();
  return (action as any)({ request: await request(url, { method: "POST", body: form }), params: { id } });
}
/** The page as text, tags kept. */
async function render(route: keyof typeof ROUTES, url: string, id = ""): Promise<string> {
  const mod = await ROUTES[route]();
  const raw = await (mod.loader as any)({ request: await request(url), params: { id } });
  const loaderData = raw && "data" in raw && "init" in raw ? raw.data : raw;
  const Stub = createRoutesStub([{ path: "*", Component: mod.default as any, id: "r", HydrateFallback: () => null }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: [url], hydrationData: { loaderData: { r: loaderData } } }));
}
const db = async () => (await import("../app/db/client.server")).getDb();
const tables = () => import("../app/db/schema");
const idOf = async (title: string) => {
  const { work } = await tables();
  return (await db()).select().from(work).where(eq(work.title, title)).get()!.id;
};
const addShow = (over: Record<string, string> = {}) => post("add", "/add?kind=screen", { intent: "add_show", tmdbId: "501", through: "2", current: "3", episode: "4", follow: "1", ...over });

test("the Add page offers books or films and shows, and searches the chosen side", async () => {
  const books = await render("add", "/add");
  expect(books).toContain("Movies &amp; TV");
  expect(books).toContain("Add a book by hand");
  const screen = await render("add", "/add?kind=screen&q=harbor");
  expect(screen).toContain("Harbor Lights");
  expect(screen).toContain("show=501");
  expect(screen).not.toContain("Night Ferry");
  expect(screen).not.toContain("Add a book by hand");
  expect(await render("add", "/add?kind=screen&q=ferry")).toContain("Night Ferry");
  expect(await render("add", "/add?kind=screen&q=zzz")).toContain("No results");
});

test("without a token the page says what to set up, and adding by hand still works", async () => {
  vi.stubEnv("FIXTURE_PROVIDERS", "");
  const page = await render("add", "/add?kind=screen&q=harbor");
  expect(page).toContain("TMDB_TOKEN");
  expect(page).toContain("Add by hand");
  expect((await post("add", "/add?kind=screen", { intent: "add_movie", tmdbId: "601", status: "read" })).init.status).toBe(400);
  const res = await post("add", "/add?kind=screen", { intent: "add_screen_by_hand", type: "movie", title: "Quiet Orbit", year: "1984", status: "read" });
  expect(res.headers.get("Location")).toBe(`/works/${await idOf("Quiet Orbit")}`);
});

test("a film is added with a status and its page speaks of watching, with no book links", async () => {
  const res = await post("add", "/add?kind=screen", { intent: "add_movie", tmdbId: "601", status: "read" });
  const id = String(await idOf("Night Ferry"));
  expect(res.headers.get("Location")).toBe(`/works/${id}`);
  for (const query of ["", "?edit=1"]) {
    const page = await render("works", `/works/${id}${query}`, id);
    for (const word of ["Watched", "Want to watch", "https://www.themoviedb.org/movie/601", "About this film"]) expect(page).toContain(word);
    for (const word of ["Goodreads", "Borrow", "ISBN", "Hardcover", "Want to read", "Collection of stories", "Pages", "Episodes"]) expect(page).not.toContain(word);
  }
  expect(await render("add", "/add?kind=screen&q=ferry")).toContain(`/works/${id}`);
  expect((await post("add", "/add?kind=screen", { intent: "add_movie", tmdbId: "999", status: "read" })).init.status).toBe(400);
  await expect(post("add", "/add?kind=screen", { intent: "add_movie", tmdbId: "601", status: "nope" })).resolves.toMatchObject({ init: { status: 400 } });
});

test("a show's form lists its seasons, and adding it leads to its series", async () => {
  const form = await render("add", "/add?kind=screen&show=501");
  for (const word of ["Season 4", "10 episodes", "Follow this show", "Last episode watched"]) expect(form).toContain(word);
  const res = await addShow();
  const { series } = await tables();
  const s = (await db()).select().from(series).get()!;
  expect(res.headers.get("Location")).toBe(`/series/${s.id}`);
  const page = await render("series", `/series/${s.id}`, String(s.id));
  expect(page).toMatch(/Watching now:<\/strong> Season 3, episode 4 of 8/);
  expect(page).toMatch(/Watched up to:<\/strong> Season 2/);
  expect(page).toContain("not watched");
  for (const word of ["Harbor Lights: Season", "Find missing books", "Hardcover", "Reading order", "not in library", "in_progress", "Read up to"]) expect(page).not.toContain(word);
  expect(await render("add", "/add?kind=screen&show=501")).toContain(`/series/${s.id}`);
});

test("answers that make no sense come back as a message", async () => {
  expect(await addShow({ episode: "40" })).toMatchObject({ data: { error: expect.stringContaining("8 episodes") }, init: { status: 400 } });
  expect(await addShow({ through: "x" })).toMatchObject({ init: { status: 400 } });
  expect(await addShow({ tmdbId: "x" })).toMatchObject({ init: { status: 400 } });
  const { work } = await tables();
  expect((await db()).select().from(work).all()).toEqual([]);
});

test("a season's page has its bookmark and episodes, and Now shows it", async () => {
  await addShow();
  const id = String(await idOf("Harbor Lights: Season 3"));
  const page = await render("works", `/works/${id}`, id);
  for (const word of ["Last episode watched", "Watched episode 5", "of 8", "Episodes", "https://www.themoviedb.org/tv/501/season/3"]) expect(page).toContain(word);
  const now = await render("now", "/");
  expect(now).toContain("Watching");
  expect(now).toContain("Watched episode 5");
  expect(await post("works", `/works/${id}`, { intent: "set_episode", episode: "5" }, id)).toEqual({ ok: true });
  expect(await post("works", `/works/${id}`, { intent: "set_episode", episode: "50" }, id)).toMatchObject({ init: { status: 400 } });
  await post("works", `/works/${id}`, { intent: "set_status", status: "read" }, id);
  expect(await render("works", `/works/${id}`, id)).not.toContain("Watched episode");
  expect(await render("now", "/")).toContain("Harbor Lights: Season 4");
});

test("a film already here gets a match from its own page", async () => {
  await post("add", "/add?kind=screen", { intent: "add_screen_by_hand", type: "movie", title: "Night ferry", year: "", status: "read" });
  const id = String(await idOf("Night ferry"));
  expect(await render("works", `/works/${id}`, id)).toContain("Find a match");
  const found = await render("works", `/works/${id}?tmdbQ=ferry`, id);
  expect(found).toContain("Match to Night Ferry, 2021");
  const res = await post("works", `/works/${id}`, { intent: "match_movie", tmdbId: "601" }, id);
  expect(res.headers.get("Location")).toBe(`/works/${id}`);
  const after = await render("works", `/works/${id}`, id);
  expect(after).not.toContain("Find a match");
  expect(after).toContain("2021");
  expect(await render("works", `/works/${id}?edit=1`, id)).toContain("Change match");
});

test("a season already here is matched by choosing its show, then the season", async () => {
  await post("add", "/add?kind=screen", { intent: "add_screen_by_hand", type: "tv", title: "Harbour lights two", year: "", status: "read" });
  const id = String(await idOf("Harbour lights two"));
  expect(await render("works", `/works/${id}?tmdbQ=harbor`, id)).toContain("tmdbShow=501");
  expect(await render("works", `/works/${id}?tmdbQ=harbor&tmdbShow=501`, id)).toContain("Match to Season 2");
  const res = await post("works", `/works/${id}`, { intent: "match_season", tmdbId: "501", season: "2" }, id);
  expect(res.headers.get("Location")).toBe(`/works/${id}`);
});

test("a book's page is as it was", async () => {
  const { work } = await tables();
  const id = String((await db()).insert(work).values({ title: "Salt Roads" }).returning().get().id);
  const page = await render("works", `/works/${id}`, id);
  for (const word of ["Goodreads", "Borrow", "Want to read", "About this book"]) expect(page).toContain(word);
  for (const word of ["TMDB", "Find a match", "watch"]) expect(page).not.toContain(word);
});

test("the credits page names who made Earmark and links to its source", async () => {
  const html = await render("credits", "/credits");
  expect(html).toContain("Made by Aaron Kaminsky.");
  expect(html).toContain('href="https://github.com/aaronkaminsky/earmark"');
});

test("the credits page carries TMDB's notice word for word", async () => {
  expect(await render("credits", "/credits")).toContain("This product uses the TMDB API but is not endorsed or certified by TMDB.");
});
