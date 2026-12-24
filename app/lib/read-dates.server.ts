import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { consumptionEvent, libraryEntry } from "../db/schema";
import { addConsumptionEvent, upsertLibraryEntry } from "./catalog.server";
import type { LibraryStatus } from "./import.server";
import { localDay, readDay } from "./read-date";

export type Reading = { id: number; date: string };

const eventsOf = (db: Db, workId: number) =>
  db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).orderBy(consumptionEvent.id).all();

/** The dated readings, oldest first. */
export function readingsOf(db: Db, workId: number): Reading[] {
  return eventsOf(db, workId).flatMap((e) => (e.occurredAt ? [{ id: e.id, date: readDay(e.occurredAt) }] : []))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
}

/** The first date belongs to a reading already recorded without one, so imported history isn't counted twice. */
export function addReading(db: Db, workId: number, date: string): void {
  db.transaction(() => {
    const events = eventsOf(db, workId);
    const undated = events.some((e) => e.occurredAt) ? undefined : events[0];
    if (undated) db.update(consumptionEvent).set({ occurredAt: date }).where(eq(consumptionEvent.id, undated.id)).run();
    else addConsumptionEvent(db, workId, { source: "manual", occurredAt: date });
  });
}

/** False when the reading isn't this book's. */
export function changeReading(db: Db, workId: number, eventId: number, date: string): boolean {
  return db.update(consumptionEvent).set({ occurredAt: date })
    .where(and(eq(consumptionEvent.id, eventId), eq(consumptionEvent.workId, workId))).run().changes > 0;
}

/** Deletes a reading entered by hand; an imported one keeps its record and loses only the date. */
export function removeReading(db: Db, workId: number, eventId: number): boolean {
  const mine = and(eq(consumptionEvent.id, eventId), eq(consumptionEvent.workId, workId));
  const e = db.select().from(consumptionEvent).where(mine).get();
  if (!e) return false;
  if (e.source === "manual") db.delete(consumptionEvent).where(mine).run();
  else db.update(consumptionEvent).set({ occurredAt: null }).where(mine).run();
  return true;
}

/**
 * The user's own choice of status. Finishing a book already in the library is a reading today, and taking that back
 * the same day removes it. A book with no status yet is being added, which says nothing about when it was read.
 */
export function setStatus(db: Db, workId: number, status: LibraryStatus): void {
  db.transaction(() => {
    const before = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get()?.status;
    upsertLibraryEntry(db, workId, { status, statusOverridden: true });
    if (!before || before === status) return;
    if (status === "read") addReading(db, workId, localDay());
    else if (before === "read") {
      const today = readingsOf(db, workId).filter((r) => r.date === localDay());
      const manual = new Set(eventsOf(db, workId).filter((e) => e.source === "manual").map((e) => e.id));
      const last = today.filter((r) => manual.has(r.id)).at(-1) ?? today.at(-1);
      if (last) removeReading(db, workId, last.id);
    }
  });
}
