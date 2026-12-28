import { expect, test } from "vitest";
import { filmOf, isTicked, pileOf, seasonsOf, type Match } from "../app/lib/history";
import type { HistoryItem, HistorySeason } from "../app/lib/netflix";
import type { ScreenMovie, ScreenShow } from "../app/providers/types";

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const watched = (label: string, number: number | null, episodes: number[], more: Partial<HistorySeason> = {}): HistorySeason =>
  ({ label, number, episodes, others: 0, seconds: 2400 * episodes.length, first: "2019-03-02", last: "2019-04-02", done: "2019-04-01", ...more });
const tv = (...seasons: HistorySeason[]): HistoryItem => ({ key: "tv|harbor lights", name: "Harbor Lights", kind: "tv", also: false, sittings: [], seasons });
const film = (...sittings: [string, number][]): HistoryItem =>
  ({ key: "movie|fog", name: "Fog", kind: "movie", also: false, sittings: sittings.map(([day, minutes]) => ({ day, seconds: minutes * 60 })), seasons: [] });
const show = (counts: (number | null)[], more: Partial<ScreenShow> = {}): ScreenShow => ({
  id: 5, title: "Harbor Lights", year: 2019, posterUrl: null, overview: null, genres: [18],
  seasons: counts.map((episodes, i) => ({ id: 50 + i, number: i + 1, episodes, name: `Season ${i + 1}`, releaseDate: null, posterUrl: null, overview: null })), ...more,
});
const fog = (more: Partial<ScreenMovie> = {}): ScreenMovie => ({ id: 9, title: "Fog", releaseDate: null, posterUrl: null, overview: null, genres: [18], runtime: 90, ...more });
const base = { at: "2026-01-01T00:00:00.000Z", check: false, others: [] };
const asShow = (s: ScreenShow): Match => ({ ...base, kind: "tv", show: s });
const asFilm = (m: ScreenMovie): Match => ({ ...base, kind: "movie", movie: m });
const none: Match = { ...base, kind: null };
const first = (item: HistoryItem, s: ScreenShow, choice = {}) => seasonsOf(item, s, choice).seasons[0];

test.each([
  [3, 3, "read"], [3, 2, "abandoned"], [4, 3, "read"], [9, 8, "read"], [9, 7, "abandoned"], [10, 8, "read"], [10, 7, "abandoned"], [null, 7, "abandoned"],
])("of %s episodes, %i watched is %s", (of, n, status) => {
  expect(first(tv(watched("Season 1", 1, upTo(n))), show([of]))).toMatchObject({ number: 1, watched: n, of, stoppedAt: n, status });
});

test("episodes with no number count, but say nothing about where it stopped", () => {
  expect(first(tv(watched("Season 1", 1, [], { others: 4 })), show([10]))).toMatchObject({ watched: 4, stoppedAt: null, status: "abandoned" });
});

test("episode numbers TMDB doesn't have give no stopping point", () => {
  expect(first(tv(watched("Season 1", 1, [11, 12])), show([10]))).toMatchObject({ watched: 2, stoppedAt: null });
  expect(first(tv(watched("Season 1", 1, upTo(14))), show([10]))).toMatchObject({ watched: 10, status: "read" });
});

test("two labels for one season are one season", () => {
  const item = tv(watched("Season 1", 1, [1, 2, 3, 4, 5]), watched("Part 1", 1, [5, 6, 7, 8, 9, 10], { first: "2018-01-01", last: "2020-01-01", done: "2020-01-01" }));
  expect(seasonsOf(item, show([10]), {})).toEqual({ unplaced: [], seasons: [
    { number: 1, watched: 10, of: 10, stoppedAt: 10, status: "read", off: false, first: "2018-01-01", last: "2020-01-01", done: "2020-01-01" },
  ] });
});

test("a season is placed by the user, its number, its name, or by being the only one", () => {
  const named = show([10, 8]);
  named.seasons[1].name = "The Lost Year";
  const item = tv(watched("Season 1", 1, [1]), watched("The Lost Year", null, [1]), watched("Bonus", null, [1]), watched("Season 7", 7, [1]));
  expect(seasonsOf(item, named, {})).toMatchObject({ seasons: [{ number: 1 }, { number: 2 }], unplaced: ["Bonus", "Season 7"] });
  expect(seasonsOf(item, named, { places: { Bonus: 2, "Season 7": 9 } })).toMatchObject({ seasons: [{ number: 1 }, { number: 2, watched: 1 }], unplaced: ["Season 7"] });
  expect(seasonsOf(tv(watched("Limited Series", null, [1])), show([6]), {}).seasons).toMatchObject([{ number: 1 }]);
});

