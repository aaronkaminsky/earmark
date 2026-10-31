import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { release, series } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import { getSeriesFollow } from "./follows.server";
import { compareSeries, type Comparison, type LibraryWork, type ReleaseRef } from "./series-compare";

function matchedSeries(db: Db, seriesId: number) {
  const s = db.select().from(series).where(eq(series.id, seriesId)).get();
  if (!s || (s.hardcoverStatus !== "matched" && s.hardcoverStatus !== "manual") || s.hardcoverSeriesId == null) return null;
  return s;
}

/**
 * The series compared with its Hardcover list, or null when the series is not matched or (with
 * cacheOnly) the list is not cached. With cacheOnly, an uncached ISBN simply has no isbnBookId.
 */
export async function loadComparison(
  db: Db, source: SeriesSource, seriesId: number, opts: { cacheOnly: boolean },
): Promise<Comparison | null> {
  const s = matchedSeries(db, seriesId);
  if (!s) return null;
  const members = await source.listMembers(String(s.hardcoverSeriesId), { cacheOnly: opts.cacheOnly });
  if (!members) return null;
  const rows = db.$client.prepare(
    `SELECT w.id workId, w.title, sw.position, le.status,
            (SELECT c.name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id
             WHERE wc.work_id = w.id ORDER BY wc.rowid LIMIT 1) author,
            (SELECT x.value FROM external_id x
             WHERE x.entity_type = 'work' AND x.entity_id = w.id AND x.provider = 'hardcover' ORDER BY x.id LIMIT 1) linkedBookId,
            (SELECT COALESCE(e.isbn_13, e.isbn_10) FROM edition e
             WHERE e.work_id = w.id AND COALESCE(e.isbn_13, e.isbn_10) IS NOT NULL ORDER BY e.id LIMIT 1) isbn
     FROM series_work sw
     JOIN work w ON w.id = sw.work_id
     LEFT JOIN library_entry le ON le.work_id = w.id
     WHERE sw.series_id = ?`,
  ).all(seriesId) as (Omit<LibraryWork, "isbnBookId"> & { isbn: string | null })[];
  const isbns = [...new Set(rows.map((r) => r.isbn).filter((i): i is string => !!i))];
  const books = isbns.length ? await source.booksByIsbn(isbns, { cacheOnly: opts.cacheOnly }) : new Map();
  const works: LibraryWork[] = rows.map(({ isbn, ...r }) => ({ ...r, isbnBookId: isbn ? books.get(isbn)?.bookId ?? null : null }));
  const f = getSeriesFollow(db, seriesId);
  const releases: ReleaseRef[] = f
    ? db.select({ id: release.id, matchKey: release.matchKey, state: release.state }).from(release)
      .where(eq(release.followId, f.id)).all()
    : [];
  return compareSeries(members, works, releases);
}
