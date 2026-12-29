import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, follow, importItem, libraryEntry, series, work } from "../app/db/schema";
import { addedFrom } from "../app/lib/added-from.server";
import { nextUpWidget, readingNow } from "../app/lib/dashboard.server";
import { suggestedFollows } from "../app/lib/follows.server";
import type { Choice, Match } from "../app/lib/history";
import { matchItem } from "../app/lib/history-match.server";
import { addRows, lastWatched, leaveOut, putBack, stageHistory } from "../app/lib/history.server";
import type { HistoryItem, HistorySeason } from "../app/lib/netflix";
import { readingsOf, setStatus } from "../app/lib/read-dates.server";
import { addMovie, addShow } from "../app/lib/screen.server";
import { undo, undoable } from "../app/lib/undo.server";
import type { ScreenMovie, ScreenShow, ScreenSource } from "../app/providers/types";

type TestDb = ReturnType<typeof createTestDb>;
const facts = { posterUrl: null, overview: null };
const show: ScreenShow = { id: 5, title: "Harbor Lights", year: 2019, posterUrl: null, overview: null, seasons: [1, 2, 3].map((n) => ({ id: 50 + n, number: n, episodes: 10, releaseDate: `${2014 + n}-03-01`, ...facts })) };
const fog: ScreenMovie = { id: 9, title: "Fog", releaseDate: "2005-06-04", ...facts, runtime: 90 };
const AT = "2026-01-05T00:00:00.000Z";
const match = (m: { kind: "tv"; show: ScreenShow } | { kind: "movie"; movie: ScreenMovie }): Match => ({ at: AT, check: false, others: [], ...m });

const season = (number: number, count: number, done: string): HistorySeason =>
  ({ label: `Season ${number}`, number, episodes: Array.from({ length: count }, (_, i) => i + 1), others: 0, seconds: 2400 * count, first: "2019-01-01", last: done, done });
const lights = (...seasons: HistorySeason[]): HistoryItem => ({ key: "tv|harbor lights", name: "Harbor Lights", kind: "tv", also: false, sittings: [], seasons });
const film = (...days: string[]): HistoryItem => ({ key: "movie|fog", name: "Fog", kind: "movie", also: false, sittings: days.map((day) => ({ day, seconds: 5400 })), seasons: [] });
const both = lights(season(1, 10, "2019-02-01"), season(2, 4, "2019-03-01"));

/** Stages an item and gives it its match, as the background lookup would. Returns its row. */
function staged(db: TestDb, item: HistoryItem, m: Match, choice: Choice = {}): number {
  stageHistory(db, "netflix", [item]);
  const row = db.select().from(importItem).all().filter((r) => r.status === "pending").at(-1)!;
  db.update(importItem).set({ status: "needs_review", candidates: JSON.stringify(m), choice: JSON.stringify(choice) }).where(eq(importItem.id, row.id)).run();
  return row.id;
}
const asShow = match({ kind: "tv", show });
const asFilm = match({ kind: "movie", movie: fog });
const rowOf = (db: TestDb, id: number) => db.select().from(importItem).where(eq(importItem.id, id)).get()!;
const library = (db: TestDb) => db.select({ title: work.title, status: libraryEntry.status, last: libraryEntry.lastEpisode }).from(libraryEntry).innerJoin(work, eq(work.id, libraryEntry.workId)).orderBy(work.id).all().map((r) => [r.title, r.status, r.last]);
const idOf = (db: TestDb, title: string) => db.select().from(work).where(eq(work.title, title)).get()!.id;

test("a show's seasons are added as they were watched, with the day each was finished", () => {
  const db = createTestDb();
  const id = staged(db, both, asShow);
  expect(addRows(db, "netflix", [id])).toEqual({ added: 1 });
  expect(library(db)).toEqual([["Harbor Lights: Season 1", "read", null], ["Harbor Lights: Season 2", "abandoned", 4]]);
  const [one, two] = [idOf(db, "Harbor Lights: Season 1"), idOf(db, "Harbor Lights: Season 2")];
  expect(readingsOf(db, one).map((r) => r.date)).toEqual(["2019-02-01"]);
  expect(readingsOf(db, two)).toEqual([]);
  expect([lastWatched(db, one), lastWatched(db, two), lastWatched(db, idOf(db, "Harbor Lights: Season 3"))]).toEqual(["2019-02-01", "2019-03-01", null]);
  expect(db.select().from(consumptionEvent).all().map((e) => e.source)).toEqual(["netflix", "netflix"]);
  expect(rowOf(db, id)).toMatchObject({ status: "resolved", candidates: '{"kind":"tv","id":5}' });
  // TMDB's facts are as old as the lookup, so that is when their six months began.
  expect(db.select().from(work).where(eq(work.id, one)).get()!.detailsCheckedAt).toBe(AT);
  expect(addedFrom(db, two).from).toBe("from Netflix history");
});

