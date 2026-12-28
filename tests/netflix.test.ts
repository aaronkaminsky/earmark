import { afterEach, beforeEach, expect, test } from "vitest";
import { groupHistory, profilesOf, readNetflixCsv, splitTitle, type NetflixRow } from "../app/lib/netflix";

const HEAD = "Duration,Start Time,Bookmark,Latest Bookmark,Profile Name,Country,Supplemental Video Type,Attributes,Device Type,Title";
const line = (title: string, o: { at?: string; took?: string; profile?: string; extra?: string } = {}) =>
  `${o.took ?? "00:40:00"},${o.at ?? "2019-03-02 18:00:00"},00:40:00,00:40:00,${o.profile ?? "Ann"},US (United States),${o.extra ?? ""},Autoplayed: user action: None; ,TV,"${title.replaceAll('"', '""')}"`;
const rowsOf = (...lines: string[]): NetflixRow[] => {
  const r = readNetflixCsv([HEAD, ...lines].join("\n"));
  if ("error" in r) throw new Error(r.error);
  return r.rows;
};
const only = (rows: NetflixRow[]) => {
  const { items } = groupHistory(rows, "Ann");
  expect(items).toHaveLength(1);
  return items[0];
};

const zone = process.env.TZ;
beforeEach(() => { process.env.TZ = "America/Los_Angeles"; });
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

test("a file is read with its quotes, commas and line ends", () => {
  const text = `\uFEFF${HEAD}\r\n${line('Fog, or "Haze"', { took: "01:02:03" })}\r\n${line("Salt\nRoads", { extra: "TRAILER" })}\r\n`;
  expect(readNetflixCsv(text)).toEqual({ rows: [
    { profile: "Ann", title: 'Fog, or "Haze"', at: "2019-03-02 18:00:00", seconds: 3723, extra: false },
    { profile: "Ann", title: "Salt\nRoads", at: "2019-03-02 18:00:00", seconds: 2400, extra: true },
  ] });
  expect(readNetflixCsv(HEAD)).toEqual({ rows: [] });
});

test("another file is refused, and a line cut short is left out", () => {
  const error = { error: "That doesn't look like Netflix's viewing activity. Choose ViewingActivity.csv." };
  expect(readNetflixCsv("Title,Date\nFog,1/1/19")).toEqual(error);
  expect(readNetflixCsv("")).toEqual(error);
  expect(rowsOf(line("Fog"), "00:40:00,2019-03-0").map((r) => r.title)).toEqual(["Fog"]);
});

test("profiles are listed with the busiest first", () => {
  expect(profilesOf(rowsOf(line("Fog", { profile: "Bo" }), line("Fog"), line("Night Ferry")))).toEqual([{ name: "Ann", count: 2 }, { name: "Bo", count: 1 }]);
});

test.each([
  ["Harbor Lights: Season 2: The Pier (Episode 4)", "Harbor Lights", "Season 2", 2, 4, "The Pier"],
  ["Harbor Lights: Series 2: The Pier (Episode 4)", "Harbor Lights", "Series 2", 2, 4, "The Pier"],
  ["Harbor Lights: Volume 2: The Pier (Episode 4)", "Harbor Lights", "Volume 2", 2, 4, "The Pier"],
  ["Harbor Lights: Part 2: The Pier (Episode 4)", "Harbor Lights", "Part 2", 2, 4, "The Pier"],
  ["Harbor Lights: Book 2: The Pier (Episode 4)", "Harbor Lights", "Book 2", 2, 4, "The Pier"],
  ["Harbor Lights: Chapter 2: The Pier (Episode 4)", "Harbor Lights", "Chapter 2", 2, 4, "The Pier"],
  ["Harbor Lights: Collection 2: The Pier (Episode 4)", "Harbor Lights", "Collection 2", 2, 4, "The Pier"],
  ["Fog: Limited Series: One (Episode 1)", "Fog", "Limited Series", null, 1, "One"],
  ["Harbor: Lights: Season 1: A: B (Episode 2)", "Harbor: Lights", "Season 1", 1, 2, "A: B"],
  ["Harbor Lights: The Lost Year: Tide (Episode 3)", "Harbor Lights", "The Lost Year", null, 3, "Tide"],
  ["Harbor Lights:  1: Tide (Episode 3)", "Harbor Lights", "1", 1, 3, "Tide"],
  ["Harbor Lights: Tide (Episode 3)", "Harbor Lights", "", null, 3, "Tide"],
  ["Harbor Lights: Season 1: Tide", "Harbor Lights", "Season 1", 1, null, "Tide"],
])("%s is television", (title, name, label, season, episode, episodeTitle) => {
  expect(splitTitle(title)).toEqual({ kind: "tv", name, label, season, episode, episodeTitle });
});

