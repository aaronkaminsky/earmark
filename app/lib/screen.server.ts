import { and, eq, isNull, ne, or } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { externalId, libraryEntry, work } from "../db/schema";
import type { ScreenFacts, ScreenMovie, ScreenSeason, ScreenShow } from "../providers/types";
import { cleanPlot } from "./book-text";
import { deleteWork, recordManualRead, upsertLibraryEntry } from "./catalog.server";
import { setSeriesFollowStatus } from "./follows.server";
import type { LibraryStatus } from "./import.server";
import { WATCHING_SQL } from "./media";
import { normalizeSeriesName } from "./normalize";
import { addWorkToSeries, createSeries } from "./series.server";

/**
 * Films and shows. A film is a work; a show is a series and each of its seasons a work in it. TMDB numbers films, shows
 * and seasons separately, so each has its own provider name in external_id.
 */
export const TMDB_MOVIE = "tmdb_movie";
export const TMDB_SHOW = "tmdb_show";
export const TMDB_SEASON = "tmdb_season";

type Facts = ScreenFacts & { episodes?: number | null };

const idAt = (db: Db, entityType: "work" | "series", provider: string, value: number): number | null =>
  db.select({ id: externalId.entityId }).from(externalId)
    .where(and(eq(externalId.entityType, entityType), eq(externalId.provider, provider), eq(externalId.value, String(value)))).get()?.id ?? null;

const link = (db: Db, entityType: "work" | "series", entityId: number, provider: string, value: number) =>
  db.insert(externalId).values({ entityType, entityId, provider, value: String(value) }).onConflictDoNothing().run();

const today = (now: Date) => now.toISOString().slice(0, 10);

/**
 * Saves what TMDB says, leaving alone what the user typed. A date only fills a gap, or moves that of something not out yet:
 * its day arriving is noticed by checkUnpublished, as for books. `replace` is for a corrected match, whose year is the right one.
 */
export function writeFacts(db: Db, workId: number, f: Facts, o: { now: Date; isNew?: boolean; replace?: boolean }): void {
  const w = db.select().from(work).where(eq(work.id, workId)).get()!;
  const year = f.releaseDate ? Number(f.releaseDate.slice(0, 4)) : null;
  const dated = !!f.releaseDate && (o.isNew || o.replace || w.unpublished || w.firstPublicationYear === null);
  const plot = cleanPlot(f.overview);
  // A season with neither a date nor episodes is only announced.
  const toCome = f.releaseDate ? f.releaseDate > today(o.now) : f.episodes === null;
  db.update(work).set({
    ...(dated ? { firstPublicationYear: year, releaseDate: f.releaseDate } : {}),
    ...(o.isNew || (dated && toCome) ? { unpublished: toCome } : {}),
    posterUrl: f.posterUrl,
    ...(f.episodes !== undefined && !w.episodeCountOwn ? { episodeCount: f.episodes } : {}),
    detailsCheckedAt: o.now.toISOString(),
  }).where(eq(work.id, workId)).run();
  if (plot || w.descriptionSource === "tmdb") {
    db.update(work).set({ description: plot, descriptionSource: plot ? "tmdb" : null })
      .where(and(eq(work.id, workId), or(isNull(work.descriptionSource), ne(work.descriptionSource, "user")))).run();
  }
}

function setIfNone(db: Db, workId: number, status: LibraryStatus, lastEpisode: number | null = null): void {
  if (db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get()) return;
  upsertLibraryEntry(db, workId, { status, lastEpisode });
  recordManualRead(db, workId, status);
}

/** The film already here: the one linked to it, else one of its name that no other film claims and whose year doesn't differ. */
function movieHere(db: Db, m: ScreenMovie): number | null {
  const linked = idAt(db, "work", TMDB_MOVIE, m.id);
  if (linked) return linked;
  const year = m.releaseDate ? Number(m.releaseDate.slice(0, 4)) : null;
  const rows = db.$client.prepare(
    `SELECT w.id, w.title, w.first_publication_year year FROM work w WHERE w.media_type = 'movie'
       AND NOT EXISTS (SELECT 1 FROM external_id x WHERE x.entity_type = 'work' AND x.entity_id = w.id AND x.provider = ?)
     ORDER BY w.first_publication_year IS NULL, w.id`,
  ).all(TMDB_MOVIE) as { id: number; title: string; year: number | null }[];
  const name = normalizeSeriesName(m.title);
  return rows.find((r) => normalizeSeriesName(r.title) === name && (r.year === null || year === null || r.year === year))?.id ?? null;
}