test("an imported show stays out of Now, Next up and the suggestions, unless it is picked up or followed", async () => {
  const db = createTestDb();
  addRows(db, "netflix", [staged(db, lights(season(1, 10, "2019-02-01"), season(2, 10, "2019-03-01")), asShow)]);
  expect([readingNow(db), await nextUpWidget(db, null), suggestedFollows(db), db.select().from(follow).all()]).toEqual([[], [], [], []]);

  const other = createTestDb();
  addRows(other, "netflix", [staged(other, both, asShow, { follow: true, seasons: { 2: { status: "in_progress" } } })]);
  expect(readingNow(other)).toMatchObject([{ title: "Harbor Lights: Season 2", lastEpisode: 4 }]);
  expect(other.select().from(follow).get()).toMatchObject({ status: "active" });
});

test("a show the library already had is still suggested", () => {
  const db = createTestDb();
  addShow(db, show, { through: 1, current: null, episode: null, follow: false });
  addRows(db, "netflix", [staged(db, lights(season(2, 10, "2019-03-01")), asShow)]);
  expect(suggestedFollows(db)).toMatchObject([{ name: "Harbor Lights", readCount: 2 }]);
});

test("a season taken out is not added, and a show with none left waits", () => {
  const db = createTestDb();
  addRows(db, "netflix", [staged(db, both, asShow, { seasons: { 2: { off: true } } })]);
  expect(library(db)).toEqual([["Harbor Lights: Season 1", "read", null]]);
  const empty = createTestDb();
  const id = staged(empty, both, asShow, { seasons: { 1: { off: true }, 2: { off: true } } });
  expect(addRows(empty, "netflix", [id])).toEqual({ added: 0 });
  expect(rowOf(empty, id).status).toBe("needs_review");
  expect(empty.select().from(series).all()).toEqual([]);
  expect(undoable(empty)).toEqual([]);
});

test("a film has a date for each viewing, and one given up on has none", () => {
  const db = createTestDb();
  addRows(db, "netflix", [staged(db, film("2019-05-01", "2021-06-01"), asFilm)]);
  expect(library(db)).toEqual([["Fog", "read", null]]);
  expect(readingsOf(db, idOf(db, "Fog")).map((r) => r.date)).toEqual(["2019-05-01", "2021-06-01"]);
  const given = createTestDb();
  addRows(given, "netflix", [staged(given, film("2019-05-01"), asFilm, { status: "abandoned" })]);
  expect(library(given)).toEqual([["Fog", "abandoned", null]]);
  expect(readingsOf(given, idOf(given, "Fog"))).toEqual([]);
  // Watching it to the end later is one viewing, on the day it is marked.
  setStatus(given, idOf(given, "Fog"), "read");
  expect(readingsOf(given, idOf(given, "Fog"))).toHaveLength(1);
});

test("something in the library keeps its status, and gains a date only if it was watched and has none", () => {
  const db = createTestDb();
  addShow(db, show, { through: 1, current: 2, episode: 7, follow: false });
  addRows(db, "netflix", [staged(db, both, asShow)]);
  expect(library(db)).toEqual([["Harbor Lights: Season 1", "read", null], ["Harbor Lights: Season 2", "in_progress", 7]]);
  const one = idOf(db, "Harbor Lights: Season 1");
  expect(readingsOf(db, one).map((r) => r.date)).toEqual(["2019-02-01"]);
  expect(db.select().from(consumptionEvent).all()).toHaveLength(1);
  expect(addedFrom(db, one).from).not.toBe("from Netflix history");

  const wanted = createTestDb();
  addMovie(wanted, fog, "want_to_read");
  addRows(wanted, "netflix", [staged(wanted, film("2019-05-01"), asFilm)]);
  expect(library(wanted)).toEqual([["Fog", "want_to_read", null]]);
  expect(wanted.select().from(consumptionEvent).all()).toEqual([]);

  const dated = createTestDb();
  const { workId } = addMovie(dated, fog, "read");
  dated.update(consumptionEvent).set({ occurredAt: "2006" }).run();
  addRows(dated, "netflix", [staged(dated, film("2019-05-01"), asFilm)]);
  expect(readingsOf(dated, workId).map((r) => r.date)).toEqual(["2006"]);
});

