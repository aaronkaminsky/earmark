import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { HistoryItem } from "../app/lib/netflix";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});
beforeEach(() => { vi.stubEnv("FIXTURE_PROVIDERS", "1"); vi.stubEnv("TMDB_TOKEN", ""); });
afterEach(async () => {
  vi.unstubAllEnvs();
  (await db()).$client.exec("DELETE FROM external_id; DELETE FROM series_work; DELETE FROM library_entry; DELETE FROM consumption_event; DELETE FROM follow; DELETE FROM import_item; DELETE FROM import_batch; DELETE FROM work; DELETE FROM series; DELETE FROM undo_action;");
});

const db = async () => (await import("../app/db/client.server")).getDb();
const request = async (url: string, init?: RequestInit) => {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  return new Request(`http://x${url}`, { ...init, headers: { Cookie: (await createSessionCookie("pw"))! } });
};
const route = () => import("../app/routes/_app.import_.netflix");
async function post(fields: Record<string, string | string[]>) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) form.append(k, one);
  const r = await ((await route()).action as any)({ request: await request("/import/netflix", { method: "POST", body: form }), params: {} });
  return r && "data" in r && "init" in r ? { ...r.data, code: r.init.status } : r;
}
const load = async (query = "") => ((await route()).loader as any)({ request: await request(`/import/netflix${query}`), params: {} });
async function render(query = "") {
  const loaderData = await load(query);
  const Stub = createRoutesStub([{ path: "*", Component: (await route()).default as any, id: "r", HydrateFallback: () => null }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: [`/import/netflix${query}`], hydrationData: { loaderData: { r: loaderData } } }));
}

const season = (number: number | null, episodes: number[], day: string, label = `Season ${number}`) =>
  ({ label, number, episodes, others: 0, seconds: 2400 * episodes.length, first: day, last: day, done: day });
const roads: HistoryItem = { key: "tv|salt roads", name: "Salt Roads", kind: "tv", also: true, sittings: [], seasons: [season(1, [1, 2, 3, 4], "2019-03-02"), season(2, [1], "2020-03-02"), season(null, [1], "2020-04-02", "The Lost Winter")] };
const film = (name: string, day = "2018-03-02", seconds = 6000): HistoryItem => ({ key: `movie|${name.toLowerCase()}`, name, kind: "movie", also: false, sittings: [{ day, seconds }], seasons: [] });
const ITEMS = [roads, film("Salt Years"), film("Night Ferry", "2021-01-01", 600), film("Paper Moons")];

/** Loads the items and waits for their lookups. */
async function loaded(items = ITEMS) {
  const res = await post({ intent: "load", items: JSON.stringify(items) });
  expect(res.headers.get("Location")).toBe("/import/netflix");
  await load();
  await vi.waitFor(async () => expect((await load()).waiting).toBe(0));
}
const rowsOf = async (query: string) => (await load(query)).rows;
const idOf = async (name: string) => {
  const { importItem } = await import("../app/db/schema");
  return String((await db()).select().from(importItem).all().find((r) => JSON.parse(r.raw).name === name)!.id);
};
const names = (rows: { name: string }[]) => rows.map((r) => r.name);

test("signed out, neither the page nor an action answers", async () => {
  const { loader, action } = await route();
  const form = new FormData();
  form.set("intent", "add");
  await expect((loader as any)({ request: new Request("http://x/import/netflix"), params: {} })).rejects.toBeDefined();
  await expect((action as any)({ request: new Request("http://x/import/netflix", { method: "POST", body: form }), params: {} })).rejects.toBeDefined();
});

