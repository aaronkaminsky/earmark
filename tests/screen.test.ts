import { and, eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, externalId, follow, libraryEntry, series, seriesWork, work } from "../app/db/schema";
import { mergeSeries, seriesProgress } from "../app/lib/series.server";
import { handleSeriesAction } from "../app/lib/series-actions.server";
import { addMovie, addScreenByHand, addShow } from "../app/lib/screen.server";
import { undo, undoable } from "../app/lib/undo.server";
import type { ScreenMovie, ScreenShow } from "../app/providers/types";

type TestDb = ReturnType<typeof createTestDb>;
const PLOT = "The keeper finds out who has been moving the lights along the coast.";
const season = (number: number, more: Partial<ScreenShow["seasons"][number]> = {}) =>
  ({ id: 100 + number, number, episodes: 10, releaseDate: `${2018 + number}-03-01`, posterUrl: `https://img.example/${number}.jpg`, overview: PLOT, ...more });
const lights = (seasons = [1, 2, 3, 4].map((n) => season(n)), more: Partial<ScreenShow> = {}): ScreenShow =>
  ({ id: 5, title: "Harbor Lights", year: 2019, posterUrl: null, overview: null, seasons, ...more });
const ferry: ScreenMovie = { id: 9, title: "Night Ferry", releaseDate: "2021-06-04", posterUrl: "https://img.example/f.jpg", overview: PLOT };
const none = { through: 0, current: null, episode: null, follow: false };
const shape = (db: TestDb, seriesId: number) => seriesProgress(db, seriesId).works.map((w) => [w.title, w.position, w.status]);
const added = (r: ReturnType<typeof addShow>) => { if ("error" in r) throw new Error(r.error); return r; };

test("a show becomes a series with a season for each entry, up to where the user is", () => {
  const db = createTestDb();
  const { seriesId } = added(addShow(db, lights(), { through: 2, current: 3, episode: 4, follow: true }));
  expect(shape(db, seriesId)).toEqual([
    ["Harbor Lights: Season 1", 1, "read"], ["Harbor Lights: Season 2", 2, "read"],
    ["Harbor Lights: Season 3", 3, "in_progress"], ["Harbor Lights: Season 4", 4, null],
  ]);
  const third = db.select().from(work).where(eq(work.title, "Harbor Lights: Season 3")).get()!;
  expect(third).toMatchObject({ mediaType: "tv", firstPublicationYear: 2021, releaseDate: "2021-03-01", episodeCount: 10, description: PLOT, descriptionSource: "tmdb", posterUrl: "https://img.example/3.jpg", unpublished: false });
  expect(third.detailsCheckedAt).not.toBeNull();
  expect(db.select().from(libraryEntry).where(eq(libraryEntry.workId, third.id)).get()).toMatchObject({ lastEpisode: 4 });
  expect(db.select().from(consumptionEvent).all()).toHaveLength(2);
  expect(db.select().from(follow).get()).toMatchObject({ targetType: "series", targetId: seriesId, status: "active" });
});

test("a show not started yet is one thing to watch, not one per season", () => {
  const db = createTestDb();
  const { seriesId } = added(addShow(db, lights(), none));
  expect(shape(db, seriesId).map((r) => r[2])).toEqual(["want_to_read", null, null, null]);
  expect(db.select().from(follow).all()).toEqual([]);
});

test("adding a show again adds the seasons that are missing and changes nothing recorded", () => {
  const db = createTestDb();
  const { seriesId } = added(addShow(db, lights([season(1), season(2)]), { through: 1, current: 2, episode: 6, follow: false }));
  const before = db.select().from(libraryEntry).all();
  expect(added(addShow(db, lights(), none))).toMatchObject({ seriesId, added: 2 });
  expect(shape(db, seriesId).map((r) => r[2])).toEqual(["read", "in_progress", null, null]);
  expect(db.select().from(libraryEntry).all()).toEqual(before);
  expect(added(addShow(db, lights(), { through: 4, current: null, episode: null, follow: false })).added).toBe(0);
  expect(shape(db, seriesId).map((r) => r[2])).toEqual(["read", "in_progress", "read", "read"]);
});

test("a season still to come is not out yet", () => {
  const db = createTestDb();
  const next = new Date().getFullYear() + 1;
  added(addShow(db, lights([season(1), season(2, { releaseDate: `${next}-01-05` }), season(3, { releaseDate: null, episodes: null })]), { ...none, through: 1 }));
  expect(db.select().from(work).all().map((w) => [w.unpublished, w.firstPublicationYear])).toEqual([[false, 2019], [true, next], [true, null]]);
});

test("another show or film series of the same name keeps its own series", () => {
  const db = createTestDb();
  const first = added(addShow(db, lights(), none)).seriesId;
  const remake = added(addShow(db, lights([season(1, { id: 900 })], { id: 6, year: 2031 }), none)).seriesId;
  expect(remake).not.toBe(first);
  expect(shape(db, remake)).toHaveLength(1);
  expect(db.select().from(series).where(eq(series.id, remake)).get()!.name).toBe("Harbor Lights (2031)");
  expect(added(addShow(db, lights([season(1, { id: 900 })], { id: 6, year: 2031 }), none)).seriesId).toBe(remake);

  const films = createTestDb();
  const film = addScreenByHand(films, { type: "movie", title: "Harbor Lights", year: 1980, episodes: null, seriesName: "Harbor Lights", position: 1, status: "read" });
  if ("error" in film) throw new Error(film.error);
  const show = added(addShow(films, lights(), none)).seriesId;
  expect(shape(films, show)).toHaveLength(4);
});

