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
  const hit = (kind: ScreenHit["kind"]) => (x: { id: number; title: string }): ScreenHit => ({ kind, id: x.id, title: x.title, year: 2019, posterUrl: null, overview: "Long." });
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
  stageHistory(db, ["Fog", "Haze", "Mist"].map((n) => item(n)));
  const all = sourceOf([movie(1, "Fog"), movie(2, "Haze")]);
  const down: ScreenSource = { ...all, search: async (q, o) => { if (q !== "Fog") throw new ProviderUnavailableError("tmdb", 1, "down"); return all.search(q, o); } };
  expect((await runHistoryMatch(db, down, () => NOW)).failed).toContain("down");
  expect([1, 2, 3].map((id) => row(db, id).status)).toEqual(["needs_review", "pending", "pending"]);
  expect(await runHistoryMatch(db, all, () => NOW)).toEqual({ failed: null });
  expect([1, 2, 3].map((id) => row(db, id).status)).toEqual(["needs_review", "needs_review", "unresolved"]);
});

test("a refused lookup leaves that title unmatched and goes on", async () => {
  const db = createTestDb();
  stageHistory(db, [item("Fog"), item("Haze")]);
  const all = sourceOf([movie(1, "Fog"), movie(2, "Haze")]);
  await runHistoryMatch(db, { ...all, search: async (q, o) => { if (q === "Fog") throw new Error("tmdb 422"); return all.search(q, o); } }, () => NOW);
  expect([row(db, 1).status, row(db, 2).status]).toEqual(["unresolved", "needs_review"]);
});

test("a match made by hand meanwhile is kept, and so is a tick", async () => {
  const db = createTestDb();
  stageHistory(db, [item("Fog"), item("Haze")]);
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
  stageHistory(db, [item("Fog"), item("Haze"), item("Mist")]);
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
  stageHistory(db, [item("Fog")]);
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