test("a loaded file is looked up and sorted into piles, latest first", async () => {
  await loaded();
  const page = await load();
  expect(page).toMatchObject({ total: 4, waiting: 0, tab: "yours", counts: { yours: 2, children: 0, barely: 1, unmatched: 1, done: 0 }, years: ["2020", "2018"] });
  expect(page.rows).toMatchObject([
    { name: "Salt Roads", also: true, ticked: true, match: { kind: "tv", year: 2015 }, unplaced: ["The Lost Winter"], places: [1, 2],
      seasons: [{ number: 1, watched: 4, of: 4, status: "read", here: null }, { number: 2, watched: 1, of: 3, stoppedAt: 1, status: "abandoned" }] },
    { name: "Salt Years", ticked: true, film: { status: "read", last: "2018-03-02", times: 1 } },
  ]);
  expect(names(await rowsOf("?pile=yours&year=2018"))).toEqual(["Salt Years"]);
  expect(await rowsOf("?pile=barely")).toMatchObject([{ name: "Night Ferry", ticked: false, film: { status: "abandoned" } }]);
  expect(await rowsOf("?pile=unmatched")).toMatchObject([{ name: "Paper Moons", match: null, ticked: false }]);
  expect(await render("?pile=unmatched")).toContain("Mar 2, 2018");
  const html = await render();
  for (const text of ["Salt Roads", "Also on another profile", "4 of 4 episodes", "stopped at 1", "Pick up again", "The Lost Winter", "Add 2 ticked"]) expect(html).toContain(text);
});

test("a bad upload says so and keeps nothing", async () => {
  expect(await post({ intent: "load", items: "[]" })).toMatchObject({ code: 400, error: expect.stringContaining("Choose the file again") });
  expect((await load()).total).toBe(0);
  const { action } = await route();
  const big = await request("/import/netflix", { method: "POST", body: "x" });
  big.headers.set("content-length", String(9 * 1024 * 1024));
  expect(((await (action as any)({ request: big, params: {} })) as any).init.status).toBe(413);
});

test("choices are kept, and the ones that make no sense are refused", async () => {
  await loaded();
  const id = await idOf("Salt Roads");
  await post({ intent: "tick", id, on: "0" });
  await post({ intent: "choose", id, follow: "1" });
  await post({ intent: "choose", id, season: "2", status: "in_progress" });
  await post({ intent: "choose", id, season: "1", off: "1" });
  await post({ intent: "choose", id, label: "The Lost Winter", season: "2" });
  expect((await rowsOf(""))[0]).toMatchObject({ ticked: false, follow: true, unplaced: [], seasons: [{ number: 1, off: true, status: "read" }, { number: 2, status: "in_progress" }] });
  expect(await post({ intent: "choose", id, label: "The Lost Winter", season: "9" })).toMatchObject({ code: 400 });
  expect(await post({ intent: "choose", id, season: "2", status: "excluded" })).toMatchObject({ code: 400 });
  expect(await post({ intent: "choose", id: "9999", follow: "1" })).toMatchObject({ code: 400 });
  const film = await idOf("Salt Years");
  await post({ intent: "choose", id: film, status: "abandoned" });
  expect((await rowsOf(""))[1]).toMatchObject({ film: { status: "abandoned" } });
  await post({ intent: "tick", id: [id, film], on: "1" });
  expect((await rowsOf("")).map((r: any) => r.ticked)).toEqual([true, true]);
});

test("a row with no match is searched for and matched where it is", async () => {
  await loaded();
  const id = await idOf("Paper Moons");
  expect(await post({ intent: "find", q: "salt" })).toMatchObject({ hits: [{ kind: "tv", id: 502 }, { kind: "movie", id: 602 }] });
  expect(await post({ intent: "find", q: " " })).toMatchObject({ code: 400 });
  expect(await post({ intent: "match", id, kind: "movie", tmdbId: "1" })).toMatchObject({ code: 400 });
  expect(await post({ intent: "match", id, kind: "movie", tmdbId: "602" })).toEqual({ ok: true });
  expect(await rowsOf("?pile=unmatched")).toMatchObject([{ name: "Paper Moons", ticked: true, match: { title: "Salt Years", check: false } }]);
  expect(await post({ intent: "match", id: await idOf("Salt Roads"), kind: "movie", tmdbId: "601" })).toEqual({ ok: true });
  expect((await rowsOf(""))[0]).toMatchObject({ name: "Salt Roads", match: { title: "Night Ferry" }, others: [{ kind: "tv", id: 502 }] });
});

