import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { follow } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import { loadComparison } from "./series-compare.server";
import { groupLabel, standingRef, standingRows, standingStatus } from "./series-standing";
import { seriesProgress } from "./series.server";

export type NextUpRow = {
  seriesId: number; seriesName: string; title: string; workId: number | null;
  kind: "main" | "also"; groupName: string | null;
  /** The Hardcover book id of the next book; null when the row comes from library progress. */
  bookId: string | null;
  /** The next work's library status; null with no work or no entry. */
  status: string | null;
  /** Done (read, abandoned, excluded) and total books in the row's group, or the whole series. */
  read: number; total: number;
};

const DONE = new Set(["read", "abandoned", "excluded"]);

/**
 * Next up per active series follow. A series with a cached Hardcover comparison uses its standing
 * (the main series' next book, else an also-unread one); any other uses the library's own progress.
 * Main rows come first, then also rows, each most recently read first. Reads the cache only.
 */
export async function nextUpWidget(db: Db, source: SeriesSource | null, limit = 5): Promise<NextUpRow[]> {
  const active = db.select().from(follow)
    .where(and(eq(follow.targetType, "series"), eq(follow.status, "active"))).all();
  const rows: (NextUpRow & { sortKey: string })[] = [];
  for (const f of active) {
    const p = seriesProgress(db, f.targetId);
    const last = p.works.find((w) => w.workId === p.lastReadWorkId);
    const sortKey = last ? `${last.lastReadAt ?? ""}|${String(last.lastOrdinal ?? "").padStart(12, "0")}` : "";
    const base = { seriesId: f.targetId, seriesName: p.seriesName, sortKey };
    let gc: Awaited<ReturnType<typeof loadComparison>> = null;
    if (source) {
      try {
        gc = await loadComparison(db, source, f.targetId, { cacheOnly: true });
      } catch (err) {
        console.error(`next up: comparison failed for series ${f.targetId}, using library progress`, err);
      }
    }
    if (gc) {
      const { main, also } = standingRows(gc);
      const pick = main ?? also;
      if (!pick) continue;
      rows.push({
        ...base, ...standingRef(pick.row), kind: main ? "main" : "also",
        groupName: main ? null : groupLabel(pick.group),
        bookId: pick.row.member.externalId, status: standingStatus(pick.row),
        read: pick.group.read, total: pick.group.total,
      });
      continue;
    }
    if (!p.nextUnreadWorkId) continue;
    const next = p.works.find((w) => w.workId === p.nextUnreadWorkId)!;
    rows.push({
      ...base, workId: next.workId, title: next.title, kind: "main", groupName: null,
      bookId: null, status: next.status,
      read: p.works.filter((w) => w.status != null && DONE.has(w.status)).length, total: p.works.length,
    });
  }
  const rank = (r: NextUpRow) => (r.kind === "main" ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b)
    || (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : a.seriesName.localeCompare(b.seriesName)));
  return rows.slice(0, limit).map(({ sortKey: _sk, ...r }) => r);
}

export function recentWantToRead(db: Db, limit = 5) {
  return db.$client.prepare(
    `SELECT w.id workId, w.title, le.updated_at updatedAt
     FROM library_entry le JOIN work w ON w.id = le.work_id
     WHERE le.status = 'want_to_read'
     ORDER BY datetime(le.updated_at) DESC, le.id DESC LIMIT ?`,
  ).all(limit) as { workId: number; title: string; updatedAt: string }[];
}

export type ReadingRow = {
  workId: number; title: string; mediaType: string; coverUrl: string | null;
  seriesId: number | null; seriesName: string | null; position: number | null; notes: string | null;
};

/**
 * Every in-progress book, most recently changed first. updated_at holds two formats (inserts use
 * SQLite's "YYYY-MM-DD HH:MM:SS", updates ISO), so order by datetime(), not the text.
 */
export function readingNow(db: Db): ReadingRow[] {
  return db.$client.prepare(
    `SELECT w.id workId, w.title, w.media_type mediaType,
            (SELECT MIN(e.cover_url) FROM edition e WHERE e.work_id = w.id) coverUrl,
            sw.series_id seriesId, s.name seriesName, sw.position, le.notes
     FROM library_entry le
     JOIN work w ON w.id = le.work_id
     LEFT JOIN series_work sw ON sw.work_id = w.id
       AND sw.series_id = (SELECT MIN(series_id) FROM series_work WHERE work_id = w.id)
     LEFT JOIN series s ON s.id = sw.series_id
     WHERE le.status = 'in_progress'
     ORDER BY datetime(le.updated_at) DESC, le.id DESC`,
  ).all() as ReadingRow[];
}

export type RecentRow = { workId: number; title: string; status: string; change: "added" | "updated"; at: string };

/** The latest library entry changes, newest first by real time (see readingNow on the two formats). */
export function recentlyChanged(db: Db, limit = 8): RecentRow[] {
  return db.$client.prepare(
    `SELECT w.id workId, w.title, le.status,
            CASE WHEN datetime(le.created_at) = datetime(le.updated_at) THEN 'added' ELSE 'updated' END change,
            le.updated_at at
     FROM library_entry le JOIN work w ON w.id = le.work_id
     ORDER BY datetime(le.updated_at) DESC, le.id DESC LIMIT ?`,
  ).all(limit) as RecentRow[];
}
