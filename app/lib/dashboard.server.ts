import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { follow, work } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import { coverSql, displayCover } from "./covers.server";
import type { LibraryStatus } from "./import.server";
import { loadComparison } from "./series-compare.server";
import { groupLabel, standingMember, standingRef, standingRows, standingStatus } from "./series-standing";
import type { SeriesKind } from "./series-kinds";
import type { Priority } from "./priority";
import type { MediaType } from "./media";
import { recentReleases } from "./recent-release.server";
import { seriesProgress } from "./series.server";

export type NextUpRow = {
  /** Null for a book shown on its own: no series, or one you don't follow. */
  seriesId: number | null; seriesName: string | null; title: string; workId: number | null;
  kind: "main" | "also"; groupName: string | null;
  /** The Hardcover book id of the next book; null when the row comes from library progress. */
  bookId: string | null;
  /** The next work's library status; null with no work or no entry. */
  status: string | null;
  /** Done (read, abandoned, excluded) and total books in the row's group, or the whole series. */
  read: number; total: number;
  /** The next work's cover; null for a book only Hardcover lists. */
  coverUrl: string | null;
  mediaType?: MediaType;
  /** Why it sits where it does: the user's High, just released, the default order, or the user's Low. */
  band: Band;
  priority: Priority | null;
};

type Band = "high" | "new" | "default" | "low";
const BAND_ORDER: Record<Band, number> = { high: 0, new: 1, default: 2, low: 3 };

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
  const rows: (Omit<NextUpRow, "coverUrl" | "mediaType" | "band" | "priority"> & { sortKey: string; sourceCover: string | null })[] = [];
  for (const f of active) {
    const p = seriesProgress(db, f.targetId);
    // A season underway is on Now already, and is what comes next until it is finished.
    if (p.works.some((w) => w.mediaType === "tv" && w.status === "in_progress")) continue;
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
  return prioritize(db, rows, active.map((f) => f.targetId)).slice(0, limit).map(({ sortKey: _sk, sourceCover, ...r }) => ({
    ...r,
    coverUrl: r.workId == null ? sourceCover : displayCover(db, r.workId),
    mediaType: (r.workId == null ? null : db.select({ t: work.mediaType }).from(work).where(eq(work.id, r.workId)).get()?.t) ?? "book",
  }));
}

type BuiltRow = Omit<NextUpRow, "coverUrl" | "mediaType" | "band" | "priority"> & { sortKey: string; sourceCover: string | null };

/**
 * Reshapes the followed-series rows by reading priority: High books first (added even when they aren't a series' next
 * book), then just-released ones, then the default order, then Low. Snoozed books and their series' rows are dropped.
 */
