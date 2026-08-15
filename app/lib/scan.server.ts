import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { importBatch, importItem, jobRun } from "../db/schema";
import type { ExtractedBook, VisionUsage } from "../providers/vision.server";
import type { WorkCandidate } from "../providers/types";
import { scansDir } from "./config.server";
import { resolveItemWithCandidate, type LibraryStatus } from "./import.server";
import { actualCost, PRICES } from "./vision-pricing";

const LIBRARY_STATUSES = [
  "want_to_read", "in_progress", "read", "abandoned", "excluded",
] as const satisfies readonly LibraryStatus[];

/** Same shape as FOLLOW_STATUSES's guard in _app.series_.$id.tsx. */
function isLibraryStatus(v: string): v is LibraryStatus {
  return (LIBRARY_STATUSES as readonly string[]).includes(v);
}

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

export function recordVisionUsage(db: Db, usage: VisionUsage, books: number): void {
  const prices = usage.model ? PRICES[usage.model] : undefined;
  const summary: VisionRunSummary = {
    model: usage.model ?? usage.servedBy,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    inputPricePerMTok: prices?.input,
    outputPricePerMTok: prices?.output,
    books,
  };
  db.insert(jobRun).values({
    type: "vision_scan",
    status: "done",
    summary: JSON.stringify(summary),
    finishedAt: new Date().toISOString(),
  }).run();
}

export function totalVisionSpend(db: Db): { usd: number; scans: number; since: string | null } {
  const rows = db.$client.prepare(
    `SELECT summary, started_at FROM job_run
     WHERE type = 'vision_scan' AND status = 'done' AND summary IS NOT NULL
     ORDER BY started_at, id`,
  ).all() as { summary: string; started_at: string }[];

  const n = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

  let usd = 0;
  let scans = 0;
  let since: string | null = null;
  for (const row of rows) {
    let s: VisionRunSummary;
    try {
      s = JSON.parse(row.summary) as VisionRunSummary;
    } catch {
      continue; // an unparseable summary is not worth failing the whole page over
    }
    if (!n(s.inputTokens) || !n(s.outputTokens) || !n(s.inputPricePerMTok) || !n(s.outputPricePerMTok)) {
      continue; // a structurally incomplete summary is skipped like an unparseable one
    }
    usd += actualCost(
      { inputTokens: s.inputTokens, outputTokens: s.outputTokens },
      { input: s.inputPricePerMTok, output: s.outputPricePerMTok },
    );
    scans++;
    since ??= row.started_at;
  }
  return { usd, scans, since };
}

export type ScanItem = {
  id: number;
  status: string;
  book: ExtractedBook;
  candidates: WorkCandidate[];
};

export function scanBatch(db: Db, batchId: number): {
  batch: typeof importBatch.$inferSelect;
  items: ScanItem[];
} | null {
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  if (!batch || batch.source !== "photo") return null;
  const items = db.select().from(importItem)
    .where(eq(importItem.batchId, batchId)).all()
    .map((i) => {
      let book: ExtractedBook;
      try {
        book = JSON.parse(i.raw) as ExtractedBook;
      } catch {
        book = { title: i.raw.slice(0, 80), authors: [] };
      }
      let candidates: WorkCandidate[];
      try {
        candidates = i.candidates ? (JSON.parse(i.candidates) as WorkCandidate[]) : [];
      } catch {
        candidates = [];
      }
      return { id: i.id, status: i.status, book, candidates };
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
      if (!isLibraryStatus(choice.status)) throw new Error(`bad status: ${choice.status}`);
      const [item] = db.select().from(importItem)
        .where(and(eq(importItem.id, choice.itemId), eq(importItem.batchId, batchId))).all();
      if (!item) throw new Error("item does not belong to this batch");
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