test("anything else is a film", () => {
  for (const name of ["Night Ferry", "Night Ferry: Part 2", "Fog: Chapter 2: The Return"]) expect(splitTitle(name)).toEqual({ kind: "movie", name });
  expect(splitTitle(": Season 1: Tide (Episode 1)")).toMatchObject({ kind: "tv", season: 1, episode: 1 });
});

test("a show's episodes become one item, by season", () => {
  const item = only(rowsOf(
    line("Harbor Lights: Season 1: One (Episode 1)", { at: "2019-03-02 18:00:00" }),
    line("Harbor Lights: Season 1: Two (Episode 2)", { at: "2019-03-05 18:00:00" }),
    line("Harbor Lights: Season 1: One (Episode 1)", { at: "2020-01-09 18:00:00" }),
    line("Harbor Lights: Season 2: Extra", { at: "2021-01-09 18:00:00" }),
  ));
  expect(item).toEqual({
    key: "tv|harbor lights", name: "Harbor Lights", kind: "tv", also: false, sittings: [],
    seasons: [
      { label: "Season 1", number: 1, episodes: [1, 2], others: 0, seconds: 7200, first: "2019-03-02", last: "2020-01-09", done: "2019-03-05" },
      { label: "Season 2", number: 2, episodes: [], others: 1, seconds: 2400, first: "2021-01-09", last: "2021-01-09", done: "2021-01-09" },
    ],
  });
});

test("an oddly named season joins its show when the show's name is known from another row", () => {
  const item = only(rowsOf(line("Harbor: Lights: Season 1: One (Episode 1)"), line("Harbor: Lights: The Lost Year: Tide: Out (Episode 2)")));
  expect(item).toMatchObject({ name: "Harbor: Lights", seasons: [{ label: "Season 1" }, { label: "The Lost Year", number: null, episodes: [2] }] });
});

test("a film keeps a sitting for each day", () => {
  const rows = rowsOf(line("Night Ferry", { at: "2019-03-03 03:00:00" }), line("Night Ferry", { at: "2019-03-03 05:00:00" }), line("Night Ferry", { at: "2020-06-01 20:00:00" }));
  // Three in the morning UTC is still the evening before in Los Angeles.
  expect(only(rows)).toMatchObject({ kind: "movie", seasons: [], sittings: [{ day: "2019-03-02", seconds: 4800 }, { day: "2020-06-01", seconds: 2400 }] });
});

test("trailers and things watched for a moment are dropped and counted", () => {
  const { items, extras, tooShort } = groupHistory(rowsOf(
    line("Fog", { extra: "TRAILER" }), line("Fog", { took: "00:04:59" }),
    line("Harbor Lights: Season 1: One (Episode 1)", { took: "00:02:30" }), line("Harbor Lights: Season 1: One (Episode 1)", { took: "00:02:30" }),
    line("Harbor Lights: Season 1: Two (Episode 2)", { took: "00:01:00" }),
  ), "Ann");
  expect(items.map((i) => [i.name, i.seasons[0].episodes])).toEqual([["Harbor Lights", [1]]]);
  expect([extras, tooShort]).toEqual([1, 2]);
});

test("a title is marked when another profile watched it too, but not for that profile's trailers", () => {
  const { items } = groupHistory(rowsOf(
    line("Fog"), line("Night Ferry"), line("Fog", { profile: "Bo" }), line("Night Ferry", { profile: "Bo", extra: "TRAILER" }), line("Salt Roads", { profile: "Bo" }),
  ), "Ann");
  expect(items.map((i) => [i.name, i.also])).toEqual([["Fog", true], ["Night Ferry", false]]);
});
