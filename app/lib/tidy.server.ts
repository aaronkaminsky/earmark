import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { gapIgnore, work } from "../db/schema";
import { READING_SQL } from "./media";
import { findDuplicateWorkGroups } from "./catalog.server";
import { suggestedFollows } from "./follows.server";
import { graphicNovelQuestions } from "./graphic-novels.server";
import { newReleaseCount } from "./releases.server";
import { sideView, type SideView } from "./side.server";
import { waitingScans } from "./scan.server";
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
  waiting: { workId: number; title: string; year: number | null; releaseDate: string | null }[];
  /** Two or more books at one number in a series, in the same kind group (no kind counts as main). */
  sameNumber: { seriesId: number; seriesName: string; position: number; books: { workId: number; title: string }[] }[];
  /** Followed series with a whole number missing from 1 up to its highest whole main number; all of them, ascending. */
  missingNumber: { seriesId: number; seriesName: string; numbers: number[] }[];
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
       AND w.media_type IN ${READING_SQL}
       AND NOT EXISTS (SELECT 1 FROM gap_ignore gi
                       WHERE gi.kind = ? AND gi.work_id = w.id AND gi.series_id = 0)
     ORDER BY w.title COLLATE NOCASE`,
  ).all("no_creators") as DataGaps["noCreators"];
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
    `SELECT w.id workId, w.title title, w.first_publication_year year, w.release_date releaseDate FROM work w
     WHERE w.unpublished = 1 OR w.first_publication_year > ?
     ORDER BY w.title COLLATE NOCASE`,
  ).all(thisYear()) as DataGaps["waiting"];
  return { seriesPosition, noCreators, noYear, newlyPublished, waiting, sameNumber: sameNumberClashes(db),
    missingNumber: missingNumberRows(db) };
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

type MissingRow = { seriesId: number; seriesName: string; numbers: number[] };

/** Whole numbers missing from every actively followed series' main group, ignored or not. */
function missingNumbersNow(db: Db, seriesId?: number): MissingRow[] {
  const rows = db.$client.prepare(
    `SELECT s.id seriesId, s.name seriesName, sw.position position
     FROM series_work sw
     JOIN series s ON s.id = sw.series_id
     WHERE sw.position IS NOT NULL AND (sw.kind IS NULL OR sw.kind = 'main')
       AND (? IS NULL OR s.id = ?)
       AND EXISTS (SELECT 1 FROM follow f WHERE f.target_type = 'series' AND f.target_id = s.id AND f.status = 'active')
     ORDER BY s.name COLLATE NOCASE, s.id`,
  ).all(seriesId ?? null, seriesId ?? null) as { seriesId: number; seriesName: string; position: number }[];
  const bySeries = new Map<number, { name: string; positions: number[] }>();
  for (const r of rows) {
    const g = bySeries.get(r.seriesId) ?? { name: r.seriesName, positions: [] };
    g.positions.push(r.position);
    bySeries.set(r.seriesId, g);
  }
  const out: MissingRow[] = [];
  for (const [id, { name, positions }] of bySeries) {
    const held = new Set(positions.filter(Number.isInteger));
    const top = Math.max(0, ...held);
    const numbers: number[] = [];
    for (let n = 1; n <= top; n++) if (!held.has(n)) numbers.push(n);
    if (numbers.length > 0) out.push({ seriesId: id, seriesName: name, numbers });
  }
  return out;
}

/** Series with missing numbers; one the user ignored stays hidden until a number it didn't cover goes missing. */
function missingNumberRows(db: Db): DataGaps["missingNumber"] {
  const ignored = db.$client.prepare(`SELECT series_id seriesId, work_id n FROM gap_ignore WHERE kind = 'missing_number'`)
    .all() as { seriesId: number; n: number }[];
  const ignoredKeys = new Set(ignored.map((r) => `${r.seriesId}|${r.n}`));
  return missingNumbersNow(db).filter((r) => r.numbers.some((n) => !ignoredKeys.has(`${r.seriesId}|${n}`)));
}

/** Ignores every number missing in this series now. */
export function ignoreMissingNumbers(db: Db, seriesId: number): void {
  for (const r of missingNumbersNow(db, seriesId)) {
    for (const n of r.numbers) {
      db.insert(gapIgnore).values({ kind: "missing_number", workId: n, seriesId }).onConflictDoNothing().run();
    }
  }
}

/** The user has seen that this book came out. */
export function markPublishedSeen(db: Db, workId: number): void {
  db.update(work).set({ publishedNoticeAt: null }).where(eq(work.id, workId)).run();
}

export function ignoreGap(db: Db, kind: GapKind, workId: number, seriesId?: number): void {
  db.insert(gapIgnore).values({ kind, workId, seriesId: seriesId ?? 0 }).onConflictDoNothing().run();
}

/** Everything on Tidy up but the releases, for the side being shown. Scans and graphic novels are books only. */
export function tidyLists(db: Db, view: SideView) {
  const { side, has } = view;
  const all = listDataGaps(db);
  const onWork = <T extends { workId: number }>(rows: T[]) => rows.filter((r) => has("work", r.workId));
  const gaps: DataGaps = {
    seriesPosition: onWork(all.seriesPosition), noCreators: onWork(all.noCreators), noYear: onWork(all.noYear),
    newlyPublished: onWork(all.newlyPublished), waiting: onWork(all.waiting),
    sameNumber: all.sameNumber.filter((g) => g.books.some((b) => has("work", b.workId))),
    missingNumber: all.missingNumber.filter((g) => has("series", g.seriesId)),
  };
  return {
    duplicates: findDuplicateWorkGroups(db).filter((g) => g.works.some((w) => has("work", w.id))),
    suggestions: suggestedFollows(db, -1).filter((s) => has("series", s.seriesId)),
    gaps,
    waiting: side === "screen" ? [] : waitingScans(db),
    comics: side === "screen" ? [] : graphicNovelQuestions(db),
  };
}

export function tidyCount(db: Db, view: SideView = sideView(db, "both")): number {
  const { duplicates, suggestions, gaps, waiting, comics } = tidyLists(db, view);
  return duplicates.length + suggestions.length + waiting.length + comics.length
    + newReleaseCount(db, view.side === "both" ? undefined : view.has)
    + gaps.seriesPosition.length + gaps.noCreators.length + gaps.noYear.length + gaps.newlyPublished.length
    + gaps.sameNumber.length + gaps.missingNumber.length;
}
