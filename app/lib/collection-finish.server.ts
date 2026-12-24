import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { libraryEntry, work } from "../db/schema";
import type { EditResult } from "./book-edits";
import { upsertLibraryEntry } from "./catalog.server";
import { storyWorkIds } from "./collection-contents.server";
import type { LibraryStatus } from "./import.server";

/** What a book's status was before finishing a collection changed it; null when it had none. */
export type StatusWas = { workId: number; status: LibraryStatus | null; overridden: boolean };

/**
 * Marks these books Read, and what the collections among them hold. One already finished, abandoned or excluded stays.
 * None records a reading: they were read as part of a collection, which has its own.
 */
export function finishWorks(db: Db, workIds: readonly number[], seen: Set<number> = new Set()): StatusWas[] {
  const was: StatusWas[] = [];
  for (const id of workIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).get();
    if (!e || e.status === "want_to_read" || e.status === "in_progress") {
      was.push({ workId: id, status: e?.status ?? null, overridden: !!e?.statusOverridden });
      upsertLibraryEntry(db, id, { status: "read", statusOverridden: true });
    }
    was.push(...finishStories(db, id, seen));
  }
  return was;
}

/** Marks Read what a collection holds. */
export function finishStories(db: Db, workId: number, seen: Set<number> = new Set([workId])): StatusWas[] {
  if (db.select().from(work).where(eq(work.id, workId)).get()?.isCollection === false) return [];
  return finishWorks(db, storyWorkIds(db, workId), seen);
}

/** Books added to a collection that is already Read are Read too. */
export function finishAdded(db: Db, collectionId: number, workIds: readonly number[]): StatusWas[] {
  const status = db.select().from(libraryEntry).where(eq(libraryEntry.workId, collectionId)).get()?.status;
  return status === "read" ? finishWorks(db, workIds, new Set([collectionId])) : [];
}

export const storyCount = (n: number) => `${n} ${n === 1 ? "story" : "stories"}`;

export const undoFields = (was: StatusWas[]) => ({ intent: "restore_statuses", was: JSON.stringify(was) });

/** The answer to a status save: it says more, and offers Undo, only when stories changed too. `was` includes the book itself. */
export const statusSaved = (was: StatusWas[]): Extract<EditResult, { ok: true }> | { ok: true } =>
  was.length ? { ok: true, saved: `Marked Read, with ${storyCount(was.length - 1)} in it`, undo: undoFields(was) } : { ok: true };
