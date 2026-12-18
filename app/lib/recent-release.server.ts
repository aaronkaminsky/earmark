import type { Db } from "../db/client.server";
import { matchKey } from "./normalize";

const WINDOW_DAYS = 90;

/**
 * Want-to-read books that came out in the last 90 days, with the date that says so (YYYY-MM-DD, or YYYY), for Up next.
 * Dates come from an added release whose key matches the book, or from when the Unpublished check saw it come out.
 * A year alone counts as recent from January to March of that year. Unpublished books never count.
 */
export function recentReleases(db: Db, workIds: number[], now = new Date()): Map<number, string> {
  const out = new Map<number, string>();
  if (!workIds.length) return out;
  const today = now.toISOString().slice(0, 10);
  const floor = new Date(now.getTime() - WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const year = String(now.getUTCFullYear());
  const earlyInYear = now.getUTCMonth() <= 2;
  const recent = (d: string) => (d.length === 4 ? d === year && earlyInYear : d >= floor && d <= today);

  const rows = db.$client.prepare(
    `SELECT w.id id, w.title title, w.published_notice_at notice,
       (SELECT c.name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id WHERE wc.work_id = w.id ORDER BY c.id LIMIT 1) author
     FROM work w JOIN library_entry le ON le.work_id = w.id
     WHERE le.status = 'want_to_read' AND w.unpublished = 0 AND w.id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(workIds)) as { id: number; title: string; notice: string | null; author: string | null }[];
  const releaseDates = db.$client.prepare(
    "SELECT publication_date d FROM release WHERE state = 'added' AND match_key = ? AND publication_date IS NOT NULL",
  );
  for (const r of rows) {
    const dates = (releaseDates.all(matchKey(r.title, r.author ?? undefined)) as { d: string }[]).map((x) => x.d.slice(0, 10));
    if (r.notice) dates.push(r.notice.slice(0, 10));
    // The most specific date wins: a full date over a bare year.
    const best = dates.sort((a, b) => b.length - a.length || b.localeCompare(a))[0];
    if (best && recent(best)) out.set(r.id, best);
  }
  return out;
}
