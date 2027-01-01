import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { importBatch, importItem, jobRun, libraryEntry, work } from "../db/schema";
import type { ExtractedBook, VisionUsage } from "../providers/vision.server";
import type { WorkCandidate } from "../providers/types";
import { scansDir } from "./config.server";
import { isLibraryStatus } from "./library-status";
import { resolveItemWithCandidate, type LibraryStatus } from "./import.server";
import { actualCost, PRICES } from "./vision-pricing";
import { addBookByHand, findBookByTitle, findExistingWork, findOwnedByScan, LIBRARY, matchKeyFinder } from "./catalog.server";

/**
 * What a scan cost. The per-MTok prices are stored alongside the token counts on
 * purpose: recomputing history against a later price-table edit would silently
 * rewrite what was actually spent.
 *
 * The prices are absent when the response was served by a model outside our
 * allowlist (a fallback landing somewhere we don't have a price for): `model` still
 * names the served model honestly, but there is no rate to attach, and
 * totalVisionSpend's existing structural guard skips such a run rather than pricing
 * it at another model's rate.
 */
export type VisionRunSummary = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  inputPricePerMTok?: number;
  outputPricePerMTok?: number;
  books: number;
  /**
   * Absent when the scan produced no books — there is no batch to name, but the
   * scan was still charged for and still belongs in the total.
   */
  batchId?: number;
};

export function createBatchFromPhoto(
  db: Db,
  books: ExtractedBook[],
  image: { bytes: Buffer; width: number; height: number },
): { batchId: number; bookCount: number } {
  if (!books.length) throw new Error("no books to stage");
  const [batch] = db.insert(importBatch).values({ source: "photo" }).returning().all();

  // The filename derives from the batch id, never from anything the user supplied.
  const dir = scansDir();
  mkdirSync(dir, { recursive: true });
  const imagePath = join(dir, `${batch.id}.jpg`);
  writeFileSync(imagePath, image.bytes);

  db.update(importBatch).set({
    imagePath, imageWidth: image.width, imageHeight: image.height,
  }).where(eq(importBatch.id, batch.id)).run();

  for (const book of books) {
    db.insert(importItem).values({ batchId: batch.id, raw: JSON.stringify(book) }).run();
  }
  return { batchId: batch.id, bookCount: books.length };
}

export function recordVisionUsage(
  db: Db,
  usage: VisionUsage,
  books: number,
  batchId?: number,
): void {
  const prices = usage.model ? PRICES[usage.model] : undefined;
  const summary: VisionRunSummary = {
    model: usage.model ?? usage.servedBy,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    inputPricePerMTok: prices?.input,
    outputPricePerMTok: prices?.output,
    books,
    ...(batchId === undefined ? {} : { batchId }),
  };
  db.insert(jobRun).values({
    type: "vision_scan",
    status: "done",
    summary: JSON.stringify(summary),
    finishedAt: new Date().toISOString(),
  }).run();
}

/**
 * Decodes one stored job_run summary string against the same structural guard
 * totalVisionSpend and scanCost both need: unparseable JSON yields null (caller
 * cannot even read the batchId), and a parseable-but-incomplete summary yields
 * `priced: false` (caller still gets the batchId, just no cost).
 */
function decodeVisionRunSummary(
  raw: string,
): { batchId?: number; priced: false } | { batchId?: number; priced: true; cost: number } | null {
  let s: VisionRunSummary;
  try {
    s = JSON.parse(raw) as VisionRunSummary;
  } catch {
    return null; // an unparseable summary is not worth failing over
  }
  const n = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  if (!n(s.inputTokens) || !n(s.outputTokens) || !n(s.inputPricePerMTok) || !n(s.outputPricePerMTok)) {
    return { batchId: s.batchId, priced: false }; // structurally incomplete
  }
  return {
    batchId: s.batchId,
    priced: true,
    cost: actualCost(
      { inputTokens: s.inputTokens, outputTokens: s.outputTokens },
      { input: s.inputPricePerMTok, output: s.outputPricePerMTok },
    ),
  };
}

export function totalVisionSpend(db: Db): { usd: number; scans: number; since: string | null } {
  const rows = db.$client.prepare(
    `SELECT summary, started_at FROM job_run
     WHERE type = 'vision_scan' AND status = 'done' AND summary IS NOT NULL
     ORDER BY started_at, id`,
  ).all() as { summary: string; started_at: string }[];

  let usd = 0;
  let scans = 0;
  let since: string | null = null;
  for (const row of rows) {
    const decoded = decodeVisionRunSummary(row.summary);
    if (!decoded || !decoded.priced) continue; // unparseable or structurally incomplete: skip
    usd += decoded.cost;
    scans++;
    since ??= row.started_at;
  }
  return { usd, scans, since };
}