/** Adds a film. One already in the library keeps its status and history, and gains whatever it lacked. */
export function addMovie(db: Db, m: ScreenMovie, status: LibraryStatus, now = new Date()): { workId: number; created: boolean } {
  return db.transaction(() => {
    const here = movieHere(db, m);
    const workId = here ?? db.insert(work).values({ title: m.title, mediaType: "movie" }).returning().get().id;
    link(db, "work", workId, TMDB_MOVIE, m.id);
    // A film with no date stays plain: old ones lack it too, so it doesn't mean "not out yet".
    writeFacts(db, workId, m, { now, isNew: !here });
    setIfNone(db, workId, status);
    return { workId, created: !here };
  });
}

/** The series for this show. One of its name is used unless it is another show's or holds films; then this one's year tells them apart. */
function seriesForShow(db: Db, show: ScreenShow): number {
  const linked = idAt(db, "series", TMDB_SHOW, show.id);
  if (linked) return linked;
  const taken = db.$client.prepare(
    `SELECT EXISTS (SELECT 1 FROM external_id x WHERE x.entity_type = 'series' AND x.entity_id = @id AND x.provider = '${TMDB_SHOW}')
         OR EXISTS (SELECT 1 FROM series_work sw JOIN work w ON w.id = sw.work_id WHERE sw.series_id = @id AND w.media_type <> 'tv') t`,
  );
  for (const name of [show.title, `${show.title} (${show.year ?? "TV"})`, `${show.title} (TMDB ${show.id})`]) {
    const { seriesId, created } = createSeries(db, { name, mediaType: "tv" });
    if (created || !(taken.get({ id: seriesId }) as { t: number }).t) {
      link(db, "series", seriesId, TMDB_SHOW, show.id);
      return seriesId;
    }
  }
  throw new Error("no name left for this show");
}

/** The season already here: the linked one, else one at its number that no TMDB season claims. */
function seasonHere(db: Db, seriesId: number, s: ScreenSeason): number | null {
  const linked = idAt(db, "work", TMDB_SEASON, s.id);
  if (linked) return linked;
  return (db.$client.prepare(
    `SELECT w.id FROM series_work sw JOIN work w ON w.id = sw.work_id
     WHERE sw.series_id = ? AND sw.position = ? AND w.media_type = 'tv' AND COALESCE(sw.kind, 'main') = 'main'
       AND NOT EXISTS (SELECT 1 FROM external_id x WHERE x.entity_type = 'work' AND x.entity_id = w.id AND x.provider = ?)
     ORDER BY w.id LIMIT 1`,
  ).get(seriesId, s.number, TMDB_SEASON) as { id: number } | undefined)?.id ?? null;
}

export const seasonTitle = (show: string, number: number) => `${show}: Season ${number}`;

/** Puts every season of the show in its series, with no status. Returns their works by season number, and how many are new. */
export function listSeasons(db: Db, show: ScreenShow, now: Date): { seriesId: number; byNumber: Map<number, number>; added: number } {
  const seriesId = seriesForShow(db, show);
  const byNumber = new Map<number, number>();
  let added = 0;
  for (const s of show.seasons) {
    const here = seasonHere(db, seriesId, s);
    const workId = here ?? db.insert(work).values({ title: seasonTitle(show.title, s.number), mediaType: "tv" }).returning().get().id;
    if (!here) {
      added++;
      addWorkToSeries(db, seriesId, workId, s.number);
    }
    link(db, "work", workId, TMDB_SEASON, s.id);
    writeFacts(db, workId, s, { now, isNew: !here });
    byNumber.set(s.number, workId);
  }
  return { seriesId, byNumber, added };
}

