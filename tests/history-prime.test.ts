import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, importItem, libraryEntry, work } from "../app/db/schema";
import { addedFrom } from "../app/lib/added-from.server";
import { matchItem, runHistoryMatch } from "../app/lib/history-match.server";
import { choose, reviewPage } from "../app/lib/history-page.server";
import { addRows, historyRows, lastWatched, parseItems, stageHistory } from "../app/lib/history.server";
import type { HistoryItem, HistorySeason } from "../app/lib/netflix";
import { readingsOf } from "../app/lib/read-dates.server";
import { refreshScreen } from "../app/lib/screen.server";
import type { ScreenMovie, ScreenShow, ScreenSource } from "../app/providers/types";

type TestDb = ReturnType<typeof createTestDb>;
const NOW = new Date("2026-06-01T12:00:00Z");
const facts = { posterUrl: null, overview: null };
const lights: ScreenShow = { id: 5, title: "Harbor Lights", year: 2015, ...facts, seasons: [1, 2].map((n) => ({ id: 50 + n, number: n, episodes: 4, releaseDate: `${2014 + n}-03-01`, ...facts })) };
const fog: ScreenMovie = { id: 9, title: "Fog", releaseDate: "2005-06-04", ...facts, runtime: 90 };
const NAMES = ["The Tide", "Every Day", "The Reef & the Rocks", null];
function sourceOf(asked: string[] = []): ScreenSource {
  return {
    name: "tmdb",
    async search(_, { kind } = {}) {
      return kind === "movie" ? [{ kind, id: 9, title: "Fog", year: 2005, ...facts }] : [{ kind: "tv", id: 5, title: "Harbor Lights", year: 2015, ...facts }];
    },
    async movie() { return fog; },
    async show() { return lights; },
    async episodes(show, season) { asked.push(`${show} ${season}`); return NAMES.map((name, i) => ({ number: i + 1, name })); },
  };
}
const named = (number: number | null, ...names: string[]): HistorySeason =>
  ({ label: number === null ? "" : `Season ${number}`, number, episodes: [], others: names.length, names, seconds: 2400 * names.length, first: "2020-01-01", last: "2020-02-01", done: "2020-02-01" });
const show = (...seasons: HistorySeason[]): HistoryItem => ({ key: "tv|harbor lights", name: "Harbor Lights", kind: "tv", also: false, sittings: [], seasons });
const film = (day: string): HistoryItem => ({ key: "movie|fog", name: "Fog", kind: "movie", also: false, sittings: [{ day, seconds: 5400 }], seasons: [] });

async function review(db: TestDb, service: "netflix" | "prime", ...items: HistoryItem[]) {
  stageHistory(db, service, items);
  await runHistoryMatch(db, sourceOf(), () => NOW);
  return historyRows(db, service).filter((r) => r.status === "needs_review").map((r) => r.id);
}
const press = (db: TestDb, service: "netflix" | "prime", fields: Record<string, string>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return choose(db, service, form);
};
const rowsOf = (db: TestDb, service: "netflix" | "prime") => reviewPage(db, service, new URL("http://x/")).rows;
const library = (db: TestDb) => db.select({ title: work.title, status: libraryEntry.status, last: libraryEntry.lastEpisode }).from(libraryEntry).innerJoin(work, eq(work.id, libraryEntry.workId)).orderBy(work.id).all().map((r) => [r.title, r.status, r.last]);
const idOf = (db: TestDb, title: string) => db.select().from(work).where(eq(work.title, title)).get()!.id;

test("episodes known only by name get TMDB's numbers, however they are spelled", async () => {
  const names = ['"The tide"', "Chapter 2: Every Day", "The Reef and the Rocks", "Episode 4: Something Else", "Nowhere to Be Found"];
  const asked: string[] = [];
  const m = await matchItem(sourceOf(asked), show(named(1, ...names)), null, NOW);
  expect(m.numbers).toEqual({ "Season 1": { '"The tide"': 1, "Chapter 2: Every Day": 2, "The Reef and the Rocks": 3, "Episode 4: Something Else": 4 } });
  expect(asked).toEqual(["5 1"]);
});

test("a season with no names asks TMDB for none", async () => {
  const asked: string[] = [];
  const m = await matchItem(sourceOf(asked), show({ ...named(1), episodes: [1], names: undefined }), null, NOW);
  expect([m.kind, m.numbers, asked]).toEqual(["tv", undefined, []]);
});

test("a season stops where its named episodes do, and one with an unknown name still counts", async () => {
  const db = createTestDb();
  await review(db, "prime", show(named(1, "The Tide", "Every Day"), named(2, "Lost", "Found")));
  expect(rowsOf(db, "prime")[0].seasons).toMatchObject([{ watched: 2, stoppedAt: 2, status: "abandoned" }, { watched: 2, stoppedAt: null, status: "abandoned" }]);
});

test("the names sent by the browser are kept, and nothing that isn't a name is", () => {
  const good = show(named(1, "The Tide"));
  expect(parseItems(JSON.stringify([good]))).toEqual([good]);
  expect(parseItems(JSON.stringify([show({ ...named(1), names: [7] as never })]))).toBeNull();
});

