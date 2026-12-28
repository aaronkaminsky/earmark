import { afterEach, beforeEach, expect, test } from "vitest";
import { groupPrime, readPrimeCsv } from "../app/lib/prime";

const HEAD = "City,Material Type Description,Playback Start Datetime (UTC),Seconds Viewed,Stream Type,Title,Zipcode";
type Over = { at?: string; seconds?: string; material?: string; stream?: string };
const line = (title: string, o: Over = {}) =>
  `Fogtown,${o.material ?? "Full"},${o.at ?? "2019-03-02T18:00:00Z"},${o.seconds ?? "2400.50000"},${o.stream ?? "VOD"},"${title.replaceAll('"', '""')}",00000`;
const read = (...lines: string[]) => {
  const r = readPrimeCsv([HEAD, ...lines].join("\n"));
  if ("error" in r) throw new Error(r.error);
  return r.rows;
};
const group = (...lines: string[]) => groupPrime(read(...lines));
const shape = (...titles: string[]) => group(...titles.map((t) => line(t))).items.map((i) => [i.kind, i.name, i.seasons.map((s) => [s.label, s.number, s.names])]);

const zone = process.env.TZ;
beforeEach(() => { process.env.TZ = "America/Los_Angeles"; });
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

test("another file is refused, and an empty one has no rows", () => {
  expect(readPrimeCsv("Title,Date\nFog,1/1/19")).toMatchObject({ error: expect.stringContaining("Viewing History.csv") });
  expect(readPrimeCsv(HEAD)).toEqual({ rows: [] });
});

test("only what the review needs is taken from a row", () => {
  expect(read(line("Fog"))).toEqual([{ title: "Fog", at: "2019-03-02T18:00:00Z", seconds: 2400, extra: false }]);
});

test("rows with no title are dropped; promos, trailers, shorts and live streams are counted apart", () => {
  const { items, extras } = group(line("Fog"), line("Not available", { seconds: "Not available" }), line("Haze", { material: "Promo" }), line("Mist", { material: "Trailer" }),
    line("Rain", { material: "Short", stream: "SHORT" }), line("Regatta", { material: "Live", stream: "LIVE_EVENT" }), line("News", { material: "Live", stream: "LINEAR_TV" }),
    line("Dew", { material: "Not available" }));
  expect(items.map((i) => i.name)).toEqual(["Fog", "Dew"]);
  expect(extras).toBe(5);
});

test("a film's sittings are added up by local day, and little of one doesn't count", () => {
  const { items, tooShort } = group(line("Fog", { at: "2019-03-03T02:00:00Z", seconds: "200" }), line("Fog", { at: "2019-03-02T20:00:00Z", seconds: "200" }),
    line("Fog", { at: "2019-03-04T20:00:00Z", seconds: "3000" }), line("Haze", { seconds: "299" }));
  expect(items).toEqual([{ key: "movie|fog", name: "Fog", kind: "movie", also: false, seasons: [], sittings: [{ day: "2019-03-02", seconds: 400 }, { day: "2019-03-04", seconds: 3000 }] }]);
  expect(tooShort).toBe(1);
});

test("the ways a season is worded are one show, and one season each", () => {
  expect(shape("One-Harbor Lights - Season 1", "Two-Harbor Lights – Season 1", "Three-Harbor Lights Season 1", "Four-Harbor Lights: The Complete First Season",
    "Five-HARBOR LIGHTS - SEASON 2 (4K UHD)", "Six-Harbor Lights - Season 03A", "Seven-Harbor Lights, Season 4")).toEqual([["tv", "Harbor Lights", [
    ["Season 1", 1, ["One", "Two", "Three", "Four"]], ["Season 2", 2, ["Five"]], ["Season 3", 3, ["Six"]], ["Season 4", 4, ["Seven"]],
  ]]]);
});

test("hyphens in episode and show names are told apart by what other titles share", () => {
  expect(shape("The Tide-Harbor Lights - Season 1", "Low-Lights-Harbor Lights - Season 1")).toEqual([["tv", "Harbor Lights", [["Season 1", 1, ["The Tide", "Low-Lights"]]]]]);
  expect(shape("Dawn-Salt-Fog - Season 1", "Dusk-Salt-Fog - Season 1")).toEqual([["tv", "Salt-Fog", [["Season 1", 1, ["Dawn", "Dusk"]]]]]);
  // Another season is enough to know the show by.
  expect(shape("The Tide-Harbor Lights - Season 1", "Low-Lights-Harbor Lights - Season 2")[0][2]).toEqual([["Season 1", 1, ["The Tide"]], ["Season 2", 2, ["Low-Lights"]]]);
});

test("a show with no season needs two titles that share it", () => {
  expect(shape("Dawn-Night Ferry", "Dusk-Night Ferry")).toEqual([["tv", "Night Ferry", [["", null, ["Dawn", "Dusk"]]]]]);
  expect(shape("Tin-Whistle Winter")).toEqual([["movie", "Tin-Whistle Winter", []]]);
  expect(shape("Salt-Man", "Fog-Man")).toEqual([["movie", "Salt-Man", []], ["movie", "Fog-Man", []]]);
});

test("a title said twice is a film", () => {
  expect(shape("Ann Lee: Live-Ann Lee: Live", "Bo Lee: Live-Bo Lee: Live (4K UHD)", "Cy Lee: Live-Cy Lee: Live - Season 1")).toEqual([
    ["movie", "Ann Lee: Live", []], ["movie", "Bo Lee: Live", []], ["movie", "Cy Lee: Live", []]]);
});

test("a first episode named for its show is an episode when the show has others", () => {
  expect(shape("Harbor Lights-Harbor Lights - Season 1", "The Reef-Harbor Lights - Season 1")).toEqual([["tv", "Harbor Lights", [["Season 1", 1, ["Harbor Lights", "The Reef"]]]]]);
});

test("an episode seen twice, or spelled two ways, is one, done on the day it was first seen", () => {
  const { items } = group(line('"The Tide"-Harbor Lights - Season 1', { at: "2019-03-02T18:00:00Z" }), line("The Tide-Harbor Lights – Season 1", { at: "2020-03-02T18:00:00Z" }),
    line("The Reef-Harbor Lights - Season 1", { at: "2019-03-05T18:00:00Z", seconds: "1000" }), line("Barely-Harbor Lights - Season 1", { seconds: "20" }));
  expect(items[0].seasons).toEqual([{ label: "Season 1", number: 1, episodes: [], others: 2, names: ['"The Tide"', "The Reef"], seconds: 5800, first: "2019-03-02", last: "2020-03-02", done: "2019-03-05" }]);
});
