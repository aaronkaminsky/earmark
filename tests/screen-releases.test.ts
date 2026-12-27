import { and, eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, follow, libraryEntry, release, series, seriesWork, work } from "../app/db/schema";
import { dueAlerts, runNotify, weeklySummary } from "../app/lib/notify.server";
import { dueReleases } from "../app/lib/release-plots.server";
import { addReleaseToLibrary, dismissReleases, inboxGroups, runReleaseCheck, seriesCandidates } from "../app/lib/releases.server";
import { addMovie, addScreenByHand, addShow, refreshScreen } from "../app/lib/screen.server";
import { addWorkToSeries, createSeries, seriesProgress } from "../app/lib/series.server";
import { checkUnpublished } from "../app/lib/unpublished.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
import type { MetadataProvider, ScreenMovie, ScreenShow, ScreenSource } from "../app/providers/types";

type TestDb = ReturnType<typeof createTestDb>;
const DAY = 86_400_000;
const ymd = (inDays: number) => new Date(Date.now() + inDays * DAY).toISOString().slice(0, 10);
const PLOT = "The keeper finds out who has been moving the lights along the coast.";
const season = (number: number, more: Partial<ScreenShow["seasons"][number]> = {}) =>
  ({ id: 100 + number, number, episodes: 10, releaseDate: `${2018 + number}-03-01`, posterUrl: `https://img.example/${number}.jpg`, overview: PLOT, ...more });
const lights = (...seasons: ScreenShow["seasons"]): ScreenShow => ({ id: 5, title: "Harbor Lights", year: 2019, posterUrl: null, overview: null, seasons });
const film = (id: number, title: string, releaseDate: string | null, collectionId: number | null = 70): ScreenMovie =>
  ({ id, title, releaseDate, collectionId, posterUrl: `https://img.example/m${id}.jpg`, overview: PLOT });

/** TMDB as these tests have it, and what was asked of it. */
function tmdb(o: { shows?: ScreenShow[]; films?: ScreenMovie[]; down?: boolean }) {
  const asked: string[] = [];
  const ask = (what: string) => { asked.push(what); if (o.down) throw new ProviderUnavailableError("tmdb", 60_000, "down"); };
  const source: ScreenSource = {
    name: "tmdb", search: async () => [],
    movie: async (id) => { ask(`movie ${id}`); return o.films?.find((f) => f.id === id) ?? null; },
    show: async (id) => { ask(`show ${id}`); return o.shows?.find((s) => s.id === id) ?? null; },
    collection: async (id) => { ask(`collection ${id}`); return o.films?.filter((f) => f.collectionId === id) ?? null; },
  };
  return { source, asked };
}
const books: MetadataProvider = { name: "books", searchWorks: async () => { throw new Error("a book source was asked"); }, lookupByIsbn: async () => null };
const check = (db: TestDb, screenSource: ScreenSource | null) => runReleaseCheck(db, [books], { screenSource });
const rows = (db: TestDb) => db.select().from(release).all();
const byTitle = (db: TestDb, title: string) => db.select().from(work).where(eq(work.title, title)).get()!;
const entryOf = (db: TestDb, workId: number) => db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get();

function followedShow(db: TestDb, show = lights(season(1), season(2))) {
  const r = addShow(db, show, { through: 2, current: null, episode: null, follow: true });
  if ("error" in r) throw new Error(r.error);
  return r.seriesId;
}
function followedFilms(db: TestDb, films: ScreenMovie[]) {
  const { seriesId } = createSeries(db, { name: "Ferry Films", mediaType: "movie" });
  films.forEach((f, i) => addWorkToSeries(db, seriesId, addMovie(db, f, "read").workId, i + 1));
  db.insert(follow).values({ targetType: "series", targetId: seriesId, status: "active" }).run();
  return seriesId;
}