test("a season entered by hand is linked instead of doubled", () => {
  const db = createTestDb();
  const hand = addScreenByHand(db, { type: "tv", title: "", year: null, episodes: 7, seriesName: "Harbor Lights", position: 2, status: "read" });
  if ("error" in hand) throw new Error(hand.error);
  expect(db.select().from(work).get()).toMatchObject({ title: "Harbor Lights: Season 2", episodeCount: 7, episodeCountOwn: true });
  const { seriesId } = added(addShow(db, lights(), none));
  expect(shape(db, seriesId)).toHaveLength(4);
  expect(db.select().from(work).where(eq(work.id, hand.workId)).get()).toMatchObject({ firstPublicationYear: 2020, episodeCount: 7 });
});

test("answers that make no sense are refused and add nothing", () => {
  const db = createTestDb();
  for (const bad of [{ through: 5 }, { current: 9 }, { through: 2, current: 2 }, { current: 1, episode: 11 }, { through: 1, episode: 3 }]) {
    expect(addShow(db, lights(), { ...none, ...bad })).toHaveProperty("error");
  }
  expect(addShow(db, lights([]), none)).toHaveProperty("error");
  expect(db.select().from(work).all()).toEqual([]);
  expect(db.select().from(series).all()).toEqual([]);
});

test("a film is added once, and one already here is linked and filled in", () => {
  const db = createTestDb();
  const { workId } = addMovie(db, ferry, "want_to_read");
  expect(db.select().from(work).get()).toMatchObject({ title: "Night Ferry", mediaType: "movie", firstPublicationYear: 2021, posterUrl: "https://img.example/f.jpg", unpublished: false });
  expect(addMovie(db, ferry, "read")).toEqual({ workId, created: false });
  expect(db.select().from(libraryEntry).get()!.status).toBe("want_to_read");

  const old = createTestDb();
  const book = old.insert(work).values({ title: "Night Ferry" }).returning().get().id;
  const other = old.insert(work).values({ title: "Night Ferry", mediaType: "movie", firstPublicationYear: 1961 }).returning().get().id;
  const mine = old.insert(work).values({ title: "Night Ferry", mediaType: "movie" }).returning().get().id;
  old.insert(libraryEntry).values({ workId: mine, status: "read" }).run();
  expect(addMovie(old, ferry, "want_to_read")).toEqual({ workId: mine, created: false });
  expect(old.select().from(work).where(eq(work.id, mine)).get()).toMatchObject({ firstPublicationYear: 2021, description: PLOT });
  expect(old.select().from(externalId).all().map((x) => [x.provider, x.value, x.entityId])).toEqual([["tmdb_movie", "9", mine]]);
  expect([book, other].map((id) => old.select().from(work).where(eq(work.id, id)).get()!.description)).toEqual([null, null]);
});

test("deleting a show takes the seasons with no status, keeps the rest, and undo restores it all", async () => {
  const db = createTestDb();
  const { seriesId } = added(addShow(db, lights(), { ...none, through: 2 }));
  const before = shape(db, seriesId);
  const form = new FormData();
  form.set("intent", "delete_series");
  await handleSeriesAction(db, seriesId, form);
  expect(db.select().from(work).all().map((w) => w.title)).toEqual(["Harbor Lights: Season 1", "Harbor Lights: Season 2"]);
  expect(db.select().from(externalId).where(eq(externalId.entityType, "series")).all()).toEqual([]);
  undo(db, undoable(db)[0].id);
  expect(shape(db, seriesId)).toEqual(before);
  expect(added(addShow(db, lights(), none)).added).toBe(0);
});

test("a season with no status that leaves its only series goes; a book in the same place stays", async () => {
  const db = createTestDb();
  const { seriesId } = added(addShow(db, lights(), none));
  const book = db.insert(work).values({ title: "Harbor Lights: The Book" }).returning().get().id;
  db.insert(seriesWork).values({ seriesId, workId: book }).run();
  const remove = async (workId: number) => {
    const form = new FormData();
    form.set("intent", "remove_work");
    form.set("workId", String(workId));
    await handleSeriesAction(db, seriesId, form);
    return db.select().from(work).where(eq(work.id, workId)).get();
  };
  const fourth = db.select().from(work).where(eq(work.title, "Harbor Lights: Season 4")).get()!.id;
  expect(await remove(fourth)).toBeUndefined();
  expect(await remove(book)).toBeDefined();
});

test("a merged series still knows its show", () => {
  const db = createTestDb();
  const { seriesId } = added(addShow(db, lights(), none));
  const into = db.insert(series).values({ name: "The Lights", mediaType: "tv" }).returning().get().id;
  mergeSeries(db, into, seriesId);
  expect(added(addShow(db, lights(), none))).toEqual({ seriesId: into, added: 0 });
  expect(db.select().from(externalId).where(and(eq(externalId.entityType, "series"), eq(externalId.entityId, into))).all()).toHaveLength(1);
});

test("by hand: a film needs a title, a season a title or a show and a number", () => {
  const db = createTestDb();
  const base = { year: null, episodes: null, seriesName: "", position: null, status: "want_to_read" as const };
  expect(addScreenByHand(db, { ...base, type: "movie", title: " " })).toHaveProperty("error");
  expect(addScreenByHand(db, { ...base, type: "tv", title: "", seriesName: "Harbor Lights" })).toHaveProperty("error");
  expect(db.select().from(series).all()).toEqual([]);
  expect(addScreenByHand(db, { ...base, type: "movie", title: "Night Ferry", year: 1961 })).toHaveProperty("workId");
  expect(db.select().from(work).get()).toMatchObject({ mediaType: "movie", typeOwn: true, firstPublicationYear: 1961 });
});
