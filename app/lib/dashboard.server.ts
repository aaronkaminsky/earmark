import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { follow } from "../db/schema";
import { seriesProgress } from "./series.server";

export function nextUpWidget(db: Db, limit = 5) {
  const active = db.select().from(follow)
    .where(and(eq(follow.targetType, "series"), eq(follow.status, "active"))).all();
  const rows: { seriesId: number; seriesName: string; workId: number; title: string; sortKey: string }[] = [];
  for (const f of active) {
    const p = seriesProgress(db, f.targetId);
    if (!p.nextUnreadWorkId) continue;
    const next = p.works.find((w) => w.workId === p.nextUnreadWorkId)!;
    const last = p.works.find((w) => w.workId === p.lastReadWorkId);
    rows.push({
      seriesId: f.targetId, seriesName: p.seriesName, workId: next.workId, title: next.title,
      sortKey: last ? `${last.lastReadAt ?? ""}|${String(last.lastOrdinal ?? "").padStart(12, "0")}` : "",
    });
  }
  rows.sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : a.seriesName.localeCompare(b.seriesName)));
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
