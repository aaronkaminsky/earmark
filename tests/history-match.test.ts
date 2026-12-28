import { eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { importItem } from "../app/db/schema";
import type { Match } from "../app/lib/history";
import { isHistoryMatchRunning, matchItem, maybeStartHistoryMatch, runHistoryMatch } from "../app/lib/history-match.server";
import { stageHistory } from "../app/lib/history.server";
import type { HistoryItem } from "../app/lib/netflix";
import { refreshScreen } from "../app/lib/screen.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
import type { ScreenHit, ScreenMovie, ScreenShow, ScreenSource } from "../app/providers/types";

type TestDb = ReturnType<typeof createTestDb>;
const NOW = new Date("2026-06-01T12:00:00Z");
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const facts = { releaseDate: null, posterUrl: null, overview: null };
const movie = (id: number, title: string): ScreenMovie => ({ id, title, ...facts });
const show = (id: number, title: string): ScreenShow => ({ id, title, year: 2019, posterUrl: null, overview: null, seasons: [{ id: 1, number: 1, episodes: 10, ...facts }] });
const item = (name: string, kind: "movie" | "tv" = "movie"): HistoryItem => ({
  key: `${kind}|${name.toLowerCase()}`, name, kind, also: false, sittings: kind === "movie" ? [{ day: "2019-01-01", seconds: 6000 }] : [],
  seasons: kind === "tv" ? [{ label: "Season 1", number: 1, episodes: [1, 2], others: 0, seconds: 4800, first: "2019-01-01", last: "2019-01-02", done: "2019-01-02" }] : [],
});
/** Finds by part of a title, as TMDB does, and notes what it was asked. */
function sourceOf(movies: ScreenMovie[], shows: ScreenShow[] = [], asked: string[] = []): ScreenSource {
  const hit = (kind: ScreenHit["kind"]) => (x: ScreenMovie | ScreenShow): ScreenHit =>
    ({ kind, id: x.id, title: x.title, year: "year" in x ? x.year : Number(x.releaseDate?.slice(0, 4) ?? 2019), posterUrl: null, overview: "Long." });
  return {
    name: "tmdb",
    async search(q, { kind } = {}) {
      asked.push(`${kind} ${q}`);
      return (kind === "movie" ? movies.map(hit("movie")) : shows.map(hit("tv"))).filter((h) => h.title.toLowerCase().includes(q.toLowerCase()));
    },
    async movie(id) { asked.push(`movie ${id}`); return movies.find((m) => m.id === id) ?? null; },
    async show(id) { asked.push(`show ${id}`); return shows.find((s) => s.id === id) ?? null; },
  };
}
const row = (db: TestDb, id = 1) => { const r = db.select().from(importItem).where(eq(importItem.id, id)).get()!; return { ...r, match: r.candidates ? JSON.parse(r.candidates) as Match : null }; };

test("a title is matched when the names agree", async () => {
  expect(await matchItem(sourceOf([movie(1, "Fog Harbor"), movie(2, "The Fog")]), item("Fog"), null, NOW)).toEqual({
    at: NOW.toISOString(), kind: "movie", movie: movie(2, "The Fog"), check: false,
    others: [{ kind: "movie", id: 1, title: "Fog Harbor", year: 2019, posterUrl: null, overview: null }],
  });
  expect(await matchItem(sourceOf([], [show(5, "Harbor Lights")]), item("Harbor Lights (U.K.)", "tv"), null, NOW)).toMatchObject({ kind: "tv", show: { id: 5 } });
});

test("two of the same name take the first and ask for a check", async () => {
  expect(await matchItem(sourceOf([movie(1, "Fog"), movie(2, "Fog")]), item("Fog"), null, NOW)).toMatchObject({ check: true, movie: { id: 1 }, others: [{ id: 2 }] });
});

test("a near miss is only offered", async () => {
  expect(await matchItem(sourceOf([movie(1, "Fog Harbor")]), item("Fog"), null, NOW)).toMatchObject({ kind: null, others: [{ id: 1 }] });
});

test("a film found only as a show is that show, to be checked, and the reverse", async () => {
  expect(await matchItem(sourceOf([], [show(5, "Fog")]), item("Fog"), null, NOW)).toMatchObject({ kind: "tv", check: true });
  expect(await matchItem(sourceOf([movie(1, "Fog")]), item("Fog", "tv"), null, NOW)).toMatchObject({ kind: "movie", check: true });
});

test("one already matched is asked for by its number", async () => {
  const asked: string[] = [];
  expect(await matchItem(sourceOf([movie(1, "Fog"), movie(2, "Haze")], [], asked), item("Fog"), { kind: "movie", id: 2 }, NOW)).toMatchObject({ kind: "movie", movie: { id: 2 }, check: false });
  expect(asked).toEqual(["movie 2"]);
});

test("everything waiting is looked up, and an outage leaves the rest for next time", async () => {
  const db = createTestDb();
  stageHistory(db, "netflix", ["Fog", "Haze", "Mist"].map((n) => item(n)));
  const all = sourceOf([movie(1, "Fog"), movie(2, "Haze")]);
  const down: ScreenSource = { ...all, search: async (q, o) => { if (q !== "Fog") throw new ProviderUnavailableError("tmdb", 1, "down"); return all.search(q, o); } };
  expect((await runHistoryMatch(db, down, () => NOW)).failed).toContain("down");
  expect([1, 2, 3].map((id) => row(db, id).status)).toEqual(["needs_review", "pending", "pending"]);
  expect(await runHistoryMatch(db, all, () => NOW)).toEqual({ failed: null });
  expect([1, 2, 3].map((id) => row(db, id).status)).toEqual(["needs_review", "needs_review", "unresolved"]);
});

test("a refused lookup leaves that title unmatched and goes on", async () => {
  const db = createTestDb();
  stageHistory(db, "netflix", [item("Fog"), item("Haze")]);
  const all = sourceOf([movie(1, "Fog"), movie(2, "Haze")]);
  await runHistoryMatch(db, { ...all, search: async (q, o) => { if (q === "Fog") throw new Error("tmdb 422"); return all.search(q, o); } }, () => NOW);
  expect([row(db, 1).status, row(db, 2).status]).toEqual(["unresolved", "needs_review"]);
});

test("a match made by hand meanwhile is kept, and so is a tick", async () => {
  const db = createTestDb();
  stageHistory(db, "netflix", [item("Fog"), item("Haze")]);
  const all = sourceOf([movie(1, "Fog"), movie(2, "Haze")]);
  await runHistoryMatch(db, { ...all, search: async (q, o) => {
    if (q === "Fog") db.update(importItem).set({ candidates: '{"kind":"movie","mine":true}', status: "needs_review" }).where(eq(importItem.id, 1)).run();
    else db.update(importItem).set({ choice: '{"tick":true}' }).where(eq(importItem.id, 2)).run();
    return all.search(q, o);
  } }, () => NOW);
  expect(row(db, 1).candidates).toBe('{"kind":"movie","mine":true}');
  expect(row(db, 2)).toMatchObject({ status: "needs_review", choice: '{"tick":true}', match: { movie: { id: 2 } } });
});

test("a match waiting for a decision is renewed after 90 days and cleared at six months; a decided one is left", async () => {
  const db = createTestDb();
  stageHistory(db, "netflix", [item("Fog"), item("Haze"), item("Mist")]);
  const asked: string[] = [];
  const all = sourceOf([movie(1, "Fog"), movie(2, "Haze")], [], asked);
  await runHistoryMatch(db, all, () => NOW);
  db.update(importItem).set({ status: "resolved", candidates: '{"kind":"movie","id":2}' }).where(eq(importItem.id, 2)).run();
  asked.length = 0;
  await runHistoryMatch(db, all, () => days(89));
  expect(asked).toEqual([]);
  await runHistoryMatch(db, all, () => days(91));
  expect(asked).toContain("movie 1");
  expect(asked).not.toContain("movie 2");
  await refreshScreen(db, null, { now: days(91 + 179) });
  expect(row(db, 1).match).toMatchObject({ movie: { title: "Fog" } });
  await refreshScreen(db, null, { now: days(91 + 181) });
  expect(row(db, 1)).toMatchObject({ status: "pending", candidates: '{"kind":"movie","id":1}' });
  expect(row(db, 2)).toMatchObject({ status: "resolved", candidates: '{"kind":"movie","id":2}' });
  expect(row(db, 3)).toMatchObject({ status: "pending", candidates: null });
});

test("the background run says it stopped without naming what was watched", async () => {
  const db = createTestDb();
  expect(maybeStartHistoryMatch(db, sourceOf([]))).toBe(false);
  stageHistory(db, "netflix", [item("Fog")]);
  expect(maybeStartHistoryMatch(db, null)).toBe(false);
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const down: ScreenSource = { ...sourceOf([]), search: async () => { throw new ProviderUnavailableError("tmdb", 1, "tmdb 503 for https://x/?query=Fog"); } };
  expect(maybeStartHistoryMatch(db, down)).toBe(true);
  expect(isHistoryMatchRunning()).toBe(true);
  await vi.waitFor(() => expect(isHistoryMatchRunning()).toBe(false));
  expect(logged).toHaveBeenCalledOnce();
  expect(JSON.stringify(logged.mock.calls)).not.toContain("Fog");
  expect(maybeStartHistoryMatch(db, sourceOf([movie(1, "Fog")]))).toBe(false);
  logged.mockRestore();
});

const PLAIN = { at: NOW.toISOString(), check: false };
const found = async (name: string, movies: string[], shows: string[] = [], kind: "movie" | "tv" = "movie") => {
  const m = await matchItem(sourceOf(movies.map((n, i) => movie(i + 1, n)), shows.map((n, i) => show(i + 1, n))), item(name, kind), null, NOW);
  return [m.kind === "movie" ? m.movie.title : m.kind === "tv" ? m.show.title : null, !!m.guess];
};

/** TMDB finds a film by the words it shares with the search, whatever joins them. */
const spelled = (title: string): ScreenSource => ({ ...sourceOf([movie(1, title)]), search: async (_, { kind } = {}) => (kind === "movie" ? [{ kind, id: 1, title, year: 2019, posterUrl: null, overview: null }] : []) });

test.each([
  ["Salt & Fog", "Salt and Fog"], ["Salt & Fog", "Salt n' Fog"], ["Cafe Aeon", "Café Æon"], ["The Color of Salt", "The Colour of Salt"],
  ["Saltrunner", "Salt Runner"], ["Salt Roads VII: Stone of Fog", "Salt Roads VII: The Stone of Fog"], ["Salt Roads: Salt Roads", "Salt Roads"], ["Salt Vol. 2", "Salt Volume 2"],
])("%s is %s, spelled another way", async (netflix, tmdb) => {
  expect(await matchItem(spelled(tmdb), item(netflix), null, NOW)).toMatchObject({ ...PLAIN, movie: { title: tmdb } });
  expect((await matchItem(spelled(tmdb), item(netflix), null, NOW)).guess).toBeUndefined();
});

test("a name made only of small words is still itself", async () => {
  expect(await found("The A", ["An"])).toEqual([null, false]);
  expect(await found("A", ["A"])).toEqual(["A", false]);
});

test("words Netflix adds are taken off for a guess, which the user has to confirm", async () => {
  expect(await found("Fog: IMAX", ["Fog"])).toEqual(["Fog", true]);
  expect(await found("NOVA: Salt Works", ["Salt Works"])).toEqual(["Salt Works", true]);
  expect(await found("Salt Works: Nova", ["NOVA: Salt Works"])).toEqual(["NOVA: Salt Works", true]);
  expect(await found("Ann Lee's Night Ferry", ["Night Ferry"])).toEqual(["Night Ferry", true]);
  expect(await found("Harbor Lights: Tide", [], ["Harbor Lights"])).toEqual(["Harbor Lights", true]);
  expect(await found("Harbor Lights: Book Four", [], ["Harbor Lights"], "tv")).toEqual(["Harbor Lights", true]);
  expect(await found("Fog: IMAX", ["Fog", "Fog: IMAX"])).toEqual(["Fog: IMAX", false]);
  expect(await found("Fog: IMAX", ["Fog Harbor"])).toEqual([null, false]);
});

test("titles that found nothing under the old rules are looked up again, once, and nothing else is", async () => {
  const db = createTestDb();
  stageHistory(db, "netflix", [item("Fog: IMAX"), item("Haze"), item("Mist"), item("Rain")]);
  const old = JSON.stringify({ at: NOW.toISOString(), kind: null, check: false, others: [] });
  const set = (id: number, status: "unresolved" | "needs_review" | "skipped", candidates: string) => db.update(importItem).set({ status, candidates }).where(eq(importItem.id, id)).run();
  set(1, "unresolved", old);
  set(2, "needs_review", JSON.stringify({ at: NOW.toISOString(), kind: "movie", movie: movie(2, "Haze"), check: false, others: [] }));
  set(3, "unresolved", old);
  set(4, "skipped", old);
  const asked: string[] = [];
  await runHistoryMatch(db, sourceOf([movie(1, "Fog")], [], asked), () => NOW);
  expect([1, 2, 3, 4].map((id) => row(db, id).status)).toEqual(["needs_review", "needs_review", "unresolved", "skipped"]);
  expect(row(db, 1).match).toMatchObject({ guess: true, movie: { title: "Fog" } });
  expect(asked.some((a) => /Haze|Rain/.test(a))).toBe(false);
  asked.length = 0;
  await runHistoryMatch(db, sourceOf([movie(1, "Fog")], [], asked), () => NOW);
  expect(asked).toEqual([]);
});

test("a guess is still a guess after it is renewed, and is looked for afresh after six months", async () => {
  const db = createTestDb();
  stageHistory(db, "netflix", [item("Fog: IMAX")]);
  const source = sourceOf([movie(1, "Fog")]);
  await runHistoryMatch(db, source, () => NOW);
  await runHistoryMatch(db, source, () => days(91));
  expect(row(db).match).toMatchObject({ guess: true, at: days(91).toISOString() });
  await refreshScreen(db, null, { now: days(91 + 181) });
  expect(row(db)).toMatchObject({ status: "pending", candidates: null });
});

const out = (id: number, title: string, year: number): ScreenMovie => ({ ...movie(id, title), releaseDate: `${year}-05-01` });
const seen = (name: string, ...on: string[]): HistoryItem => ({ ...item(name), sittings: on.map((day) => ({ day, seconds: 6000 })) });
/** A show from this year, with a season of each length. */
const run = (id: number, title: string, year: number, ...lengths: number[]): ScreenShow =>
  ({ ...show(id, title), year, seasons: lengths.map((episodes, i) => ({ id: id * 10 + i, number: i + 1, episodes, ...facts, releaseDate: `${year + i}-02-01` })) });
const upTo = (name: string, day: string, ...tops: number[]): HistoryItem => ({
  ...item(name, "tv"), seasons: tops.map((top, i) => ({
    label: `Season ${i + 1}`, number: i + 1, episodes: Array.from({ length: top }, (_, e) => e + 1), others: 0, seconds: top * 2400, first: day, last: day, done: day })),
});

test("a film that wasn't out when it was watched gives way to one of its name that was", async () => {
  const source = sourceOf([out(1, "Fog", 2025), out(2, "Fog", 2002)]);
  expect(await matchItem(source, seen("Fog", "2014-02-14"), null, NOW)).toMatchObject({ check: false, movie: { id: 2 }, others: [{ id: 1 }] });
  expect(await matchItem(source, seen("Fog", "2025-06-14"), null, NOW)).toMatchObject({ check: true, movie: { id: 1 } });
  // Watched before the second came out, and again after: perhaps not the same film.
  expect(await matchItem(source, seen("Fog", "2014-02-14", "2025-06-14"), null, NOW)).toMatchObject({ check: true, movie: { id: 2 } });
});

test("a film found only with too late a year is a guess", async () => {
  const m = await matchItem(sourceOf([out(1, "Fog", 2025)]), seen("Fog", "2014-02-14"), null, NOW);
  expect(m).toMatchObject({ guess: true, movie: { id: 1 } });
  // A show of the name that was out comes first.
  expect(await matchItem(sourceOf([out(1, "Fog", 2025)], [run(5, "Fog", 2010, 3)]), seen("Fog", "2014-02-14"), null, NOW)).toMatchObject({ kind: "tv", check: true, show: { id: 5 } });
});

test("a year Netflix puts after the name picks the film", async () => {
  const source: ScreenSource = { ...sourceOf([out(1, "Fog", 1991), out(2, "Fog", 2017)]), search: async (_, { kind } = {}) => (kind === "movie" ? [1991, 2017].map((year, i) => ({ kind, id: i + 1, title: "Fog", year, posterUrl: null, overview: null })) : []) };
  expect(await matchItem(source, seen("Fog (2017)", "2018-02-14"), null, NOW)).toMatchObject({ check: false, movie: { id: 2 } });
});

test("of shows with one name, the one whose seasons fit is taken", async () => {
  const pick = async (shows: ScreenShow[], watched: HistoryItem) => {
    const m = await matchItem(sourceOf([], shows), watched, null, NOW);
    return [m.kind === "tv" && m.show.id, m.check];
  };
  const long = run(1, "Fog", 1999, 61, 16);
  expect(await pick([long, run(2, "Fog", 2018, 8)], upTo("Fog", "2019-06-01", 8))).toEqual([2, false]);
  expect(await pick([run(1, "Fog", 2006, 6), run(2, "Fog", 2018, 12)], upTo("Fog", "2019-06-01", 10))).toEqual([2, false]);
  expect(await pick([run(1, "Fog", 2017, 20), run(2, "Fog", 2005, 20, 20)], upTo("Fog", "2017-06-01", 20, 3))).toEqual([2, false]);
  expect(await pick([long, run(2, "Fog", 2018, 9)], upTo("Fog", "2019-06-01", 3))).toEqual([1, true]);
  expect(await pick([run(1, "Fog", 2024, 8), run(2, "Fog", 2005, 20)], upTo("Fog", "2020-06-01", 8))).toEqual([2, false]);
});