test("a later file adds only the viewing that is new", () => {
  const db = createTestDb();
  addRows(db, "netflix", [staged(db, film("2019-05-01"), asFilm)]);
  addRows(db, "netflix", [staged(db, film("2019-05-01", "2021-06-01"), asFilm)]);
  expect(readingsOf(db, idOf(db, "Fog")).map((r) => r.date)).toEqual(["2019-05-01", "2021-06-01"]);
});

test("adding is one thing to undo, and the rows come back as they were", () => {
  const db = createTestDb();
  const ids = [staged(db, both, asShow, { follow: true }), staged(db, film("2019-05-01"), asFilm)];
  const before = ids.map((id) => rowOf(db, id));
  expect(addRows(db, "netflix", ids)).toEqual({ added: 2 });
  expect(addRows(db, "netflix", ids)).toEqual({ added: 0 });
  const [u, ...more] = undoable(db);
  expect([u.label, more]).toEqual(["Added 2 from Netflix", []]);
  undo(db, u.id);
  expect([db.select().from(work).all(), db.select().from(follow).all(), ids.map((id) => rowOf(db, id))]).toEqual([[], [], before]);
});

test("a row left out is kept by its number, can be undone, and can be put back", async () => {
  const db = createTestDb();
  const id = staged(db, film("2019-05-01"), asFilm);
  expect(leaveOut(db, "netflix", [id])).toEqual({ left: 1 });
  expect(rowOf(db, id)).toMatchObject({ status: "skipped", candidates: '{"kind":"movie","id":9}' });
  expect(undoable(db)[0].label).toBe('Left out "Fog"');
  putBack(db, "netflix", id);
  expect(rowOf(db, id).status).toBe("pending");
  const source = { movie: async (n: number) => (n === 9 ? fog : null) } as ScreenSource;
  expect(await matchItem(source, film("2019-05-01"), JSON.parse(rowOf(db, id).candidates!), new Date())).toMatchObject({ movie: { id: 9 } });
  addRows(db, "netflix", [staged(db, both, asShow)]);
  const added = db.select().from(importItem).all().at(-1)!;
  putBack(db, "netflix", added.id);
  leaveOut(db, "netflix", [added.id]);
  expect(rowOf(db, added.id).status).toBe("resolved");
});

test("rows that are not viewing history, or not matched, are never added", () => {
  const db = createTestDb();
  stageHistory(db, "netflix", [film("2019-05-01")]);
  expect(addRows(db, "netflix", [1, 99])).toEqual({ added: 0 });
  expect(library(db)).toEqual([]);
});

test("a season or film can be added as one to watch, with no date, and one with a status keeps it", () => {
  const db = createTestDb();
  addRows(db, "netflix", [staged(db, both, asShow, { seasons: { 2: { status: "want_to_read" } } })]);
  addRows(db, "netflix", [staged(db, film("2018-01-01"), asFilm, { status: "want_to_read" })]);
  expect(library(db)).toEqual([["Harbor Lights: Season 1", "read", null], ["Harbor Lights: Season 2", "want_to_read", null], ["Fog", "want_to_read", null]]);
  expect(readingsOf(db, idOf(db, "Harbor Lights: Season 2"))).toEqual([]);
  expect(readingsOf(db, idOf(db, "Fog"))).toEqual([]);

  const owned = createTestDb();
  addMovie(owned, fog, "read");
  addRows(owned, "netflix", [staged(owned, film("2018-01-01"), asFilm, { status: "want_to_read" })]);
  expect(library(owned)).toEqual([["Fog", "read", null]]);
});
