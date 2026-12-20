import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { gapIgnore, work } from "../db/schema";
import { CREATOR_MEDIA_TYPES } from "./media";
import { findDuplicateWorkGroups } from "./catalog.server";
import { suggestedFollows } from "./follows.server";
import { newReleaseCount } from "./releases.server";
import { thisYear } from "./unpublished.server";

export const GAP_KINDS = ["series_position", "no_creators", "no_year"] as const;
export type GapKind = (typeof GAP_KINDS)[number];

export type DataGaps = {
  seriesPosition: { seriesId: number; seriesName: string; workId: number; title: string }[];
  noCreators: { workId: number; title: string }[];
  noYear: { workId: number; title: string; mediaType: string }[];
  /** Unpublished books the app has since seen come out, until the user marks them seen. */
  newlyPublished: { workId: number; title: string; year: number | null }[];
  /** Every Unpublished book: where an undated one stays findable. Not a gap, so it never counts toward the badge. */
  waiting: { workId: number; title: string; year: number | null }[];
  /** Two or more books at one number in a series, in the same kind group (no kind counts as main). */
  sameNumber: { seriesId: number; seriesName: string; position: number; books: { workId: number; title: string }[] }[];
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
     WHERE w.first_publication_year IS NULL AND w.unpublished = 0
       AND NOT EXISTS (SELECT 1 FROM gap_ignore gi
                       WHERE gi.kind = ? AND gi.work_id = w.id AND gi.series_id = 0)
     ORDER BY w.title COLLATE NOCASE`,
  ).all("no_year") as DataGaps["noYear"];
  const newlyPublished = db.$client.prepare(
    `SELECT w.id workId, w.title title, w.first_publication_year year FROM work w
     WHERE w.published_notice_at IS NOT NULL
     ORDER BY w.published_notice_at DESC, w.title COLLATE NOCASE`,
  ).all() as DataGaps["newlyPublished"];
  const waiting = db.$client.prepare(
    `SELECT w.id workId, w.title title, w.first_publication_year year FROM work w
     WHERE w.unpublished = 1 OR w.first_publication_year > ?
     ORDER BY w.title COLLATE NOCASE`,
  ).all(thisYear()) as DataGaps["waiting"];
  return { seriesPosition, noCreators, noYear, newlyPublished, waiting, sameNumber: sameNumberClashes(db) };
}

type ClashRow = { seriesId: number; seriesName: string; position: number; grp: string; workId: number; title: string; ignored: number };

function clashRows(db: Db, seriesId?: number, position?: number): ClashRow[] {
  return db.$client.prepare(
    `SELECT s.id seriesId, s.name seriesName, sw.position position, COALESCE(sw.kind, 'main') grp, w.id workId, w.title title,
            EXISTS (SELECT 1 FROM gap_ignore gi WHERE gi.kind = 'same_number' AND gi.work_id = w.id AND gi.series_id = s.id) ignored
     FROM series_work sw
     JOIN series s ON s.id = sw.series_id
     JOIN work w ON w.id = sw.work_id
     WHERE sw.position IS NOT NULL AND (? IS NULL OR s.id = ?) AND (? IS NULL OR sw.position = ?)
       AND (SELECT count(*) FROM series_work o
            WHERE o.series_id = sw.series_id AND o.position = sw.position AND COALESCE(o.kind, 'main') = COALESCE(sw.kind, 'main')) > 1
     ORDER BY s.name COLLATE NOCASE, sw.position, w.title COLLATE NOCASE`,
  ).all(seriesId ?? null, seriesId ?? null, position ?? null, position ?? null) as ClashRow[];
}

/** Same-number clashes; one the user ignored stays hidden until a book it didn't cover joins it. */
function sameNumberClashes(db: Db): DataGaps["sameNumber"] {
  const groups = new Map<string, { rows: ClashRow[] }>();
  for (const r of clashRows(db)) {
    const key = `${r.seriesId}|${r.position}|${r.grp}`;
    const g = groups.get(key) ?? { rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.rows.some((r) => !r.ignored)).map(({ rows: [first, ...rest] }) => ({
    seriesId: first.seriesId, seriesName: first.seriesName, position: first.position,
    books: [first, ...rest].map((r) => ({ workId: r.workId, title: r.title })),
  }));
}

/** Ignores every clash at this number in this series, as it stands now. */
export function ignoreSameNumber(db: Db, seriesId: number, position: number): void {
  for (const r of clashRows(db, seriesId, position)) {
    db.insert(gapIgnore).values({ kind: "same_number", workId: r.workId, seriesId }).onConflictDoNothing().run();
  }
}

/** The user has seen that this book came out. */
export function markPublishedSeen(db: Db, workId: number): void {
  db.update(work).set({ publishedNoticeAt: null }).where(eq(work.id, workId)).run();
}

export function ignoreGap(db: Db, kind: GapKind, workId: number, seriesId?: number): void {
  db.insert(gapIgnore).values({ kind, workId, seriesId: seriesId ?? 0 }).onConflictDoNothing().run();
}

export function tidyCount(db: Db): number {
  const gaps = listDataGaps(db);
  return findDuplicateWorkGroups(db).length
    + newReleaseCount(db)
    + suggestedFollows(db, -1).length
    + gaps.seriesPosition.length + gaps.noCreators.length + gaps.noYear.length + gaps.newlyPublished.length
    + gaps.sameNumber.length;
}
