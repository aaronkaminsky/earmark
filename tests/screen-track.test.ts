import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, follow, libraryEntry, providerCache, release, series, work } from "../app/db/schema";
import { editBook } from "../app/lib/book-edits.server";
import { nextUpWidget, readingNow } from "../app/lib/dashboard.server";
import { setStatus } from "../app/lib/read-dates.server";
import { runReleaseCheck } from "../app/lib/releases.server";
import { addMovie, addScreenByHand, addShow, matchMovie, matchSeason, refreshScreen, setBookmark, type ShowProgress } from "../app/lib/screen.server";
import { seriesProgress } from "../app/lib/series.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
import type { MetadataProvider, ScreenMovie, ScreenShow, ScreenSource } from "../app/providers/types";

type TestDb = ReturnType<typeof createTestDb>;
const PLOT = "The keeper finds out who has been moving the lights along the coast.";
const NEWER = "The keeper and her brother learn that the wrecks were never accidents.";
const show = (n = 3, more: Partial<ScreenShow> = {}): ScreenShow => ({
  id: 5, title: "Harbor Lights", year: 2019, posterUrl: null, overview: null, ...more,
  seasons: Array.from({ length: n }, (_, i) => ({ id: 101 + i, number: i + 1, episodes: 10, releaseDate: `${2019 + i}-03-01`, posterUrl: "https://img.example/p.jpg", overview: PLOT })),
});
const ferry: ScreenMovie = { id: 9, title: "Night Ferry", releaseDate: "2021-06-04", posterUrl: "https://img.example/f.jpg", overview: PLOT };
const sourceOf = (s: ScreenShow | null, m: ScreenMovie | null = null): ScreenSource => ({
  name: "test", search: async () => [], movie: async (id) => (m?.id === id ? m : null), show: async (id) => (s?.id === id ? s : null),
});
function withShow(p: Partial<ShowProgress> = {}, s = show()) {
  const db = createTestDb();
  const r = addShow(db, s, { through: 1, current: 2, episode: 4, follow: true, ...p });
  if ("error" in r) throw new Error(r.error);
  const id = (n: number) => seriesProgress(db, r.seriesId).works.find((w) => w.position === n)!.workId;
  return { db, seriesId: r.seriesId, id };
}
const entryOf = (db: TestDb, workId: number) => db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get();
const workOf = (db: TestDb, workId: number) => db.select().from(work).where(eq(work.id, workId)).get()!;
const days = (n: number) => new Date(Date.now() + n * 86_400_000);
const form = (fields: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };

test("the bookmark moves within the season being watched", () => {
  const { db, id } = withShow();
  expect(setBookmark(db, id(2), "7")).toEqual({ ok: true });
  expect(entryOf(db, id(2))!.lastEpisode).toBe(7);
  for (const bad of ["11", "0", "2.5", "x"]) expect(setBookmark(db, id(2), bad)).toHaveProperty("error");
  expect(setBookmark(db, id(1), "3")).toHaveProperty("error");
  expect(entryOf(db, id(2))!.lastEpisode).toBe(7);
  expect(setBookmark(db, id(2), "")).toEqual({ ok: true });
  expect(entryOf(db, id(2))!.lastEpisode).toBeNull();
  db.update(work).set({ episodeCount: null }).where(eq(work.id, id(2))).run();
  expect(setBookmark(db, id(2), "40")).toEqual({ ok: true });
});

test("Finished pressed by mistake and taken back keeps the bookmark; watching again later starts clean", () => {
  const { db, id } = withShow();
  setStatus(db, id(2), "read");
  setStatus(db, id(2), "in_progress");
  expect(entryOf(db, id(2))).toMatchObject({ status: "in_progress", lastEpisode: 4 });
  setStatus(db, id(2), "read");
  db.$client.prepare("UPDATE consumption_event SET occurred_at = '2020-01-01' WHERE work_id = ?").run(id(2));
  setStatus(db, id(2), "in_progress");
  expect(entryOf(db, id(2))).toMatchObject({ status: "in_progress", lastEpisode: null });
});

