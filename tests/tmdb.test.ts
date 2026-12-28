import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { providerCache } from "../app/db/schema";
import { getScreenSource } from "../app/providers/index.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
import "./no-waiting";

const TOKEN = "secret-token-123";
let answer: (url: string) => Response;
let asked: { url: string; auth: string | null }[];

beforeEach(() => {
  asked = [];
  vi.stubEnv("TMDB_TOKEN", TOKEN);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push({ url, auth: new Headers(init.headers).get("Authorization") });
    return answer(url);
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const json = (body: unknown) => () => Response.json(body);
const source = (db = createTestDb()) => getScreenSource(db)!;

test("without a token there is no source", () => {
  vi.stubEnv("TMDB_TOKEN", " ");
  expect(getScreenSource(createTestDb())).toBeNull();
});

/** Answers each search by its kind and year; anything not listed has no results. */
const searches = (results: Record<string, unknown[]>) => (url: string) => {
  const u = new URL(url);
  const year = u.searchParams.get("primary_release_year") ?? u.searchParams.get("first_air_date_year");
  return Response.json({ results: results[[u.pathname.split("/").at(-1), u.searchParams.get("query"), year].filter(Boolean).join(" ")] ?? [] });
};
const film = (id: number, title: string, year = 2000) => ({ id, title, release_date: `${year}-06-04` });
const series = (id: number, name: string, year = 2000) => ({ id, name, first_air_date: `${year}-06-04` });
const found = async (...args: Parameters<ReturnType<typeof source>["search"]>) => (await source().search(...args)).map((h) => `${h.kind} ${h.id}`);

test("a search lists films and shows", async () => {
  answer = searches({
    "movie night & day": [{ id: 1, title: "Night Ferry", release_date: "2021-06-04", poster_path: "/p.jpg", overview: "Late." }],
    "tv night & day": [{ id: 3, name: "Night Ferries", first_air_date: "", poster_path: null, overview: "" }],
  });
  expect(await source().search("night & day")).toEqual([
    { kind: "movie", id: 1, title: "Night Ferry", year: 2021, posterUrl: "https://image.tmdb.org/t/p/w342/p.jpg", overview: "Late." },
    { kind: "tv", id: 3, title: "Night Ferries", year: null, posterUrl: null, overview: null },
  ]);
  expect(asked).toHaveLength(2);
});

test("a short title is not crowded out by longer ones: exact names come first", async () => {
  answer = searches({
    "movie Fog": [film(1, "Fog Harbor"), film(2, "Fog"), film(3, "Fog of Salt")],
    "tv Fog": [series(1, "Fog Patrol"), series(4, "The Fog")],
  });
  expect(await found("Fog")).toEqual(["movie 2", "tv 4", "movie 1", "tv 1", "movie 3"]);
});

test("a year at the end narrows the search, and a title that ends in a year is still found", async () => {
  answer = searches({
    "movie Fog 1988": [film(9, "Fog", 1988), film(1, "Fog Harbor", 1988)],
    "tv Fog 1988": [series(9, "Fog Patrol", 1988)],
  });
  const plain = answer;
  expect(await found("Fog 1988")).toEqual(["movie 9", "tv 9", "movie 1"]);
  expect(await found("Fog (1988)")).toEqual(["movie 9", "tv 9", "movie 1"]);
  asked = [];
  answer = (url) => (url.includes("year=") ? Response.json({ results: [] }) : plain(url));
  expect(await found("Fog 1988")).toEqual(["movie 9", "tv 9", "movie 1"]);
  asked = [];
  await found("Orbit 2999");
  expect(asked.filter((a) => a.url.includes("year="))).toEqual([]);
});

test("matching a film asks only for films, and for its own year first", async () => {
  answer = searches({ "movie Fog 1988": [film(9, "Fog", 1988)], "movie Fog": [film(2, "Fog", 1970), film(9, "Fog", 1988)] });
  expect(await found("Fog", { kind: "movie", year: 1988 })).toEqual(["movie 9", "movie 2"]);
  expect(asked.every((a) => a.url.includes("/search/movie"))).toBe(true);
});

test("a show comes with its numbered seasons in order, without the specials", async () => {
  answer = json({ id: 5, name: "Harbor Lights", first_air_date: "2019-03-01", genres: [{ id: 16, name: "Animation" }, { id: 10762, name: "Kids" }], seasons: [
    { id: 52, season_number: 2, episode_count: 0, air_date: null },
    { id: 50, season_number: 0, episode_count: 3, air_date: "2018-01-01" },
    { id: 51, season_number: 1, name: "The First", episode_count: 10, air_date: "2019-03-01", overview: "First.", poster_path: "/s1.jpg" },
  ] });
  const show = await source().show(5);
  expect(show).toMatchObject({ id: 5, title: "Harbor Lights", year: 2019, genres: [16, 10762] });
  expect(show!.seasons).toEqual([
    { id: 51, number: 1, episodes: 10, name: "The First", releaseDate: "2019-03-01", overview: "First.", posterUrl: "https://image.tmdb.org/t/p/w342/s1.jpg" },
    { id: 52, number: 2, episodes: null, name: null, releaseDate: null, overview: null, posterUrl: null },
  ]);
});

test("a film says which collection it is in, and a collection lists its films", async () => {
  answer = json({ id: 1, title: "Night Ferry", release_date: "2021-06-04", belongs_to_collection: { id: 70, name: "Night Ferry Collection" }, genres: [{ id: 18, name: "Drama" }], runtime: 95 });
  expect(await source().movie(1)).toMatchObject({ id: 1, collectionId: 70, genres: [18], runtime: 95 });
  answer = json({ id: 2, title: "Fog", release_date: "", runtime: 0 });
  expect(await source().movie(2)).toMatchObject({ collectionId: null, releaseDate: null, genres: [], runtime: null });
  answer = json({ id: 70, parts: [{ id: 1, title: "Night Ferry", release_date: "2021-06-04" }, { id: 3, title: "Night Ferry Returns", release_date: "", overview: "Later." }] });
  expect(await source().collection!(70)).toEqual([
    { id: 1, title: "Night Ferry", releaseDate: "2021-06-04", posterUrl: null, overview: null },
    { id: 3, title: "Night Ferry Returns", releaseDate: null, posterUrl: null, overview: "Later." },
  ]);
  expect(asked.at(-1)!.url).toBe("https://api.themoviedb.org/3/collection/70");
});

test("a number TMDB doesn't know is null", async () => {
  answer = () => new Response("{}", { status: 404 });
  expect(await source().movie(9)).toBeNull();
  expect(await source().show(9)).toBeNull();
});

test("the token goes in the header, and never in an address, the cache or an error", async () => {
  const db = createTestDb();
  answer = json({ id: 1, title: "Night Ferry", release_date: "2021-06-04" });
  await source(db).movie(1);
  expect(asked).toEqual([{ url: "https://api.themoviedb.org/3/movie/1", auth: `Bearer ${TOKEN}` }]);
  const cached = db.select().from(providerCache).all();
  expect(cached).toHaveLength(1);
  expect(JSON.stringify(cached)).not.toContain(TOKEN);
  answer = () => new Response("no", { status: 401 });
  const refused = await source(db).search("x").catch((e) => e);
  expect(refused).toBeInstanceOf(ProviderUnavailableError);
  expect(String(refused)).not.toContain(TOKEN);
});
