import type { Db } from "../db/client.server";
import type { LibraryStatus } from "./import.server";
import { readDay } from "./read-date";

export type Neighbour = { workId: number; title: string; mediaType: string; position: number; status: LibraryStatus | null; readAt: string | null; current: boolean };
export type NeighbourList = { seriesId: number; name: string; rows: Neighbour[] };

const EACH_SIDE = 2;

/**
 * The library's books either side of this one, for each series where it is a numbered main book and not alone.
 * `readAt` is the latest dated read, as a year, month or day.
 */
export function seriesNeighbours(db: Db, workId: number): NeighbourList[] {
  const rows = db.$client.prepare(
    `SELECT s.id seriesId, s.name, w.id workId, w.title, w.media_type mediaType, sw.position, le.status,
       (SELECT MAX(ce.occurred_at) FROM consumption_event ce WHERE ce.work_id = w.id) readAt
     FROM series_work mine
     JOIN series s ON s.id = mine.series_id
     JOIN series_work sw ON sw.series_id = s.id AND sw.position IS NOT NULL AND COALESCE(sw.kind, 'main') = 'main'
     JOIN work w ON w.id = sw.work_id
     LEFT JOIN library_entry le ON le.work_id = w.id
     WHERE mine.work_id = ? AND mine.position IS NOT NULL AND COALESCE(mine.kind, 'main') = 'main'
     ORDER BY s.name COLLATE NOCASE, s.id, sw.position, w.id`,
  ).all(workId) as (Omit<Neighbour, "current"> & { seriesId: number; name: string })[];
  return [...new Set(rows.map((r) => r.seriesId))].flatMap((seriesId) => {
    const all = rows.filter((r) => r.seriesId === seriesId);
    if (all.length < 2) return [];
    const at = all.findIndex((r) => r.workId === workId);
    return [{
      seriesId, name: all[0].name,
      rows: all.slice(Math.max(0, at - EACH_SIDE), at + EACH_SIDE + 1).map(({ seriesId: _s, name: _n, ...r }) => ({ ...r, readAt: r.readAt && readDay(r.readAt), current: r.workId === workId })),
    }];
  });
}
