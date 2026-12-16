import type { Db } from "../db/client.server";
import { gapIgnore } from "../db/schema";
import { CREATOR_MEDIA_TYPES } from "./media";
import { findDuplicateWorkGroups } from "./catalog.server";
import { suggestedFollows } from "./follows.server";
import { newReleaseCount } from "./releases.server";

export const GAP_KINDS = ["series_position", "no_creators", "no_year"] as const;
export type GapKind = (typeof GAP_KINDS)[number];

export type DataGaps = {
  seriesPosition: { seriesId: number; seriesName: string; workId: number; title: string }[];
  noCreators: { workId: number; title: string }[];
  noYear: { workId: number; title: string; mediaType: string }[];
};

export function listDataGaps(db: Db): DataGaps {
  const seriesPosition = db.$client.prepare(
    `SELECT s.id seriesId, s.name seriesName, w.id workId, w.title title
     FROM series_work sw
     JOIN series s ON s.id = sw.series_id
     JOIN work w ON w.id = sw.work_id
     WHERE sw.position IS NULL AND (sw.kind IS NULL OR sw.kind = 'main')
       AND NOT EXISTS (SELECT 1 FROM gap_ignore gi
                       WHERE gi.kind = ? AND gi.work_id = w.id AND gi.series_id = s.id)
     ORDER BY s.name COLLATE NOCASE, w.title COLLATE NOCASE`,
  ).all("series_position") as DataGaps["seriesPosition"];
  const noCreators = db.$client.prepare(
    `SELECT w.id workId, w.title title FROM work w
     WHERE NOT EXISTS (SELECT 1 FROM work_creator wc WHERE wc.work_id = w.id)
       AND w.media_type IN (SELECT value FROM json_each(?))
       AND NOT EXISTS (SELECT 1 FROM gap_ignore gi
                       WHERE gi.kind = ? AND gi.work_id = w.id AND gi.series_id = 0)
     ORDER BY w.title COLLATE NOCASE`,
  ).all(JSON.stringify(CREATOR_MEDIA_TYPES), "no_creators") as DataGaps["noCreators"];
  const noYear = db.$client.prepare(
    `SELECT w.id workId, w.title title, w.media_type mediaType FROM work w
     WHERE w.first_publication_year IS NULL
       AND NOT EXISTS (SELECT 1 FROM gap_ignore gi
                       WHERE gi.kind = ? AND gi.work_id = w.id AND gi.series_id = 0)
     ORDER BY w.title COLLATE NOCASE`,
  ).all("no_year") as DataGaps["noYear"];
  return { seriesPosition, noCreators, noYear };
}

export function ignoreGap(db: Db, kind: GapKind, workId: number, seriesId?: number): void {
  db.insert(gapIgnore).values({ kind, workId, seriesId: seriesId ?? 0 }).onConflictDoNothing().run();
}

export function tidyCount(db: Db): number {
  const gaps = listDataGaps(db);
  return findDuplicateWorkGroups(db).length
    + newReleaseCount(db)
    + suggestedFollows(db, -1).length
    + gaps.seriesPosition.length + gaps.noCreators.length + gaps.noYear.length;
}
