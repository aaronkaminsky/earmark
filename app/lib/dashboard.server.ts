import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { follow } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import { loadComparison } from "./series-compare.server";
import { seriesStanding } from "./series-standing";
import { seriesProgress } from "./series.server";

export type NextUpRow = {
  seriesId: number; seriesName: string; title: string; workId: number | null;
  kind: "main" | "also"; groupName: string | null;
};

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
      const standing = seriesStanding(gc);
      if (standing.main) rows.push({ ...base, ...standing.main, kind: "main", groupName: null });
      else if (standing.also) rows.push({ ...base, ...standing.also, kind: "also" });
      continue;
    }
    if (!p.nextUnreadWorkId) continue;
    const next = p.works.find((w) => w.workId === p.nextUnreadWorkId)!;
    rows.push({ ...base, workId: next.workId, title: next.title, kind: "main", groupName: null });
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
     ORDER BY le.updated_at DESC, le.id DESC LIMIT ?`,
  ).all(limit) as { workId: number; title: string; updatedAt: string }[];
}
