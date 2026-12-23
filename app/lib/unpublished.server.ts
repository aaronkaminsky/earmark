import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { libraryEntry, work } from "../db/schema";
import type { BookRelease, SeriesSource } from "../providers/types";
import { providerReleaseDate } from "./release-date";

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
 * Marks a want-to-read book Unpublished with its release date, when a provider's date is still to come. Covers a book
 * due later this year, which its year alone would not flag. A book already out in an earlier year is left alone: a later
 * date there is a reissue or a mistake. True when it did.
 */
export function noteFutureRelease(db: Db, workId: number, raw: string | null | undefined, now = new Date()): boolean {
  const date = providerReleaseDate(raw);
  if (!date || date <= now.toISOString().slice(0, 10)) return false;
  const entry = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get();
  if (entry?.status !== "want_to_read") return false;
  const w = db.select().from(work).where(eq(work.id, workId)).get();
  if (!w || (!w.unpublished && w.firstPublicationYear != null && w.firstPublicationYear < thisYear(now))) return false;
  db.update(work).set({
    releaseDate: date, firstPublicationYear: Number(date.slice(0, 4)), unpublished: true, publishedNoticeAt: null, releaseAlertedAt: null,
  }).where(eq(work.id, workId)).run();
  return true;
}

/**
 * Notices Unpublished books that have come out. The date is Hardcover's, else the stored one (a January 1 from Hardcover
 * is only a year). A later year from Hardcover with no date means the book slipped, so the stored date goes, typed or
 * not: a missing date is better than a false "Out today". On or before today the date publishes the book; later, it fills
 * in the year and keeps the book Unpublished. Without a date, a book is published as due once its year is over.
 * Published here means: year set, flag cleared, and a notice for Tidy's "Newly published". Hardcover failing changes
 * nothing it would have answered; the due path still runs.
 */
export async function checkUnpublished(db: Db, source: SeriesSource | null, now = new Date()): Promise<{ published: number; dated: number }> {
  // Any writer (Add, import, a release) can store a future year without the flag; flag those first, so the rest of
  // this check, and the day their year arrives, sees them.
  db.$client.prepare("UPDATE work SET unpublished = 1, published_notice_at = NULL, release_alerted_at = NULL WHERE unpublished = 0 AND first_publication_year > ?").run(thisYear(now));
  const rows = db.$client.prepare(
    `SELECT w.id id, w.first_publication_year year, w.release_date releaseDate,
       (SELECT e.value FROM external_id e WHERE e.entity_type = 'work' AND e.entity_id = w.id AND e.provider = 'hardcover' LIMIT 1) hardcoverId
     FROM work w WHERE w.unpublished = 1`,
  ).all() as { id: number; year: number | null; releaseDate: string | null; hardcoverId: string | null }[];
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
    const hcYear = hc?.releaseYear ?? (hc?.releaseDate ? Number(hc.releaseDate.slice(0, 4)) : null);
    const slipped = hcYear != null && r.releaseDate != null && hcYear > Number(r.releaseDate.slice(0, 4));
    const date = providerReleaseDate(hc?.releaseDate) ?? (slipped ? null : r.releaseDate);
    const known = date ? Number(date.slice(0, 4)) : hcYear;
    const year = known ?? r.year;
    if (date ? date <= today : year != null && year < thisYear(now)) {
      db.update(work).set({ firstPublicationYear: year, releaseDate: date, unpublished: false, publishedNoticeAt: stamp }).where(eq(work.id, r.id)).run();
      published++;
    } else if (year !== r.year || date !== r.releaseDate) {
      db.update(work).set({ firstPublicationYear: year, releaseDate: date }).where(eq(work.id, r.id)).run();
      dated++;
    }
  }
  return { published, dated };
}