/**
 * What one scan cost, from its own stored price snapshot. Null when no run names
 * this batch (a batch from before this was recorded) or when the served model had
 * no price to snapshot — the same structural guard totalVisionSpend applies. Null
 * means "cannot say", and the caller must not render it as zero.
 */
export function scanCost(db: Db, batchId: number): number | null {
  const rows = db.$client.prepare(
    `SELECT summary FROM job_run
     WHERE type = 'vision_scan' AND status = 'done' AND summary IS NOT NULL
     ORDER BY started_at DESC, id DESC`,
  ).all() as { summary: string }[];

  for (const row of rows) {
    const decoded = decodeVisionRunSummary(row.summary);
    if (!decoded) continue; // unparseable
    if (decoded.batchId !== batchId) continue;
    return decoded.priced ? decoded.cost : null;
  }
  return null;
}

export type ScanCandidate = WorkCandidate & {
  /**
   * The library entry this candidate resolves to, if any. A work alone is not
   * enough: a work can exist because a series release created it, which says
   * nothing about whether it is on your shelf.
   */
  existing: { workId: number; status: string } | null;
};

export type ScanItem = {
  id: number;
  status: string;
  /** The work this item became once added; null until then. */
  workId: number | null;
  book: ExtractedBook;
  candidates: ScanCandidate[];
  unavailable: string[];
};

/** The library entry a candidate resolves to, if any. */
export function ownCopy(db: Db, c: WorkCandidate, byKey?: ReturnType<typeof matchKeyFinder>): ScanCandidate["existing"] {
  const workId = findExistingWork(db, c, byKey);
  if (!workId) return null;
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
  return entry ? { workId, status: entry.status } : null;
}

export function scanBatch(db: Db, batchId: number): {
  batch: typeof importBatch.$inferSelect;
  items: ScanItem[];
} | null {
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  if (!batch || batch.source !== "photo") return null;
  const byKey = matchKeyFinder(db);
  const items = db.select().from(importItem)
    .where(eq(importItem.batchId, batchId)).all()
    .map((i) => {
      let book: ExtractedBook;
      try {
        book = JSON.parse(i.raw) as ExtractedBook;
      } catch {
        book = { title: i.raw.slice(0, 80), authors: [] };
      }
      let parsed: WorkCandidate[];
      try {
        parsed = i.candidates ? (JSON.parse(i.candidates) as WorkCandidate[]) : [];
      } catch {
        parsed = [];
      }
      let unavailable: string[];
      try {
        unavailable = i.unavailableProviders
          ? (JSON.parse(i.unavailableProviders) as string[])
          : [];
      } catch {
        unavailable = [];
      }
      const candidates = parsed.map((c) => ({ ...c, existing: ownCopy(db, c, byKey) }));
      return { id: i.id, status: i.status, workId: i.workId, book, candidates, unavailable };
    });
  return { batch, items };
}

export function addScannedBooks(
  db: Db,
  batchId: number,
  choices: { itemId: number; candidateIndex: number; status: string }[],
): number {
  return db.transaction(() => {
    let added = 0;
    for (const choice of choices) {
      const [item] = db.select().from(importItem)
        .where(and(eq(importItem.id, choice.itemId), eq(importItem.batchId, batchId))).all();
      if (!item) throw new Error("item does not belong to this batch");
      // A replayed submission — a double-tap of Add, or a duplicate include.<id> key
      // crafted into one POST — finds the item already settled here. Skip it rather
      // than re-resolving or throwing, so the replay is a no-op, not a second
      // consumption event: the second read of this same item, inside the same
      // transaction, sees the first choice's write.
      if (item.status === "resolved" || item.status === "auto" || item.status === "duplicate") continue;
      if (!isLibraryStatus(choice.status)) throw new Error(`bad status: ${choice.status}`);
      const candidates = JSON.parse(item.candidates ?? "[]") as WorkCandidate[];
      const candidate = candidates[choice.candidateIndex];
      if (!candidate) throw new Error(`bad candidate index: ${choice.candidateIndex}`);
      // Nested transaction: resolveItemWithCandidate opens its own, which better-sqlite3
      // handles as a savepoint. Same shape as addReleasesToSeries in releases.server.ts.
      resolveItemWithCandidate(db, item.id, candidate, {
        source: "vision",
        libraryStatus: choice.status, // narrowed by isLibraryStatus above
      });
      added++;
    }
    return added;
  });
}

