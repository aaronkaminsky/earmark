import type { Db } from "../db/client.server";
import { series } from "../db/schema";
import type { IsbnMembership, SeriesSource } from "../providers/types";
import { linkWorkToBook } from "./hardcover-link.server";
import { READING_SQL } from "./media";
import { normalizeSeriesName } from "./normalize";
import type { SeriesOption, SeriesSuggestion } from "./series-suggestions";
import { addWorkToSeries } from "./series.server";
import { seriesFamilies } from "./series-type.server";

type UnplacedWork = { workId: number; title: string; isbn: string };

/** The creator's books that are in no series and have an ISBN to look them up by. */
export function worksWithoutSeries(db: Db, creatorId: number): UnplacedWork[] {
  return (db.$client.prepare(
    `SELECT w.id workId, w.title,
            (SELECT COALESCE(e.isbn_13, e.isbn_10) FROM edition e
             WHERE e.work_id = w.id AND COALESCE(e.isbn_13, e.isbn_10) IS NOT NULL
             ORDER BY e.id LIMIT 1) isbn
     FROM work w
     WHERE w.media_type IN ${READING_SQL}
       AND EXISTS (SELECT 1 FROM work_creator wc WHERE wc.work_id = w.id AND wc.creator_id = ?)
       AND NOT EXISTS (SELECT 1 FROM series_work sw WHERE sw.work_id = w.id)
     ORDER BY w.title COLLATE NOCASE, w.id`,
  ).all(creatorId) as (Omit<UnplacedWork, "isbn"> & { isbn: string | null })[])
    .filter((r): r is UnplacedWork => !!r.isbn);
}

/** Finds the library's own series for a Hardcover one: by its match, else by name. */
function librarySeriesFinder(db: Db) {
  const reading = new Set(seriesFamilies(db).filter((s) => s.family === "reading").map((s) => s.id));
  const rows = db.select().from(series).all().filter((s) => reading.has(s.id));
  return (s: { externalId: string; name: string }) =>
    rows.find((r) => String(r.hardcoverSeriesId) === s.externalId)
    ?? rows.find((r) => normalizeSeriesName(r.name) === normalizeSeriesName(s.name));
}

type Found = UnplacedWork & { hit: IsbnMembership };

async function lookUp(db: Db, source: SeriesSource, creatorId: number): Promise<Found[]> {
  const works = worksWithoutSeries(db, creatorId);
  if (!works.length || !source.seriesByIsbn) return [];
  const hits = await source.seriesByIsbn(works.map((w) => w.isbn));
  return works.flatMap((w) => {
    const hit = hits.get(w.isbn);
    return hit?.series.length ? [{ ...w, hit }] : [];
  });
}

/** Series the source puts the creator's unplaced books in. A book it knows no series for is left out. */
export async function suggestSeries(db: Db, source: SeriesSource, creatorId: number): Promise<SeriesSuggestion[]> {
  const found = await lookUp(db, source, creatorId);
  const inLibrary = librarySeriesFinder(db);
  return found.map(({ workId, title, hit }) => {
    const options = hit.series.map((s): SeriesOption => {
      const own = inLibrary(s);
      return { id: s.externalId, name: own?.name ?? s.name, position: s.position, isNew: !own };
    });
    // A series you already keep is the likelier answer than an umbrella you don't.
    return { workId, title, options: [...options.filter((o) => !o.isNew), ...options.filter((o) => o.isNew)] };
  });
}

/**
 * Puts each picked work in the series picked for it (work id -> the source's series id), creating series the
 * library lacks. A work that has since been placed is skipped; a series the source doesn't list for the book
 * refuses the whole batch.
 */
export async function linkSuggestedSeries(db: Db, source: SeriesSource, creatorId: number, picks: Map<number, string>): Promise<void> {
  const found = (await lookUp(db, source, creatorId)).filter((f) => picks.has(f.workId));
  db.transaction(() => {
    // Placed while the lookup ran (a second tab, a double click)?
    const open = new Set(worksWithoutSeries(db, creatorId).map((w) => w.workId));
    for (const { workId, hit } of found) {
      if (!open.has(workId)) continue;
      const pick = hit.series.find((s) => s.externalId === picks.get(workId));
      if (!pick) throw new Error("series was not offered");
      const target = librarySeriesFinder(db)(pick) ?? db.insert(series).values({
        name: pick.name, hardcoverSeriesId: Number(pick.externalId), hardcoverName: pick.name, hardcoverSlug: pick.slug,
        hardcoverStatus: "matched", hardcoverCheckedAt: new Date().toISOString(),
      }).returning().get();
      addWorkToSeries(db, target.id, workId, pick.position);
      linkWorkToBook(db, workId, hit.bookId);
    }
  });
}
