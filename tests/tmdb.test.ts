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

test("a search lists films and shows and leaves people out", async () => {
  answer = json({ results: [
    { id: 1, media_type: "movie", title: "Night Ferry", release_date: "2021-06-04", poster_path: "/p.jpg", overview: "Late." },
    { id: 2, media_type: "person", name: "Night Ferryman" },
    { id: 3, media_type: "tv", name: "Night Ferries", first_air_date: "", poster_path: null, overview: "" },
  ] });
  expect(await source().search("night & day")).toEqual([
    { kind: "movie", id: 1, title: "Night Ferry", year: 2021, posterUrl: "https://image.tmdb.org/t/p/w342/p.jpg", overview: "Late." },
    { kind: "tv", id: 3, title: "Night Ferries", year: null, posterUrl: null, overview: null },
  ]);
  expect(asked[0].url).toContain("query=night%20%26%20day");
});

test("a show comes with its numbered seasons in order, without the specials", async () => {
  answer = json({ id: 5, name: "Harbor Lights", first_air_date: "2019-03-01", seasons: [
    { id: 52, season_number: 2, episode_count: 0, air_date: null },
    { id: 50, season_number: 0, episode_count: 3, air_date: "2018-01-01" },
    { id: 51, season_number: 1, episode_count: 10, air_date: "2019-03-01", overview: "First.", poster_path: "/s1.jpg" },
  ] });
  const show = await source().show(5);
  expect(show).toMatchObject({ id: 5, title: "Harbor Lights", year: 2019 });
  expect(show!.seasons).toEqual([
    { id: 51, number: 1, episodes: 10, releaseDate: "2019-03-01", overview: "First.", posterUrl: "https://image.tmdb.org/t/p/w342/s1.jpg" },
    { id: 52, number: 2, episodes: null, releaseDate: null, overview: null, posterUrl: null },
  ]);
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