test("ticked rows are added, the rest left out, and Done lists both", async () => {
  await loaded();
  const [roadsId, yearsId, ferryId] = [await idOf("Salt Roads"), await idOf("Salt Years"), await idOf("Night Ferry")];
  expect(await post({ intent: "add", shown: [roadsId, yearsId], ticked: [roadsId] })).toMatchObject({ ok: true });
  expect(names(await rowsOf("?pile=yours"))).toEqual(["Salt Years"]);
  await post({ intent: "leave", shown: [ferryId], ticked: [] });
  const done = await load("?pile=done");
  expect(done.done).toMatchObject([{ name: "Night Ferry", added: false, href: null }, { name: "Salt Roads", added: true, href: expect.stringMatching(/^\/series\/\d+$/) }]);
  expect(await render("?pile=done")).toContain("Put back");
  await post({ intent: "put_back", id: ferryId });
  await vi.waitFor(async () => expect((await load()).waiting).toBe(0));
  expect(names(await rowsOf("?pile=barely"))).toEqual(["Night Ferry"]);
  // What is already in the library says so when it comes up again.
  await post({ intent: "match", id: ferryId, kind: "tv", tmdbId: "502" });
  expect((await rowsOf("?pile=barely"))).toEqual([]);
  expect((await rowsOf("?pile=unmatched")).length + (await rowsOf("?pile=yours")).length).toBeGreaterThan(0);
});

test("a row says what the library already has", async () => {
  const { addMovie } = await import("../app/lib/screen.server");
  addMovie(await db(), { id: 602, title: "Salt Years", releaseDate: "2012-02-03", posterUrl: null, overview: null }, "want_to_read");
  await loaded([film("Salt Years")]);
  expect(await rowsOf("")).toMatchObject([{ film: { here: "want_to_read" } }]);
  expect(await render()).toContain("In your library: Want to watch");
});

test("a page holds 50 rows", async () => {
  await loaded(Array.from({ length: 51 }, (_, i) => film(`Paper Moons ${i + 1}`)));
  const first = await load("?pile=unmatched");
  expect([first.rows.length, first.pages]).toEqual([50, 2]);
  expect((await load("?pile=unmatched&page=2")).rows).toHaveLength(1);
  expect((await load("?pile=unmatched&page=99")).page).toBe(2);
});

test("without a TMDB token the page says what is missing", async () => {
  vi.stubEnv("FIXTURE_PROVIDERS", "");
  await post({ intent: "load", items: JSON.stringify(ITEMS) });
  expect((await load()).configured).toBe(false);
  expect(await render()).toContain("TMDB_TOKEN");
});

test("Import offers the file, and the way back to a review underway", async () => {
  const mod = await import("../app/routes/_app.import");
  const read = async () => (mod.loader as any)({ request: await request("/import"), params: {} });
  expect((await read()).services[0]).toMatchObject({ total: 0, left: 0 });
  await loaded();
  await post({ intent: "leave", shown: [await idOf("Paper Moons")], ticked: [] });
  expect((await read()).services[0]).toMatchObject({ total: 4, left: 3 });
});

test("a season given up on says where, and when", async () => {
  await loaded();
  await post({ intent: "add", shown: [await idOf("Salt Roads")], ticked: [await idOf("Salt Roads")] });
  const { work } = await import("../app/db/schema");
  const id = String((await db()).select().from(work).where(eq(work.title, "Salt Roads: Season 2")).get()!.id);
  const mod = await import("../app/routes/_app.works.$id");
  const raw = await (mod.loader as any)({ request: await request(`/works/${id}`), params: { id } });
  const loaderData = raw && "data" in raw && "init" in raw ? raw.data : raw;
  const Stub = createRoutesStub([{ path: "*", Component: mod.default as any, id: "r", HydrateFallback: () => null }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: [`/works/${id}`], hydrationData: { loaderData: { r: loaderData } } }));
  expect(html).toContain("Stopped at episode 1 of 3 · last watched Mar 2, 2020");
  expect(html).toContain("from Netflix history");
});

