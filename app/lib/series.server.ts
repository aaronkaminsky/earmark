import type { Db } from "../db/client.server";

export function seriesProgress(db: Db, seriesId: number) {
  const [meta] = db.$client.prepare("SELECT name FROM series WHERE id=?").all(seriesId) as { name: string }[];
  const works = db.$client.prepare(
    `SELECT w.id workId, w.title, sw.position, le.status, le.updated_at lastRead
     FROM series_work sw
     JOIN work w ON w.id = sw.work_id
     LEFT JOIN library_entry le ON le.work_id = w.id
     WHERE sw.series_id = ?
     ORDER BY sw.position IS NULL, sw.position, w.title COLLATE NOCASE`,
  ).all(seriesId) as { workId: number; title: string; position: number | null; status: string | null; lastRead: string | null }[];

  let lastReadWorkId: number | null = null;
  for (const w of works) if (w.status === "read") lastReadWorkId = w.workId;

  let nextUnreadWorkId: number | null = null;
  const lastIdx = works.findIndex((w) => w.workId === lastReadWorkId);
  for (let i = lastIdx + 1; i < works.length; i++) {
    const w = works[i];
    if (!w.status || w.status === "want_to_read") { nextUnreadWorkId = w.workId; break; }
  }

  return { seriesName: meta?.name ?? "(unknown)", works, lastReadWorkId, nextUnreadWorkId };
}
