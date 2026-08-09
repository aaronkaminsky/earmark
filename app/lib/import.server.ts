import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { importBatch, importItem, jobRun, libraryEntry } from "../db/schema";
import type { MetadataProvider, WorkCandidate } from "../providers/types";
import { addConsumptionEvent, ingestCandidate, upsertLibraryEntry } from "./catalog.server";
import { mergeSeriesFromRecord, resolveSjplRecord, type SjplRecord } from "./resolve.server";

export function createBatchFromJsonl(db: Db, jsonl: string): { batchId: number; itemCount: number } {
  const lines = jsonl.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error("no records");
  const [batch] = db.insert(importBatch).values({ source: "sjpl" }).returning().all();
  for (const raw of lines) {
    let status: "pending" | "unresolved" = "pending";
    let error: string | null = null;
    try { JSON.parse(raw); } catch { status = "unresolved"; error = "invalid json"; }
    db.insert(importItem).values({ batchId: batch.id, raw, status, error }).run();
  }
  return { batchId: batch.id, itemCount: lines.length };
}

function attachWork(
  db: Db,
  itemId: number,
  candidate: WorkCandidate,
  finalStatus: "auto" | "resolved",
  method?: string,
) {
  return db.transaction(() => {
    const { workId } = ingestCandidate(db, candidate);
    const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
    const isDuplicate = !!entry;
    if (!entry) upsertLibraryEntry(db, workId, { status: "read" });
    const [item] = db.select().from(importItem).where(eq(importItem.id, itemId)).all();
    let sourceOrdinal: number | undefined;
    try {
      const raw = JSON.parse(item.raw) as { record_num?: unknown };
      if (typeof raw.record_num === "number") sourceOrdinal = raw.record_num;
    } catch {
      // raw isn't JSON; no ordinal
    }
    addConsumptionEvent(db, workId, { source: "sjpl", rawData: item.raw, sourceOrdinal });
    db.update(importItem).set({
      workId,
      status: finalStatus === "auto" && isDuplicate ? "duplicate" : finalStatus,
      method,
      unavailableProviders: null,
      updatedAt: new Date().toISOString(),
    }).where(eq(importItem.id, itemId)).run();
    return isDuplicate;
  });
}

export async function processBatch(
  db: Db,
  batchId: number,
  providers: MetadataProvider[],
): Promise<{
  auto: number; duplicate: number; needsReview: number;
  unresolved: number; requeued: number; degraded: number;
}> {
  const [run] = db.insert(jobRun).values({ type: "import" }).returning().all();
  db.update(importBatch).set({ status: "processing" }).where(eq(importBatch.id, batchId)).run();
  const stats = { auto: 0, duplicate: 0, needsReview: 0, unresolved: 0, requeued: 0, degraded: 0 };

  const pending = db.select().from(importItem)
    .where(and(eq(importItem.batchId, batchId), eq(importItem.status, "pending"))).all();

  for (const item of pending) {
    try {
      const record = JSON.parse(item.raw) as SjplRecord;
      const resolution = await resolveSjplRecord(record, providers);
      const outage = resolution.unavailable.length
        ? JSON.stringify(resolution.unavailable.map((u) => u.provider))
        : null;
      if (resolution.kind === "auto") {
        const dup = attachWork(db, item.id, resolution.candidate, "auto", resolution.method);
        dup ? stats.duplicate++ : stats.auto++;
      } else if (resolution.kind === "needs_review") {
        db.update(importItem).set({
          status: "needs_review",
          candidates: JSON.stringify(resolution.candidates),
          unavailableProviders: outage,
        }).where(eq(importItem.id, item.id)).run();
        stats.needsReview++;
        if (outage) stats.degraded++;
      } else if (outage) {
        // Not a real miss — a provider was down. Leave it pending so a later run retries it.
        db.update(importItem).set({
          unavailableProviders: outage,
          updatedAt: new Date().toISOString(),
        }).where(eq(importItem.id, item.id)).run();
        stats.requeued++;
      } else {
        db.update(importItem).set({
          status: "unresolved",
          error: resolution.error ?? null,
          unavailableProviders: null,
        }).where(eq(importItem.id, item.id)).run();
        stats.unresolved++;
      }
    } catch (e) {
      db.update(importItem).set({
        status: "unresolved",
        error: String(e),
        unavailableProviders: null,
        updatedAt: new Date().toISOString(),
      })
        .where(eq(importItem.id, item.id)).run();
      stats.unresolved++;
    }
  }

  db.update(importBatch).set({ status: "done" }).where(eq(importBatch.id, batchId)).run();
  db.update(jobRun).set({
    status: "done", summary: JSON.stringify(stats), finishedAt: new Date().toISOString(),
  }).where(eq(jobRun.id, run.id)).run();
  return stats;
}

export function resolveItemWithCandidate(db: Db, itemId: number, candidate: WorkCandidate): void {
  const [item] = db.select().from(importItem).where(eq(importItem.id, itemId)).all();
  let merged = candidate;
  if (item) {
    try {
      const record = JSON.parse(item.raw) as SjplRecord;
      merged = mergeSeriesFromRecord(candidate, record.series ?? []);
    } catch {
      // raw record isn't parseable JSON; fall back to the candidate as given
    }
  }
  attachWork(db, itemId, merged, "resolved");
}

export function skipItem(db: Db, itemId: number): void {
  db.update(importItem).set({ status: "skipped", unavailableProviders: null }).where(eq(importItem.id, itemId)).run();
}

export function retryItem(db: Db, itemId: number): void {
  db.update(importItem)
    .set({ status: "pending", error: null, unavailableProviders: null })
    .where(eq(importItem.id, itemId)).run();
}