test("a new season of a followed show lands in Releases once, and no book source is asked", async () => {
  const db = createTestDb();
  const seriesId = followedShow(db);
  const date = ymd(40);
  const { source } = tmdb({ shows: [lights(season(1), season(2), season(3, { releaseDate: date }))] });
  expect(await check(db, source)).toMatchObject({ checked: 1, found: 1, failures: 0 });
  expect(await check(db, source)).toMatchObject({ found: 0 });
  expect(rows(db)).toHaveLength(1);
  const [group] = inboxGroups(db, { showAll: false }).groups;
  expect(group).toMatchObject({ targetId: seriesId, rows: [{ title: "Harbor Lights: Season 3", publicationDate: date, mediaType: "tv", plot: PLOT, plotChecked: true }] });
});

test("a season already listed as announced is told of too; one that is out, or has a status, is not", async () => {
  const db = createTestDb();
  const show = lights(season(1), season(2), season(3), season(4, { releaseDate: ymd(30) }), season(5, { releaseDate: null, episodes: null }));
  followedShow(db, show);
  db.insert(libraryEntry).values({ workId: byTitle(db, "Harbor Lights: Season 5").id, status: "want_to_read" }).run();
  await check(db, tmdb({ shows: [show] }).source);
  expect(rows(db).map((r) => r.title)).toEqual(["Harbor Lights: Season 4"]);
});

test("a check brings a row still undecided up to date, and leaves a dismissed one alone", async () => {
  const db = createTestDb();
  followedShow(db);
  const later = (n: number, more = {}) => season(n, { releaseDate: null, episodes: null, overview: null, ...more });
  await check(db, tmdb({ shows: [lights(season(1), season(2), later(3), later(4))] }).source);
  const [three, four] = rows(db);
  dismissReleases(db, [four.id]);
  const date = ymd(60);
  await check(db, tmdb({ shows: [lights(season(1), season(2), later(3, { releaseDate: date, overview: PLOT }), later(4, { releaseDate: date }))] }).source);
  expect(rows(db)).toHaveLength(2);
  expect(rows(db).find((r) => r.id === three.id)).toMatchObject({ publicationDate: date, plot: PLOT, plotSource: "tmdb", state: "new" });
  expect(rows(db).find((r) => r.id === four.id)).toMatchObject({ publicationDate: null, state: "dismissed" });
});

test("a check updates the episode count, but not one typed in, and settles a row whose season now has a status", async () => {
  const db = createTestDb();
  followedShow(db);
  db.update(work).set({ episodeCount: 8, episodeCountOwn: true }).where(eq(work.title, "Harbor Lights: Season 1")).run();
  const show = lights(season(1, { episodes: 12 }), season(2, { episodes: 12 }), season(3, { releaseDate: ymd(9) }));
  await check(db, tmdb({ shows: [show] }).source);
  expect(["1", "2"].map((n) => byTitle(db, `Harbor Lights: Season ${n}`).episodeCount)).toEqual([8, 12]);
  expect(rows(db)[0].state).toBe("new");
  addShow(db, show, { through: 2, current: 3, episode: null, follow: true });
  await check(db, tmdb({ shows: [show] }).source);
  expect(rows(db)[0].state).toBe("added");
});