test("Now shows the season underway with its bookmark, and offers the next one only when it is finished", async () => {
  const { db, id } = withShow();
  expect(readingNow(db)).toMatchObject([{ title: "Harbor Lights: Season 2", lastEpisode: 4, episodeCount: 10 }]);
  expect(await nextUpWidget(db, null)).toEqual([]);
  setStatus(db, id(2), "read");
  expect(await nextUpWidget(db, null)).toMatchObject([{ title: "Harbor Lights: Season 3", mediaType: "tv" }]);
});

test("the release check passes over a show, and still asks about books", async () => {
  const { db } = withShow();
  const asked: string[] = [];
  const books: MetadataProvider = { name: "b", lookupByIsbn: async () => null, searchWorks: async (q) => { asked.push(q.author ?? ""); return []; } };
  const stats = await runReleaseCheck(db, [books], {});
  expect(stats).toMatchObject({ checked: 1, failures: 0 });
  expect(asked).toEqual([]);
  expect(db.select().from(release).all()).toEqual([]);
  expect(db.select().from(follow).get()!.lastCheckedAt).not.toBeNull();
});

test("the user's own episode count and plot stay when TMDB is asked again", async () => {
  const { db, id } = withShow();
  expect(editBook(db, id(1), form({ intent: "set_episodes", episodes: "8" }))).toMatchObject({ ok: true, undo: { episodes: "10", own: "0" } });
  expect(editBook(db, id(1), form({ intent: "set_episodes", episodes: "eight" }))).toHaveProperty("error");
  editBook(db, id(1), form({ intent: "set_plot", plot: "Mine." }));
  const later = show();
  later.seasons.forEach((s) => { s.episodes = 12; s.overview = NEWER; });
  await refreshScreen(db, sourceOf(later), { now: days(89) });
  expect(workOf(db, id(2)).episodeCount).toBe(10);
  await refreshScreen(db, sourceOf(later), { now: days(91) });
  expect(workOf(db, id(1))).toMatchObject({ episodeCount: 8, description: "Mine." });
  expect(workOf(db, id(2))).toMatchObject({ episodeCount: 12, description: NEWER });
  editBook(db, id(1), form({ intent: "set_episodes", episodes: "" }));
  await refreshScreen(db, sourceOf(later), { now: days(92) });
  expect(workOf(db, id(1))).toMatchObject({ episodeCount: 12, episodeCountOwn: false });
});

test("what is still to come is asked about weekly, and a moved date moves", async () => {
  const soon = days(60).toISOString().slice(0, 10);
  const moved = days(80).toISOString().slice(0, 10);
  const s = show(2);
  s.seasons[1].releaseDate = soon;
  const { db, id } = withShow({ current: null, episode: null }, s);
  expect(workOf(db, id(2))).toMatchObject({ unpublished: true, releaseDate: soon });
  s.seasons[1].releaseDate = moved;
  await refreshScreen(db, sourceOf(s), { now: days(8) });
  expect(workOf(db, id(2))).toMatchObject({ unpublished: true, releaseDate: moved });
});

test("after six months without an answer what TMDB said goes, and what the user has stays", async () => {
  const { db, id } = withShow();
  editBook(db, id(1), form({ intent: "set_episodes", episodes: "8" }));
  const byHand = addScreenByHand(db, { type: "tv", title: "Old Show", year: 1970, episodes: 6, seriesName: "", position: null, status: "read" }) as { workId: number };
  db.insert(providerCache).values([{ provider: "tmdb", key: "a", payload: "{}", expiresAt: days(-1).toISOString() }, { provider: "openlibrary", key: "b", payload: "{}", expiresAt: days(-1).toISOString() }]).run();
  const down: ScreenSource = { ...sourceOf(null), show: async () => { throw new ProviderUnavailableError("tmdb", 1, "down"); } };
  await refreshScreen(db, down, { now: days(179) });
  expect(workOf(db, id(2)).description).toBe(PLOT);
  await refreshScreen(db, null, { now: days(181) });
  expect(workOf(db, id(2))).toMatchObject({ title: "Harbor Lights: Season 2", firstPublicationYear: 2020, description: null, descriptionSource: null, posterUrl: null, episodeCount: null });
  expect(workOf(db, id(1)).episodeCount).toBe(8);
  expect(entryOf(db, id(2))).toMatchObject({ status: "in_progress", lastEpisode: 4 });
  expect(workOf(db, byHand.workId).episodeCount).toBe(6);
  expect(db.select().from(providerCache).all().map((c) => c.provider)).toEqual(["openlibrary"]);
  await refreshScreen(db, sourceOf(show()), { now: days(182) });
  expect(workOf(db, id(2))).toMatchObject({ description: PLOT, episodeCount: 10 });
});