/** Where the user is in a show: every season up to `through` watched, and `current` underway, its last episode watched `episode`. */
export type ShowProgress = { through: number; current: number | null; episode: number | null; follow: boolean };

/**
 * Adds a show with its seasons. One not started yet is wanted by its first season alone, so it is one line in the library.
 * Seasons already here keep what is recorded.
 */
export function addShow(db: Db, show: ScreenShow, p: ShowProgress, now = new Date()): { seriesId: number; added: number } | { error: string } {
  const numbers = show.seasons.map((s) => s.number);
  if (!numbers.length) return { error: "TMDB lists no seasons for this show yet. You can add one by hand." };
  if (p.through !== 0 && !numbers.includes(p.through)) return { error: "Choose a season the show has." };
  if (p.current !== null && (!numbers.includes(p.current) || p.current <= p.through)) {
    return { error: "The season you're partway through has to come after the ones you've watched." };
  }
  if (p.episode !== null) {
    const of = show.seasons.find((s) => s.number === p.current);
    if (!of) return { error: "Choose the season that episode is in." };
    const bad = badEpisode(p.episode, of.episodes);
    if (bad) return { error: bad };
  }
  return db.transaction(() => {
    const { seriesId, byNumber, added } = listSeasons(db, show, now);
    for (const [number, workId] of byNumber) {
      if (number <= p.through) setIfNone(db, workId, "read");
      else if (number === p.current) setIfNone(db, workId, "in_progress", p.episode);
    }
    const started = [...byNumber.values()].some((id) => db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).get());
    if (!started) setIfNone(db, byNumber.get(numbers[0])!, "want_to_read");
    if (p.follow) setSeriesFollowStatus(db, seriesId, "active");
    return { seriesId, added };
  });
}

/** Why this can't be the last episode watched, or null when it can. */
export function badEpisode(episode: number, of: number | null): string | null {
  if (!Number.isInteger(episode) || episode < 1) return "Enter the episode as a whole number.";
  return of !== null && episode > of ? `This season has ${of} episodes.` : null;
}

export type HandScreen = {
  type: "movie" | "tv"; title: string; year: number | null; episodes: number | null;
  /** Its show or run of films: one here by that name, else a new one. */
  seriesName: string; position: number | null; status: LibraryStatus;
};

/** A film or season typed in. A season may leave its title out and be named after its show. */
export function addScreenByHand(db: Db, s: HandScreen): { workId: number } | { error: string } {
  const show = s.seriesName.trim().replace(/\s+/g, " ");
  const title = s.title.trim().replace(/\s+/g, " ") || (s.type === "tv" && show && s.position !== null ? seasonTitle(show, s.position) : "");
  if (!title) return { error: s.type === "tv" ? "Enter a title, or the show and the season number." : "Enter a title." };
  return db.transaction(() => {
    const episodes = s.type === "tv" ? s.episodes : null;
    const { id } = db.insert(work).values({
      title, mediaType: s.type, typeOwn: true, firstPublicationYear: s.year, episodeCount: episodes, episodeCountOwn: episodes !== null,
    }).returning().get();
    if (show) addWorkToSeries(db, createSeries(db, { name: show, mediaType: s.type }).seriesId, id, s.position);
    setIfNone(db, id, s.status);
    return { workId: id };
  });
}

/**
 * Films and seasons in this series that nothing else would list: no status, and no other series. They go when it does.
 * Call before taking them out of it.
 */
export function onlyListedIn(db: Db, seriesId: number): number[] {
  return (db.$client.prepare(
    `SELECT w.id FROM series_work sw JOIN work w ON w.id = sw.work_id
     WHERE sw.series_id = ? AND w.media_type IN ${WATCHING_SQL}
       AND NOT EXISTS (SELECT 1 FROM library_entry le WHERE le.work_id = w.id)
       AND NOT EXISTS (SELECT 1 FROM series_work o WHERE o.work_id = w.id AND o.series_id <> sw.series_id)`,
  ).all(seriesId) as { id: number }[]).map((r) => r.id);
}

export function deleteWorks(db: Db, workIds: number[]): void {
  for (const id of workIds) deleteWork(db, id);
}
