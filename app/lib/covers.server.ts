import type { Db } from "../db/client.server";

/**
 * The cover a work shows, as a SQL expression over the `work` row aliased `w`: the user's own
 * cover (upload or link) first, then the first found edition cover, then a Hardcover cover.
 * Automatic sources never beat a user cover; Hardcover never beats an edition cover.
 */
export function coverSql(w: string): string {
  return `CASE WHEN ${w}.cover_source IN ('upload','link') THEN ${w}.cover_url
    ELSE COALESCE((SELECT e.cover_url FROM edition e WHERE e.work_id = ${w}.id AND e.cover_url IS NOT NULL
                   ORDER BY e.id LIMIT 1), ${w}.cover_url) END`;
}

export function displayCover(db: Db, workId: number): string | null {
  const row = db.$client.prepare(`SELECT ${coverSql("w")} cover FROM work w WHERE w.id = ?`).get(workId) as
    { cover: string | null } | undefined;
  return row?.cover ?? null;
}