/** What was chosen for a row the lookup missed: a book found by searching again, or a title and authors typed by hand. */
export type ScanPick = { candidate: WorkCandidate } | { title: string; authors: string[] };

/**
 * Settles one row the lookup missed. A book that is already yours is linked and left alone; anything else is added
 * with the status. The pick is stored on the row, so it shows the book's own title rather than the misread one.
 */
export function settleScanItem(
  db: Db, batchId: number, itemId: number, pick: ScanPick, status: string,
): { workId: number; added: boolean; title: string } {
  return db.transaction(() => {
    const [item] = db.select().from(importItem)
      .where(and(eq(importItem.id, itemId), eq(importItem.batchId, batchId))).all();
    if (!item) throw new Error("item does not belong to this batch");
    if (!isLibraryStatus(status)) throw new Error(`bad status: ${status}`);
    const titleOf = (id: number) => db.select({ title: work.title }).from(work).where(eq(work.id, id)).get()?.title ?? "";
    // A double tap: the first one already settled it.
    if (item.workId) return { workId: item.workId, added: false, title: titleOf(item.workId) };

    const link = (workId: number, candidate: WorkCandidate, added: boolean) => {
      db.update(importItem).set({
        workId, status: "resolved", candidates: JSON.stringify([candidate]), error: null, unavailableProviders: null,
        updatedAt: new Date().toISOString(),
      }).where(eq(importItem.id, itemId)).run();
      return { workId, added, title: titleOf(workId) };
    };
    const mine = (id: number, title: string, authors: string[]): WorkCandidate =>
      ({ provider: LIBRARY, externalId: String(id), title, authors, isbns: [] });

    let candidate: WorkCandidate;
    if ("candidate" in pick) {
      candidate = pick.candidate;
    } else {
      const known = findBookByTitle(db, pick.title, pick.authors[0]);
      const own = findOwnedByScan(db, pick) ?? (known ? mine(known, titleOf(known), pick.authors) : null);
      if (!own) {
        const { workId } = addBookByHand(db, { ...pick, year: null, isbn: null, status, seriesId: null, position: null });
        return link(workId, mine(workId, pick.title, pick.authors), true);
      }
      candidate = own;
    }
    const existing = ownCopy(db, candidate);
    if (existing) return link(existing.workId, candidate, false);
    db.update(importItem).set({ candidates: JSON.stringify([candidate]) }).where(eq(importItem.id, itemId)).run();
    addScannedBooks(db, batchId, [{ itemId, candidateIndex: 0, status }]);
    const workId = db.select({ workId: importItem.workId }).from(importItem).where(eq(importItem.id, itemId)).get()!.workId!;
    return { workId, added: true, title: titleOf(workId) };
  });
}

export type WaitingScan = { batchId: number; createdAt: string; open: number; titles: string[] };

const OPEN_STATUSES = ["pending", "needs_review", "unresolved"] as const;

/** Photo scans with at least one item still needing a decision, newest first. */
export function waitingScans(db: Db): WaitingScan[] {
  const batches = db.select().from(importBatch)
    .where(eq(importBatch.source, "photo"))
    .orderBy(sql`${importBatch.createdAt} desc`, sql`${importBatch.id} desc`).all();
  const waiting: WaitingScan[] = [];
  for (const batch of batches) {
    const open = db.select().from(importItem)
      .where(and(eq(importItem.batchId, batch.id), inArray(importItem.status, [...OPEN_STATUSES])))
      .orderBy(importItem.id).all();
    if (!open.length) continue;
    waiting.push({
      batchId: batch.id,
      createdAt: batch.createdAt,
      open: open.length,
      titles: open.slice(0, 3).map((i) => {
        try {
          return (JSON.parse(i.raw) as ExtractedBook).title;
        } catch {
          return i.raw.slice(0, 80);
        }
      }),
    });
  }
  return waiting;
}

/** Sets every open item of a photo batch aside; they stay addable from the review page. */
export function finishScan(db: Db, batchId: number): number {
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  if (!batch || batch.source !== "photo") throw new Error("not a photo batch");
  return db.update(importItem)
    .set({ status: "skipped", updatedAt: sql`(datetime('now'))` })
    .where(and(eq(importItem.batchId, batchId), inArray(importItem.status, [...OPEN_STATUSES])))
    .run().changes;
}
