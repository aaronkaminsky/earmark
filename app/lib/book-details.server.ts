import { and, eq, ne, isNull, or } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { pairingRejection, work } from "../db/schema";
import type { MetadataProvider, SeriesSource, SourceDetails } from "../providers/types";
import { cleanPlot, cleanTags } from "./book-text";

const RETRY_MS = 30 * 24 * 60 * 60 * 1000;
const SAVE_EVERY = 50;

export type DetailSources = { providers: MetadataProvider[]; seriesSource: SeriesSource | null };
export type DueBook = { id: number; title: string; isbn: string | null; hardcoverId: string | null; openLibraryId: string | null };
export type FillResult = {
  /** Books every source answered for. */
  looked: number;
  plots: { hardcover: number; openlibrary: number };
  tags: number; pages: number; ratings: number;
  failed: string[];
  samples: { title: string; plot: string; source: "hardcover" | "openlibrary" }[];
};

/**
 * Books to look up: those never looked up, then those still without a plot 30 days after the last look (`retryAll`
 * ignores the wait). A book with no ISBN and no id at a source can't be looked up and is never due.
 */
export function dueForDetails(db: Db, o: { now: Date; retryAll?: boolean; limit?: number }): DueBook[] {
  const linked = (provider: string) =>
    `(SELECT x.value FROM external_id x WHERE x.entity_type = 'work' AND x.entity_id = w.id AND x.provider = '${provider}' ORDER BY x.id LIMIT 1)`;
  return db.$client.prepare(
    `SELECT * FROM (
       SELECT w.id, w.title, w.details_checked_at checkedAt,
         (SELECT COALESCE(e.isbn_13, e.isbn_10) FROM edition e
          WHERE e.work_id = w.id AND COALESCE(e.isbn_13, e.isbn_10) IS NOT NULL ORDER BY e.id LIMIT 1) isbn,
         ${linked("hardcover")} hardcoverId, ${linked("openlibrary")} openLibraryId
       FROM work w
       WHERE w.media_type = 'book'
         AND (w.details_checked_at IS NULL OR (w.description IS NULL AND w.details_checked_at < ?)))
     WHERE isbn IS NOT NULL OR hardcoverId IS NOT NULL OR openLibraryId IS NOT NULL
     ORDER BY checkedAt IS NOT NULL, checkedAt, id LIMIT ?`,
  ).all(o.retryAll ? "9999" : new Date(o.now.getTime() - RETRY_MS).toISOString(), o.limit ?? -1)
    .map((r) => {
      const { id, title, isbn, hardcoverId, openLibraryId } = r as DueBook;
      return { id, title, isbn, hardcoverId, openLibraryId };
    });
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function askHardcover(db: Db, source: SeriesSource | null, books: DueBook[]): Promise<Map<number, SourceDetails>> {
  const out = new Map<number, SourceDetails>();
  if (!source?.detailsById || !source.detailsByIsbn) return out;
  const byId = await source.detailsById(books.flatMap((b) => b.hardcoverId ?? []));
  const unlinked = books.filter((b) => !b.hardcoverId && b.isbn);
  const byIsbn = await source.detailsByIsbn(unlinked.map((b) => b.isbn!));
  for (const b of books) {
    const hit = b.hardcoverId ? byId.get(b.hardcoverId) : b.isbn ? byIsbn.get(b.isbn) : undefined;
    if (!hit) continue;
    const rejected = db.select().from(pairingRejection)
      .where(and(eq(pairingRejection.workId, b.id), eq(pairingRejection.hardcoverBookId, hit.bookId))).get();
    if (!rejected) out.set(b.id, hit);
  }
  return out;
}

/**
 * Looks the books up, Hardcover first and Open Library for a plot or tags it lacks, and saves what they give. Only
 * finds are written, so an empty answer never clears a field. A book counts as looked up once every source it needed
 * has answered; when one is down, the rest of the run stops and those books stay due.
 */
export async function fillDetails(
  db: Db, sources: DetailSources, books: DueBook[], o: { now: Date; dryRun?: boolean },
): Promise<FillResult> {
  const result: FillResult = { looked: 0, plots: { hardcover: 0, openlibrary: 0 }, tags: 0, pages: 0, ratings: 0, failed: [], samples: [] };
  const openLibrary = sources.providers.find((p) => p.name === "openlibrary" || p.name === "fixture");
  for (let i = 0; i < books.length && !result.failed.length; i += SAVE_EVERY) {
    const batch = books.slice(i, i + SAVE_EVERY);
    let found: Map<number, SourceDetails>;
    try {
      found = await askHardcover(db, sources.seriesSource, batch);
    } catch (e) {
      result.failed.push(messageOf(e));
      break;
    }
    for (const b of batch) {
      const hc = found.get(b.id);
      let plot = cleanPlot(hc?.description);
      let source: "hardcover" | "openlibrary" = "hardcover";
      let tags = cleanTags(hc?.tags ?? []);
      let answered = true;
      if ((!plot || !tags.length) && b.openLibraryId && openLibrary?.detailsById) {
        if (result.failed.length) answered = false;
        else {
          try {
            const ol = await openLibrary.detailsById(b.openLibraryId);
            if (!plot && (plot = cleanPlot(ol?.description))) source = "openlibrary";
            if (!tags.length) tags = cleanTags(ol?.subjects ?? []);
          } catch (e) {
            result.failed.push(messageOf(e));
            answered = false;
          }
        }
      }
      const headline = hc?.headline?.replace(/\s+/g, " ").trim() || null;
      if (answered) result.looked++;
      if (plot) {
        result.plots[source]++;
        result.samples.push({ title: b.title, plot, source });
      }
      if (tags.length) result.tags++;
      if (hc?.pages) result.pages++;
      if (hc?.rating) result.ratings++;
      if (o.dryRun) continue;
      db.transaction(() => {
        const facts = {
          ...(tags.length ? { subjects: JSON.stringify(tags) } : {}),
          ...(headline ? { headline } : {}),
          ...(hc?.pages ? { pageCount: hc.pages } : {}),
          ...(hc?.rating ? { averageRating: hc.rating, ratingsCount: hc.ratingsCount } : {}),
          ...(answered ? { detailsCheckedAt: o.now.toISOString() } : {}),
        };
        if (Object.keys(facts).length) db.update(work).set(facts).where(eq(work.id, b.id)).run();
        // Checked in the write itself: the user may have saved their own while the lookup ran.
        if (plot) {
          db.update(work).set({ description: plot, descriptionSource: source })
            .where(and(eq(work.id, b.id), or(isNull(work.descriptionSource), ne(work.descriptionSource, "user")))).run();
        }
      });
    }
  }
  return result;
}

/** On merge, before the dropped work goes: a plot the user wrote wins, then the kept work's; empty fields are filled. */
export function mergeDetails(db: Db, keptId: number, droppedId: number): void {
  const get = (id: number) => db.select().from(work).where(eq(work.id, id)).get()!;
  const [kept, dropped] = [get(keptId), get(droppedId)];
  const useDropped = dropped.description !== null
    && (kept.description === null || (dropped.descriptionSource === "user" && kept.descriptionSource !== "user"));
  db.update(work).set({
    ...(useDropped ? { description: dropped.description, descriptionSource: dropped.descriptionSource } : {}),
    ...(kept.subjects === "[]" ? { subjects: dropped.subjects } : {}),
    headline: kept.headline ?? dropped.headline,
    pageCount: kept.pageCount ?? dropped.pageCount,
    ...(kept.averageRating === null ? { averageRating: dropped.averageRating, ratingsCount: dropped.ratingsCount } : {}),
    detailsCheckedAt: kept.detailsCheckedAt ?? dropped.detailsCheckedAt,
  }).where(eq(work.id, keptId)).run();
}

/** Above this many books never looked up, a library is waiting for its one-time `npm run fill-details`. */
const AUTO_LIMIT = 100;
const DAILY_LIMIT = 50;
const REST_AFTER_FAILURE_MS = 10 * 60 * 1000;

let running = false;
let restUntil = 0;

export const isDetailsFillRunning = () => running;

function neverLookedUp(db: Db, now: Date): DueBook[] {
  // Never-looked-up books come first, so this many rows show whether there are too many.
  const ids = new Set(db.select({ id: work.id }).from(work).where(isNull(work.detailsCheckedAt)).all().map((r) => r.id));
  return dueForDetails(db, { now, limit: AUTO_LIMIT + 1 }).filter((b) => ids.has(b.id));
}

/** Looks up newly added books in the background, one run at a time. True when it started one. */
export function maybeStartDetailsFill(db: Db, sources: DetailSources): boolean {
  if (running || Date.now() < restUntil) return false;
  const now = new Date();
  const books = neverLookedUp(db, now);
  if (!books.length || books.length > AUTO_LIMIT) return false;
  running = true;
  void fillDetails(db, sources, books, { now })
    .then((r) => { if (r.failed.length) throw new Error(r.failed.join("; ")); })
    .catch((e) => {
      restUntil = Date.now() + REST_AFTER_FAILURE_MS;
      console.error("looking up book details failed:", e);
    })
    .finally(() => { running = false; });
  return true;
}

/** The daily job's share: new books and due retries. Returns what to put in the log line. */
export async function fillDailyDetails(db: Db, sources: DetailSources, now: Date): Promise<string> {
  try {
    if (neverLookedUp(db, now).length > AUTO_LIMIT) return "waiting for npm run fill-details";
    const r = await fillDetails(db, sources, dueForDetails(db, { now, limit: DAILY_LIMIT }), { now });
    return r.failed.length ? `failed (${r.failed.join("; ")})` : String(r.looked);
  } catch (e) {
    return `failed (${messageOf(e)})`;
  }
}