test("a season's status and whether it is added are the user's to change", () => {
  expect(first(tv(watched("Season 1", 1, [1, 2, 3, 4])), show([10]), { seasons: { 1: { status: "in_progress", off: true } } })).toMatchObject({ status: "in_progress", off: true, stoppedAt: 4 });
});

test("a film is watched from two thirds of its length, or 40 minutes when that isn't known", () => {
  expect(filmOf(film(["2019-01-01", 60]), fog(), {}).status).toBe("read");
  expect(filmOf(film(["2019-01-01", 59]), fog(), {}).status).toBe("abandoned");
  expect(filmOf(film(["2019-01-01", 40]), fog({ runtime: null }), {}).status).toBe("read");
  expect(filmOf(film(["2019-01-01", 39]), fog({ runtime: null }), {}).status).toBe("abandoned");
  expect(filmOf(film(["2019-01-01", 59]), fog(), { status: "read" }).status).toBe("read");
});

test("sittings within 30 days are one viewing, and dipping back in is none", () => {
  const item = film(["2019-01-01", 40], ["2019-01-20", 40], ["2020-01-01", 6], ["2021-01-01", 80]);
  expect(filmOf(item, fog(), {})).toEqual({ status: "read", viewings: ["2019-01-20", "2021-01-01"], first: "2019-01-01", last: "2021-01-01" });
  expect(filmOf(film(["2019-01-01", 40], ["2020-01-01", 40]), fog(), {}).viewings).toEqual(["2020-01-01"]);
  expect(filmOf(film(["2019-01-01", 10]), fog(), { status: "read" }).viewings).toEqual(["2019-01-01"]);
});

test("what Netflix calls a film can be a show, and the reverse", () => {
  expect(seasonsOf(film(["2019-01-01", 40]), show([1]), {}).seasons).toMatchObject([{ number: 1, watched: 1, first: "2019-01-01" }]);
  expect(filmOf(tv(watched("Season 1", 1, [1, 2])), fog(), {})).toMatchObject({ status: "read", viewings: ["2019-04-02"] });
});

test("each title goes in one pile, the lower one where two fit", () => {
  const kids = { genres: [16, 10762] };
  expect(pileOf(tv(watched("Season 1", 1, [1, 2])), asShow(show([10])), {})).toBe("yours");
  expect(pileOf(tv(watched("Season 1", 1, [1, 2])), asShow(show([10], kids)), {})).toBe("children");
  expect(pileOf(tv(watched("Season 1", 1, [1])), asShow(show([10], kids)), {})).toBe("barely");
  expect(pileOf(tv(watched("Season 9", 9, [1])), asShow(show([10, 10], kids)), {})).toBe("unmatched");
  expect(pileOf(tv(watched("Season 1", 1, [1])), none, {})).toBe("unmatched");
  expect(pileOf(film(["2019-01-01", 80]), asFilm(fog()), {})).toBe("yours");
  expect(pileOf(film(["2019-01-01", 80]), asFilm(fog({ genres: [10751, 16] })), {})).toBe("children");
  expect(pileOf(film(["2019-01-01", 80]), asFilm(fog({ genres: [10751] })), {})).toBe("yours");
  expect(pileOf(film(["2019-01-01", 30]), asFilm(fog({ genres: [10751, 16] })), {})).toBe("barely");
});

test("only what is probably the user's starts ticked, and a row matched by hand stays put, ticked", () => {
  expect((["yours", "children", "barely", "unmatched"] as const).map((p) => isTicked(p, {}))).toEqual([true, false, false, false]);
  expect([isTicked("yours", { tick: false }), isTicked("barely", { tick: true })]).toEqual([false, true]);
  const matched = pileOf(film(["2019-01-01", 80]), asFilm(fog()), { stay: true });
  expect([matched, isTicked(matched, { stay: true })]).toEqual(["unmatched", true]);
});

test("a guess waits with the unmatched, unticked", () => {
  const guess: Match = { ...asFilm(fog()), guess: true };
  const pile = pileOf(film(["2019-01-01", 80]), guess, {});
  expect([pile, isTicked(pile, {}), isTicked(pile, { tick: true })]).toEqual(["unmatched", false, true]);
});

test("a season that wasn't out yet when it was watched has another number at TMDB", () => {
  const s = show([10, 10]);
  s.seasons[0].releaseDate = "2010-01-01";
  s.seasons[1].releaseDate = "2023-01-01";
  const item = tv(watched("Season 1", 1, upTo(10)), watched("Season 2", 2, upTo(10)));
  expect(seasonsOf(item, s, {})).toMatchObject({ seasons: [{ number: 1 }], unplaced: ["Season 2"] });
  expect(seasonsOf(item, s, { places: { "Season 2": 2 } })).toMatchObject({ seasons: [{ number: 1 }, { number: 2 }], unplaced: [] });
});