test("a film already here is matched by hand, keeping its title, year and status; a corrected match takes the new year", () => {
  const db = createTestDb();
  const mine = (addScreenByHand(db, { type: "movie", title: "Night ferry (DVD)", year: 1999, episodes: null, seriesName: "", position: null, status: "read" }) as { workId: number }).workId;
  expect(matchMovie(db, mine, ferry)).toEqual({ ok: true });
  expect(workOf(db, mine)).toMatchObject({ title: "Night ferry (DVD)", firstPublicationYear: 1999, description: PLOT, posterUrl: ferry.posterUrl });
  expect(matchMovie(db, mine, { ...ferry, id: 10, releaseDate: "1961-02-01", overview: NEWER })).toEqual({ ok: true });
  expect(workOf(db, mine)).toMatchObject({ firstPublicationYear: 1961, description: NEWER });
  expect(db.select().from(externalId).all().map((x) => x.value)).toEqual(["10"]);
  const other = addMovie(db, ferry, "want_to_read").workId;
  expect(matchMovie(db, mine, ferry)).toMatchObject({ error: expect.any(String), book: { id: other, title: "Night Ferry" } });
});

test("a season already here is matched to its show, which lists the others with no status", () => {
  const db = createTestDb();
  const mine = (addScreenByHand(db, { type: "tv", title: "Harbor lights, the second season", year: null, episodes: null, seriesName: "", position: null, status: "read" }) as { workId: number }).workId;
  expect(matchSeason(db, mine, show(), 2)).toEqual({ ok: true });
  const [s] = db.select().from(series).all();
  expect(seriesProgress(db, s.id).works.map((w) => [w.title, w.position, w.status])).toEqual([
    ["Harbor Lights: Season 1", 1, null], ["Harbor lights, the second season", 2, "read"], ["Harbor Lights: Season 3", 3, null]]);
  expect(workOf(db, mine)).toMatchObject({ firstPublicationYear: 2020, episodeCount: 10 });
  expect(matchSeason(db, mine, show(), 9)).toHaveProperty("error");
});

test("moving a season to the right show removes the wrong one, unless the user has recorded something in it", () => {
  const other = show(2, { id: 6, title: "Harbor Nights" });
  other.seasons.forEach((s) => { s.id += 100; });
  const db = createTestDb();
  const mine = (addScreenByHand(db, { type: "tv", title: "Harbor", year: null, episodes: null, seriesName: "", position: null, status: "read" }) as { workId: number }).workId;
  matchSeason(db, mine, show(), 1);
  matchSeason(db, mine, other, 1);
  expect(db.select().from(series).all().map((s) => s.name)).toEqual(["Harbor Nights"]);
  expect(db.select().from(work).all()).toHaveLength(2);

  const kept = withShow({ through: 2, current: null, episode: null, follow: false });
  matchSeason(kept.db, kept.id(1), other, 1);
  expect(kept.db.select().from(series).all().map((s) => s.name)).toEqual(["Harbor Lights", "Harbor Nights"]);
});

test("matching takes over a season that was only listed, and refuses one with something recorded", () => {
  const { db, id } = withShow();
  const extra = (addScreenByHand(db, { type: "tv", title: "Lights 3", year: null, episodes: null, seriesName: "", position: null, status: "read" }) as { workId: number }).workId;
  expect(matchSeason(db, extra, show(), 1)).toMatchObject({ error: expect.any(String), book: { id: id(1) } });
  expect(matchSeason(db, extra, show(), 3)).toEqual({ ok: true });
  expect(id(3)).toBe(extra);
});