test("adding a found season puts it in its show, waits for its day, then alerts once", async () => {
  const db = createTestDb();
  const seriesId = followedShow(db);
  const date = ymd(5);
  const { source } = tmdb({ shows: [lights(season(1), season(2), season(3, { releaseDate: date }))] });
  await check(db, source);
  // Even asked for the library only: a season outside its show would be lost.
  const id = addReleaseToLibrary(db, rows(db)[0].id, { status: "want_to_read", linkSeries: false });
  expect(seriesProgress(db, seriesId).works.map((w) => [w.position, w.status])).toEqual([[1, "read"], [2, "read"], [3, "want_to_read"]]);
  expect(db.select().from(work).where(eq(work.id, id)).get()).toMatchObject({ mediaType: "tv", unpublished: true, releaseDate: date, description: PLOT, descriptionSource: "tmdb", detailsCheckedAt: null });
  expect(db.select().from(externalId).where(and(eq(externalId.entityType, "work"), eq(externalId.entityId, id))).all()).toMatchObject([{ provider: "tmdb_season", value: "103" }]);
  await refreshScreen(db, source, { now: new Date() });
  expect(db.select().from(work).where(eq(work.id, id)).get()).toMatchObject({ posterUrl: "https://img.example/3.jpg", episodeCount: 10, unpublished: true });

  // Midday, so it is that date here as well as in UTC: alerts go by the local day.
  const theDay = new Date(`${date}T12:00:00Z`);
  expect(dueAlerts(db, theDay)).toEqual([]);
  await checkUnpublished(db, null, theDay);
  expect(dueAlerts(db, theDay).map((a) => [a.workId, a.push.message])).toEqual([[id, "Harbor Lights: Season 3"]]);
});

test("adding a season that is already listed gives that one the status", async () => {
  const db = createTestDb();
  const show = lights(season(1), season(2), season(3, { releaseDate: ymd(30) }));
  followedShow(db, show);
  await check(db, tmdb({ shows: [show] }).source);
  const listed = byTitle(db, "Harbor Lights: Season 3").id;
  expect(entryOf(db, listed)).toBeUndefined();
  expect(addReleaseToLibrary(db, rows(db)[0].id, { status: "want_to_read", linkSeries: true })).toBe(listed);
  expect(entryOf(db, listed)).toMatchObject({ status: "want_to_read" });
  expect(db.select().from(work).all()).toHaveLength(3);
});

test("a followed series of films is checked through the collections its films belong to", async () => {
  const db = createTestDb();
  const [one, two] = [film(1, "Night Ferry", "2001-05-01"), film(2, "Night Ferry Returns", "2004-05-01")];
  const other = film(3, "Fog Harbor", "2006-05-01", 71);
  const loner = film(4, "Salt Roads", "2007-05-01", null);
  const coming = film(8, "Fog Harbor Rising", ymd(90), 71);
  const undated = film(9, "Night Ferry Forever", null);
  const here = addMovie(db, two, "read").workId;
  const seriesId = followedFilms(db, [one, other, loner]);
  const { source, asked } = tmdb({ films: [one, two, other, loner, coming, undated] });
  expect(await check(db, source)).toMatchObject({ found: 2, failures: 0 });
  expect(asked.filter((a) => a.startsWith("collection")).sort()).toEqual(["collection 70", "collection 71"]);
  // Night Ferry Returns is in the library already, in no series.
  expect(rows(db).map((r) => r.title).sort()).toEqual(["Fog Harbor Rising", "Night Ferry Forever"]);
  expect(here).toBeGreaterThan(0);

  const id = addReleaseToLibrary(db, rows(db).find((r) => r.title === "Fog Harbor Rising")!.id, { status: "want_to_read", linkSeries: true });
  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, id)).get()).toMatchObject({ seriesId, position: 4 });
  const last = addReleaseToLibrary(db, rows(db).find((r) => r.title === "Night Ferry Forever")!.id, { status: "want_to_read", linkSeries: false });
  expect(db.select().from(work).where(eq(work.id, last)).get()).toMatchObject({ mediaType: "movie", unpublished: true, firstPublicationYear: null });
  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, last)).get()).toBeUndefined();
});

test("a found film older than the last one gets no number, since its place isn't known", async () => {
  const db = createTestDb();
  const [one, two, three] = [film(1, "Night Ferry", "2001-05-01"), film(2, "Night Ferry Returns", "2004-05-01"), film(3, "Last Ferry", "2009-05-01")];
  followedFilms(db, [one, three]);
  await check(db, tmdb({ films: [one, two, three] }).source);
  const id = addReleaseToLibrary(db, rows(db)[0].id, { status: "read", linkSeries: true });
  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, id)).get()).toMatchObject({ position: null });
  expect(db.select().from(work).where(eq(work.id, id)).get()).toMatchObject({ unpublished: false, firstPublicationYear: 2004, releaseDate: "2004-05-01" });
});