test("a likely answer is filled in for the user to confirm, and a near miss is offered", async () => {
  await loaded([film("Salt Years: IMAX"), film("Years")]);
  const [guess, near] = await rowsOf("?pile=unmatched");
  expect(guess).toMatchObject({ name: "Salt Years: IMAX", ticked: false, match: { title: "Salt Years", guess: true } });
  expect(near).toMatchObject({ name: "Years", match: null, others: [{ title: "Salt Years" }] });
  const html = await render("?pile=unmatched");
  expect(html).toContain("Is this it?");
  expect(html).toContain("Perhaps Salt Years");
  const id = await idOf("Salt Years: IMAX");
  await post({ intent: "leave", shown: [id], ticked: [] });
  await post({ intent: "put_back", id });
  await vi.waitFor(async () => expect((await load()).waiting).toBe(0));
  expect((await rowsOf("?pile=unmatched"))[0]).toMatchObject({ ticked: false, match: { guess: true } });
  await post({ intent: "tick", id, on: "1" });
  await post({ intent: "add", shown: [id], ticked: [id] });
  expect((await load("?pile=done")).done).toMatchObject([{ name: "Salt Years: IMAX", added: true }]);
});

test("Prime's page is its own, behind the login, and names Prime", async () => {
  await loaded([film("Salt Years")]);
  const prime = await import("../app/routes/_app.import_.prime");
  await expect((prime.loader as any)({ request: new Request("http://x/import/prime"), params: {} })).rejects.toMatchObject({ status: 302 });
  await expect((prime.action as any)({ request: new Request("http://x/import/prime", { method: "POST", body: new FormData() }), params: {} })).rejects.toMatchObject({ status: 302 });
  const form = new FormData();
  form.set("intent", "load");
  form.set("items", JSON.stringify([film("Paper Moons")]));
  const res = await (prime.action as any)({ request: await request("/import/prime", { method: "POST", body: form }), params: {} });
  expect(res.headers.get("Location")).toBe("/import/prime");
  const page = async () => (prime.loader as any)({ request: await request("/import/prime"), params: {} });
  await vi.waitFor(async () => expect((await page()).waiting).toBe(0));
  const loaderData = await page();
  expect(names(loaderData.rows)).toEqual(["Paper Moons"]);
  expect(names(await rowsOf(""))).toEqual(["Salt Years"]);
  const Stub = createRoutesStub([{ path: "*", Component: prime.default as any, id: "r", HydrateFallback: () => null }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: ["/import/prime"], hydrationData: { loaderData: { r: loaderData } } }));
  expect(html).toContain("Prime Video history");
  expect(html).not.toContain("Netflix");
});

test("Want to watch can be chosen for a season and a film", async () => {
  const wants = [{ ...film("Salt Years", "2022-03-02"), key: "movie|want years" }, { ...roads, key: "tv|want roads", seasons: roads.seasons.slice(0, 2) }];
  await loaded(wants);
  const { importItem } = await import("../app/db/schema");
  const row = async (key: string) => String((await db()).select().from(importItem).all().find((r) => JSON.parse(r.raw).key === key)!.id);
  expect(await post({ intent: "choose", id: await row("movie|want years"), status: "want_to_read" })).toEqual({ ok: true });
  expect(await post({ intent: "choose", id: await row("tv|want roads"), season: "2", status: "want_to_read" })).toEqual({ ok: true });
  const rows = (await load()).rows;
  expect(rows.find((r: any) => r.film?.status === "want_to_read")).toBeDefined();
  expect(rows.flatMap((r: any) => r.seasons).some((s: any) => s.number === 2 && s.status === "want_to_read")).toBe(true);
  expect(await render()).toContain(">Want to watch</option>");
});
