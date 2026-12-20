import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { work } from "../db/schema";
import type { BookRelease, SeriesSource } from "../providers/types";

/** "This year" in UTC, like recency.ts, so the boundary never depends on the host's timezone. */
export function thisYear(now = new Date()): number {
  return now.getUTCFullYear();
}

/** Unpublished: flagged, or dated later than this year. */
export function isUnpublished(w: { unpublished: boolean; firstPublicationYear: number | null }, now = new Date()): boolean {
  return w.unpublished || (w.firstPublicationYear != null && w.firstPublicationYear > thisYear(now));
}

/** The flag to store when the user saves Details: their checkbox, or a future year. */
export function unpublishedOnSave(checked: boolean, year: number | null, now = new Date()): boolean {
  return checked || (year != null && year > thisYear(now));
}

/**
 * Notices Unpublished books that have come out. A Hardcover date on or before today publishes the book; a later date
 * fills in its year and keeps it Unpublished. Without a date, a book is published as due once its year is over.
 * Published here means: year set, flag cleared, and a notice for Tidy's "Newly published". Hardcover failing changes
 * nothing it would have answered; the due path still runs.
 */
export async function checkUnpublished(db: Db, source: SeriesSource | null, now = new Date()): Promise<{ published: number; dated: number }> {
  // Any writer (Add, import, a release) can store a future year without the flag; flag those first, so the rest of
  // this check, and the day their year arrives, sees them.
  db.$client.prepare("UPDATE work SET unpublished = 1, published_notice_at = NULL WHERE unpublished = 0 AND first_publication_year > ?").run(thisYear(now));
  const rows = db.$client.prepare(
    `SELECT w.id id, w.first_publication_year year,
       (SELECT e.value FROM external_id e WHERE e.entity_type = 'work' AND e.entity_id = w.id AND e.provider = 'hardcover' LIMIT 1) hardcoverId
     FROM work w WHERE w.unpublished = 1`,
  ).all() as { id: number; year: number | null; hardcoverId: string | null }[];
  let dates = new Map<string, BookRelease>();
  const ids = rows.map((r) => r.hardcoverId).filter((x): x is string => x != null);
  if (ids.length && source?.booksById) {
    try { dates = await source.booksById(ids); } catch { /* fail soft: nothing is known this run */ }
  }
  const today = now.toISOString().slice(0, 10);
  const stamp = now.toISOString();
  let published = 0;
  let dated = 0;
  for (const r of rows) {
    const hc = r.hardcoverId ? dates.get(r.hardcoverId) : undefined;
    const date = hc?.releaseDate ?? null;
    const known = date ? Number(date.slice(0, 4)) : hc?.releaseYear ?? null;
    const year = known ?? r.year;
    if (date && date <= today) {
      db.update(work).set({ firstPublicationYear: year, unpublished: false, publishedNoticeAt: stamp }).where(eq(work.id, r.id)).run();
      published++;
    } else if (!date && year != null && year < thisYear(now)) {
      db.update(work).set({ firstPublicationYear: year, unpublished: false, publishedNoticeAt: stamp }).where(eq(work.id, r.id)).run();
      published++;
    } else if (known != null && known !== r.year) {
      db.update(work).set({ firstPublicationYear: known }).where(eq(work.id, r.id)).run();
      dated++;
    }
  }
  return { published, dated };
}
