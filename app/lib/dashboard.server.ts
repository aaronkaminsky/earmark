import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { follow } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import { coverSql, displayCover } from "./covers.server";
import type { LibraryStatus } from "./import.server";
import { loadComparison } from "./series-compare.server";
import { groupLabel, standingMember, standingRef, standingRows, standingStatus } from "./series-standing";
import type { SeriesKind } from "./series-kinds";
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
  /** The next work's cover; null for a book only Hardcover lists. */
  coverUrl: string | null;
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
  // sourceCover: the series source's cover, shown only for a next book with no library work.
  const rows: (Omit<NextUpRow, "coverUrl"> & { sortKey: string; sourceCover: string | null })[] = [];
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
        ...base, ...standingRef(pick.entry), kind: main ? "main" : "also",
        groupName: main ? null : groupLabel(pick.group),
        bookId: standingMember(pick.entry).bookId, status: standingStatus(pick.entry),
        read: pick.group.read, total: pick.group.total, sourceCover: standingMember(pick.entry).coverUrl,
      });
      continue;
    }
    const isMain = (w: { kind: SeriesKind | null }) => w.kind == null || w.kind === "main";
    const counts = (inGroup: (w: { kind: SeriesKind | null }) => boolean) => {
      const g = p.works.filter(inGroup);
      return { read: g.filter((w) => w.status != null && DONE.has(w.status)).length, total: g.length };
    };
    if (p.nextUnreadWorkId) {
      const next = p.works.find((w) => w.workId === p.nextUnreadWorkId)!;
      rows.push({
        ...base, workId: next.workId, title: next.title, kind: "main", groupName: null,
        bookId: null, status: next.status, ...counts(isMain), sourceCover: null,
      });
    } else if (p.alsoNext) {
      const { workId, kind } = p.alsoNext;
      const next = p.works.find((w) => w.workId === workId)!;
      rows.push({
        ...base, workId, title: next.title, kind: "also", groupName: groupLabel({ kind, name: null }),
        bookId: null, status: next.status, ...counts((w) => w.kind === kind), sourceCover: null,
      });
    }
  }
  const rank = (r: Omit<NextUpRow, "coverUrl">) => (r.kind === "main" ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b)
    || (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : a.seriesName.localeCompare(b.seriesName)));
  return rows.slice(0, limit).map(({ sortKey: _sk, sourceCover, ...r }) => ({
    ...r,
    coverUrl: r.workId == null ? sourceCover : displayCover(db, r.workId),
  }));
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
            ${coverSql("w")} coverUrl,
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

/** "changed" is a book whose changes predate the change log: only its entry timestamps say anything. */
export type ChangeKind = "added" | "status" | "rating" | "note" | "changed";

export type RecentRow = {
  workId: number; title: string; status: LibraryStatus; kind: ChangeKind;
  fromStatus: LibraryStatus | null; rating: number | null;
  /** UTC, "YYYY-MM-DD HH:MM:SS". */
  at: string;
};

/**
 * One row per book, its latest change, newest first. The latest change is the book's last
 * library_entry_change row (by id, so same-second changes keep their order); a book with none
 * falls back to its entry timestamps (see readingNow on their two formats).
 */
export function recentlyChanged(db: Db, limit = 8): RecentRow[] {
  return db.$client.prepare(
    `SELECT w.id workId, w.title, le.status,
            COALESCE(c.kind, CASE WHEN datetime(le.created_at) = datetime(le.updated_at) THEN 'added' ELSE 'changed' END) kind,
            c.from_status fromStatus, c.rating, COALESCE(c.at, datetime(le.updated_at)) at
     FROM library_entry le
     JOIN work w ON w.id = le.work_id
     LEFT JOIN library_entry_change c
       ON c.id = (SELECT MAX(id) FROM library_entry_change WHERE work_id = le.work_id)
     ORDER BY datetime(COALESCE(c.at, le.updated_at)) DESC, c.id IS NULL, c.id DESC, le.id DESC LIMIT ?`,
  ).all(limit) as RecentRow[];
}