test("TMDB being down is reported and tried again; with no token, or nothing matched, the follow is just passed over", async () => {
  const db = createTestDb();
  const seriesId = followedShow(db);
  const f = () => db.select().from(follow).where(eq(follow.targetId, seriesId)).get()!;
  expect(await check(db, tmdb({ down: true }).source)).toMatchObject({ checked: 0, failures: 1, degraded: 1 });
  expect(f().lastCheckedAt).toBeNull();
  expect(await check(db, null)).toMatchObject({ checked: 1, found: 0, failures: 0 });
  expect(f().lastCheckedAt).not.toBeNull();
  const byHand = createTestDb();
  addScreenByHand(byHand, { type: "tv", title: "", year: null, episodes: null, seriesName: "Fog Patrol", position: 1, status: "read" });
  byHand.insert(follow).values({ targetType: "series", targetId: byHand.select().from(series).get()!.id, status: "active" }).run();
  const quiet = tmdb({});
  expect(await check(byHand, quiet.source)).toMatchObject({ checked: 1, found: 0, failures: 0 });
  expect(quiet.asked).toEqual([]);
});

test("TMDB's plot on a release goes after six months unconfirmed, and book sources never look one up", async () => {
  const db = createTestDb();
  followedShow(db);
  await check(db, tmdb({ shows: [lights(season(1), season(2), season(3, { releaseDate: null })) ] }).source);
  const stored = JSON.stringify(rows(db)[0]);
  // The row keeps the title, number and date for good, so nothing else from TMDB may sit in it.
  expect(stored).not.toContain("img.example");
  expect(rows(db)[0].rawData).not.toContain("keeper");
  await refreshScreen(db, null, { now: new Date(Date.now() + 170 * DAY) });
  expect(rows(db)[0].plot).toBe(PLOT);
  await refreshScreen(db, null, { now: new Date(Date.now() + 190 * DAY) });
  expect(rows(db)[0]).toMatchObject({ plot: null, title: "Harbor Lights: Season 3" });
  expect(dueReleases(db, new Date(Date.now() + 190 * DAY))).toEqual([]);
});

test("the weekly summary names what it found, and the daily job checks shows", async () => {
  const db = createTestDb();
  followedShow(db);
  const { source, asked } = tmdb({ shows: [lights(season(1), season(2), season(3, { releaseDate: "2031-05-04" }))] });
  await runNotify({ db, providers: [books], seriesSource: null, screenSource: source, config: null, now: new Date() });
  expect(asked).toEqual(["show 5"]);
  const title = () => weeklySummary(db, null, new Date())!.title;
  expect(weeklySummary(db, null, new Date())).toEqual({ title: "1 new season in what you follow", message: "Harbor Lights: Season 3 · Harbor Lights (May 4, 2031)" });
  const f = db.select().from(follow).get()!.id;
  const more = (t: string, mediaType?: string) => db.insert(release).values({ followId: f, title: t, provider: "p", providerRef: t, matchKey: t, rawData: JSON.stringify({ mediaType }) }).run();
  more("Night Ferry", "movie");
  expect(title()).toBe("2 new seasons and films in what you follow");
  more("Salt Roads");
  expect(title()).toBe("3 new in what you follow");
});

test("a show's own page lists what was found", async () => {
  const db = createTestDb();
  const seriesId = followedShow(db);
  await check(db, tmdb({ shows: [lights(season(1), season(2), season(3))] }).source);
  expect(seriesCandidates(db, seriesId).map((c) => c.title)).toEqual(["Harbor Lights: Season 3"]);
});