function prioritize(db: Db, built: BuiltRow[], followedSeries: number[]): (BuiltRow & { band: Band; priority: Priority | null })[] {
  const entries = new Map((db.$client.prepare(
    "SELECT work_id workId, priority, status, priority_set_at prioritySetAt FROM library_entry",
  ).all() as { workId: number; priority: Priority | null; status: string; prioritySetAt: string | null }[]).map((e) => [e.workId, e]));
  const priorityOf = (workId: number | null) => (workId == null ? null : entries.get(workId)?.priority ?? null);
  const rows = built.filter((r) => priorityOf(r.workId) !== "snoozed");
  const present = new Set(rows.map((r) => r.workId).filter((x): x is number => x != null));
  const followed = new Set(followedSeries);

  const extra = (workId: number, title: string): BuiltRow => {
    const sid = (db.$client.prepare("SELECT series_id s FROM series_work WHERE work_id = ? ORDER BY series_id").all(workId) as { s: number }[])
      .map((x) => x.s).find((s) => followed.has(s)) ?? null;
    const p = sid == null ? null : seriesProgress(db, sid);
    const main = p?.works.filter((w) => w.kind == null || w.kind === "main") ?? [];
    return {
      seriesId: sid, seriesName: p?.seriesName ?? null, title, workId, kind: "main", groupName: null, bookId: null,
      status: entries.get(workId)?.status ?? null, read: main.filter((w) => w.status != null && DONE.has(w.status)).length,
      total: main.length, sortKey: "", sourceCover: null,
    };
  };
  const titled = (ids: number[]) => (ids.length ? db.$client.prepare(
    "SELECT id, title FROM work WHERE id IN (SELECT value FROM json_each(?))",
  ).all(JSON.stringify(ids)) as { id: number; title: string }[] : []);

  const high = [...entries.values()].filter((e) => e.priority === "high" && !DONE.has(e.status) && !present.has(e.workId));
  for (const w of titled(high.map((e) => e.workId))) { rows.push(extra(w.id, w.title)); present.add(w.id); }

  const standalone = (db.$client.prepare(
    `SELECT le.work_id id FROM library_entry le
     WHERE le.status = 'want_to_read' AND NOT EXISTS (SELECT 1 FROM series_work sw WHERE sw.work_id = le.work_id)`,
  ).all() as { id: number }[]).map((r) => r.id);
  const recent = recentReleases(db, [...present, ...standalone]);
  for (const w of titled(standalone.filter((id) => recent.has(id) && !present.has(id) && priorityOf(id) !== "snoozed"))) {
    rows.push(extra(w.id, w.title)); present.add(w.id);
  }

  const bandOf = (r: BuiltRow): Band => {
    const p = priorityOf(r.workId);
    if (p === "high") return "high";
    if (p === "low") return "low";
    return r.workId != null && recent.has(r.workId) ? "new" : "default";
  };
  const rank = (r: BuiltRow) => (r.kind === "main" ? 0 : 1);
  const byDefault = (a: BuiltRow, b: BuiltRow) => rank(a) - rank(b)
    || (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : (a.seriesName ?? a.title).localeCompare(b.seriesName ?? b.title));
  const within = (band: Band, a: BuiltRow, b: BuiltRow) => {
    if (band === "high") return (entries.get(b.workId!)?.prioritySetAt ?? "").localeCompare(entries.get(a.workId!)?.prioritySetAt ?? "");
    if (band === "new") return recent.get(b.workId!)!.localeCompare(recent.get(a.workId!)!);
    return byDefault(a, b);
  };
  return rows
    .map((r) => ({ ...r, band: bandOf(r), priority: priorityOf(r.workId) }))
    .sort((a, b) => BAND_ORDER[a.band] - BAND_ORDER[b.band] || within(a.band, a, b));
}

export type ReadingRow = {
  workId: number; title: string; mediaType: string; coverUrl: string | null;
  seriesId: number | null; seriesName: string | null; position: number | null; notes: string | null;
  /** A season's bookmark, and how many episodes it has. */
  lastEpisode?: number | null; episodeCount?: number | null;
};

/**
 * Every in-progress book, most recently changed first. updated_at holds two formats (inserts use
 * SQLite's "YYYY-MM-DD HH:MM:SS", updates ISO), so order by datetime(), not the text.
 */
export function readingNow(db: Db): ReadingRow[] {
  return db.$client.prepare(
    `SELECT w.id workId, w.title, w.media_type mediaType,
            ${coverSql("w")} coverUrl,
            sw.series_id seriesId, s.name seriesName, sw.position, le.notes,
            le.last_episode lastEpisode, w.episode_count episodeCount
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
  workId: number; title: string; mediaType?: string; status: LibraryStatus; kind: ChangeKind;
  fromStatus: LibraryStatus | null; rating: number | null;
  /** UTC, "YYYY-MM-DD HH:MM:SS". */
  at: string;
};

/**
 * One row per book, its latest change, newest first. The latest change is the book's last
 * library_entry_change row (by id, so same-second changes keep their order); a book with none
 * falls back to its entry timestamps (see readingNow on their two formats).
 */
export const RECENT_LIMIT = 8;

export function recentlyChanged(db: Db, limit = RECENT_LIMIT): RecentRow[] {
  return db.$client.prepare(
    `SELECT w.id workId, w.title, w.media_type mediaType, le.status,
            COALESCE(c.kind, CASE WHEN datetime(le.created_at) = datetime(le.updated_at) THEN 'added' ELSE 'changed' END) kind,
            c.from_status fromStatus, c.rating, COALESCE(c.at, datetime(le.updated_at)) at
     FROM library_entry le
     JOIN work w ON w.id = le.work_id
     LEFT JOIN library_entry_change c
       ON c.id = (SELECT MAX(id) FROM library_entry_change WHERE work_id = le.work_id)
     ORDER BY datetime(COALESCE(c.at, le.updated_at)) DESC, c.id IS NULL, c.id DESC, le.id DESC LIMIT ?`,
  ).all(limit) as RecentRow[];
}