test("the two reviews are apart, and say where a thing came from", async () => {
  const db = createTestDb();
  const [n] = await review(db, "netflix", film("2019-01-01"));
  const [p] = await review(db, "prime", show(named(1, "The Tide", "Every Day", "The Reef & the Rocks")));
  expect([rowsOf(db, "netflix").map((r) => r.name), rowsOf(db, "prime").map((r) => r.name)]).toEqual([["Fog"], ["Harbor Lights"]]);
  // A row of the other service is not this page's to change.
  expect(addRows(db, "netflix", [p])).toEqual({ added: 0 });
  expect(press(db, "netflix", { id: String(p), follow: "1" })).toHaveProperty("error");
  addRows(db, "prime", [p]);
  addRows(db, "netflix", [n]);
  expect(db.select().from(consumptionEvent).all().map((e) => e.source)).toEqual(["prime", "netflix"]);
  expect([addedFrom(db, idOf(db, "Harbor Lights: Season 1")).from, addedFrom(db, idOf(db, "Fog")).from]).toEqual(["from Prime Video history", "from Netflix history"]);
  expect(db.$client.prepare("SELECT label, path FROM undo_action ORDER BY id").all()).toEqual([
    { label: 'Added "Harbor Lights" from Prime Video', path: "/import/prime" }, { label: 'Added "Fog" from Netflix', path: "/import/netflix" }]);
});

test("a film watched on both has both dates, once each", async () => {
  const db = createTestDb();
  addRows(db, "netflix", await review(db, "netflix", film("2019-01-01")));
  addRows(db, "prime", await review(db, "prime", { ...film("2019-01-01"), sittings: [{ day: "2019-01-01", seconds: 5400 }, { day: "2021-05-01", seconds: 5400 }] }));
  expect(readingsOf(db, idOf(db, "Fog")).map((r) => r.date)).toEqual(["2019-01-01", "2021-05-01"]);
});

test("a season given up on at Netflix and finished at Prime stays as it is until the user says so", async () => {
  const gaveUp = show({ ...named(1), names: undefined, episodes: [1], others: 0, first: "2018-01-01", last: "2018-01-01", done: "2018-01-01" }, { ...named(2), names: undefined, episodes: [1], others: 0 });
  const finished = show(named(1, "The Tide", "Every Day", "The Reef & the Rocks"));
  const start = async () => {
    const db = createTestDb();
    addRows(db, "netflix", await review(db, "netflix", gaveUp));
    return { db, ids: await review(db, "prime", finished) };
  };
  const kept = await start();
  expect(rowsOf(kept.db, "prime")[0].seasons).toMatchObject([{ here: "abandoned", status: "read", finish: false }]);
  addRows(kept.db, "prime", kept.ids);
  expect(library(kept.db)[0]).toEqual(["Harbor Lights: Season 1", "abandoned", 1]);

  const { db, ids } = await start();
  press(db, "prime", { id: String(ids[0]), season: "1", finish: "1" });
  expect(rowsOf(db, "prime")[0].seasons[0].finish).toBe(true);
  addRows(db, "prime", ids);
  expect(library(db)).toEqual([["Harbor Lights: Season 1", "read", null], ["Harbor Lights: Season 2", "abandoned", 1]]);
  expect(readingsOf(db, idOf(db, "Harbor Lights: Season 1")).map((r) => r.date)).toEqual(["2020-02-01"]);
});

test("a film on the list to watch can be marked watched, with its date", async () => {
  const db = createTestDb();
  addRows(db, "netflix", await review(db, "netflix", film("2019-01-01")));
  const id = idOf(db, "Fog");
  db.delete(consumptionEvent).run();
  db.update(libraryEntry).set({ status: "want_to_read" }).run();
  const ids = await review(db, "prime", film("2021-05-01"));
  press(db, "prime", { id: String(ids[0]), finish: "1" });
  addRows(db, "prime", ids);
  expect(library(db)).toEqual([["Fog", "read", null]]);
  expect(readingsOf(db, id).map((r) => r.date)).toEqual(["2021-05-01"]);
});

test("where something given up on at Prime was last watched is known", async () => {
  const db = createTestDb();
  addRows(db, "prime", await review(db, "prime", show(named(1, "The Tide"), named(2, "The Tide"))));
  expect(library(db)[0]).toEqual(["Harbor Lights: Season 1", "abandoned", 1]);
  expect(lastWatched(db, idOf(db, "Harbor Lights: Season 1"))).toBe("2020-02-01");
});

test("what TMDB said of a Prime title goes after six months too", async () => {
  const db = createTestDb();
  await review(db, "prime", show(named(1, "The Tide")));
  await refreshScreen(db, null, { now: new Date(NOW.getTime() + 181 * 86_400_000) });
  expect(db.select().from(importItem).get()).toMatchObject({ status: "pending", candidates: '{"kind":"tv","id":5}' });
});

test("a newer file's episodes get their numbers too, and the row keeps the match the user gave it", async () => {
  const db = createTestDb();
  const [id] = await review(db, "prime", show(named(1, "The Tide")));
  const before = historyRows(db, "prime", [id])[0].match as { others: unknown[] };
  before.others = [{ kind: "tv", id: 77, title: "Harbor Lights UK", year: 2011, ...facts }];
  db.update(importItem).set({ candidates: JSON.stringify(before) }).run();
  await review(db, "prime", show(named(1, "The Tide", "Every Day")));
  const [row] = rowsOf(db, "prime");
  expect(row.id).toBe(id);
  expect(row.seasons).toMatchObject([{ watched: 2, stoppedAt: 2 }]);
  expect((historyRows(db, "prime", [id])[0].match as { others: unknown[] }).others).toEqual(before.others);
});
