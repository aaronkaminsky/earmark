import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { externalId, libraryEntry, release, seriesWork, work } from "../db/schema";
import type { ScreenFacts, ScreenMovie, ScreenSource, WorkCandidate } from "../providers/types";
import { cleanPlot } from "./book-text";
import { matchKey } from "./normalize";
import { addWorkToSeries } from "./series.server";
import { link, movieHere, seasonHere, seasonTitle, TMDB_MOVIE, TMDB_SEASON, TMDB_SHOW, today, writeFacts } from "./screen.server";

/** What a release row keeps for good about a find: its title, number and date. TMDB allows no more than that. */
type Found = { provider: typeof TMDB_MOVIE | typeof TMDB_SEASON; id: number; title: string; number: number | null; facts: ScreenFacts };

const hasStatus = (db: Db, workId: number) => !!db.select({ id: libraryEntry.id }).from(libraryEntry).where(eq(libraryEntry.workId, workId)).get();
const stillToCome = (db: Db, workId: number) => db.select({ u: work.unpublished }).from(work).where(eq(work.id, workId)).get()!.u;

/** Records a find, or brings its undecided row up to date: TMDB's dates and titles move. True when it is new. */
function note(db: Db, followId: number, f: Found, now: Date): boolean {
  const plot = cleanPlot(f.facts.overview);
  const said = {
    title: f.title, matchKey: matchKey(f.title), publicationDate: f.facts.releaseDate,
    plot, plotSource: plot ? ("tmdb" as const) : null, plotCheckedAt: now.toISOString(),
  };
  const before = db.select().from(release).where(and(eq(release.followId, followId), eq(release.provider, f.provider), eq(release.providerRef, String(f.id)))).get();
  if (before) {
    if (before.state !== "new" && before.state !== "seen") return false;
    // A row of its new name may exist already; this one then keeps the name it has.
    const clash = db.select({ id: release.id }).from(release).where(and(eq(release.followId, followId), eq(release.matchKey, said.matchKey))).get();
    const { title, matchKey: key, ...rest } = said;
    db.update(release).set(clash && clash.id !== before.id ? rest : { title, matchKey: key, ...rest }).where(eq(release.id, before.id)).run();
    return false;
  }
  const candidate: WorkCandidate = {
    provider: f.provider, externalId: String(f.id), title: f.title, authors: [], isbns: [],
    mediaType: f.provider === TMDB_SEASON ? "tv" : "movie", seriesPosition: f.number ?? undefined,
  };
  return db.insert(release).values({
    followId, provider: f.provider, providerRef: String(f.id), rawData: JSON.stringify(candidate), ...said,
  }).onConflictDoNothing().run().changes > 0;
}

/** Already in the library with a status: a row still asking about it is settled. */
function settle(db: Db, followId: number, provider: string, id: number): void {
  db.update(release).set({ state: "added", updatedAt: new Date().toISOString() })
    .where(and(eq(release.followId, followId), eq(release.provider, provider), eq(release.providerRef, String(id)), inArray(release.state, ["new", "seen"]))).run();
}

/**
 * Checks a followed series of films or seasons: its show for new seasons, and the collections its films belong to for new
 * films. Something listed with no status is still told of while it is to come, since nothing else would. Returns how many
 * finds are new. Throws what the source throws.
 */
export async function checkScreenFollow(db: Db, followId: number, seriesId: number, source: ScreenSource, now = new Date()): Promise<number> {
  let found = 0;
  const consider = (here: number | null, f: Found) => {
    if (here !== null && hasStatus(db, here)) settle(db, followId, f.provider, f.id);
    else if ((here === null || stillToCome(db, here)) && note(db, followId, f, now)) found++;
  };

  const shows = db.select({ id: externalId.value }).from(externalId)
    .where(and(eq(externalId.entityType, "series"), eq(externalId.entityId, seriesId), eq(externalId.provider, TMDB_SHOW))).all();
  for (const { id } of shows) {
    const show = await source.show(Number(id));
    for (const s of show?.seasons ?? []) {
      db.transaction(() => {
        const here = seasonHere(db, seriesId, s);
        if (here !== null) {
          link(db, "work", here, TMDB_SEASON, s.id);
          writeFacts(db, here, s, { now });
        }
        consider(here, { provider: TMDB_SEASON, id: s.id, title: seasonTitle(show!.title, s.number), number: s.number, facts: s });
      });
    }
  }

  const films = db.select({ id: externalId.value }).from(seriesWork)
    .innerJoin(externalId, and(eq(externalId.entityType, "work"), eq(externalId.entityId, seriesWork.workId), eq(externalId.provider, TMDB_MOVIE)))
    .where(eq(seriesWork.seriesId, seriesId)).all();
  const collections = new Set<number>();
  for (const { id } of films) {
    const collectionId = (await source.movie(Number(id)))?.collectionId;
    if (collectionId) collections.add(collectionId);
  }
  for (const id of collections) {
    for (const m of (await source.collection?.(id)) ?? []) {
      consider(movieHere(db, m), { provider: TMDB_MOVIE, id: m.id, title: m.title, number: null, facts: m });
    }
  }
  return found;
}

/** The number after the last, for a film that comes after every numbered one here; null when its place isn't clear. */
function nextNumber(db: Db, seriesId: number, date: string | null): number | null {
  const last = db.$client.prepare(
    `SELECT max(sw.position) number, max(COALESCE(w.release_date, w.first_publication_year || '-12-31')) date
     FROM series_work sw JOIN work w ON w.id = sw.work_id WHERE sw.series_id = ? AND COALESCE(sw.kind, 'main') = 'main' AND sw.position IS NOT NULL`,
  ).get(seriesId) as { number: number | null; date: string | null };
  if (last.number === null || (date !== null && last.date !== null && date <= last.date)) return null;
  return Math.floor(last.number) + 1;
}

/**
 * The work for a find being added: the one already listed, else a new one. Its poster and episodes are looked up when the
 * next page opens. A season always joins its show; a film joins the followed series when `linkSeries` is set.
 */
export function addFound(db: Db, seriesId: number, c: WorkCandidate, date: string | null, linkSeries: boolean, now = new Date()): number {
  const id = Number(c.externalId);
  const isSeason = c.mediaType === "tv";
  const number = c.seriesPosition ?? null;
  const asMovie: ScreenMovie = { id, title: c.title, releaseDate: date, posterUrl: null, overview: null };
  const here = isSeason ? seasonHere(db, seriesId, { id, number: number! }) : movieHere(db, asMovie);
  const workId = here ?? db.insert(work).values({
    title: c.title, mediaType: c.mediaType, releaseDate: date, firstPublicationYear: date ? Number(date.slice(0, 4)) : null,
    // Found through a show or a collection, one with no date is only announced.
    unpublished: date === null || date > today(now),
  }).returning().get().id;
  link(db, "work", workId, isSeason ? TMDB_SEASON : TMDB_MOVIE, id);
  if (isSeason || linkSeries) addWorkToSeries(db, seriesId, workId, isSeason ? number : nextNumber(db, seriesId, date));
  return workId;
}
