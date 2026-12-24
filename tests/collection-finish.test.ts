import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { collectionContent, collectionItem, consumptionEvent, externalId, libraryEntry, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import type { LibraryStatus } from "../app/lib/import.server";
import { localDay } from "../app/lib/read-date";
import { readingsOf, setStatus, undoStatuses } from "../app/lib/read-dates.server";

let db: ReturnType<typeof createTestDb>;
beforeEach(() => { db = createTestDb(); });

const book = (title: string, status?: LibraryStatus, collection?: boolean) => {
  const id = ingestCandidate(db, { provider: "t", externalId: title, title, authors: ["Ann Author"], isbns: [] }).workId;
  if (status) upsertLibraryEntry(db, id, { status });
  if (collection !== undefined) db.update(work).set({ isCollection: collection }).where(eq(work.id, id)).run();
  return id;
};
const hold = (c: number, id: number) =>
  db.insert(collectionItem).values({ collectionWorkId: c, title: "x", workId: id, createdAt: "2026-01-01" }).run();
const entry = (id: number) => db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).get();
const events = (id: number) => db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, id)).all().length;

test("finishing a collection finishes its unread stories, by Hardcover id or as added, with no reading of their own", () => {
  const c = book("Side Jobs", "in_progress", true);
  const [want, reading, none, left, out, done] = [book("W", "want_to_read"), book("R", "in_progress"), book("N"), book("A", "abandoned"), book("X", "excluded"), book("D", "read")];
  db.insert(externalId).values({ entityType: "work", entityId: want, provider: "hardcover", value: "H1" }).run();
  db.insert(collectionContent).values({ collectionWorkId: c, hardcoverBookId: "H1", createdAt: "2026-01-01" }).run();
  for (const id of [reading, none, left, out, done]) hold(c, id);
  const was = setStatus(db, c, "read");
  expect([want, reading, none, left, out, done].map((id) => entry(id)?.status)).toEqual(["read", "read", "read", "abandoned", "excluded", "read"]);
  expect([want, reading, none].map(events)).toEqual([0, 0, 0]);
  expect(readingsOf(db, c).map((r) => r.date)).toEqual([localDay()]);
  expect(was.map((w) => w.workId).sort()).toEqual([c, want, reading, none].sort());
});

test("Undo puts back every story, the collection and its reading, but not a story changed since", () => {
  const c = book("Side Jobs", "in_progress", true);
  const [want, none, since] = [book("W", "want_to_read"), book("N"), book("S", "want_to_read")];
  upsertLibraryEntry(db, want, { priority: "high" });
  for (const id of [want, none, since]) hold(c, id);
  const was = setStatus(db, c, "read");
  setStatus(db, since, "abandoned");
  undoStatuses(db, c, was);
  expect(entry(want)).toMatchObject({ status: "want_to_read", statusOverridden: false, priority: "high" });
  expect(entry(none)).toBeUndefined();
  expect(entry(since)?.status).toBe("abandoned");
  expect(entry(c)?.status).toBe("in_progress");
  expect(readingsOf(db, c)).toEqual([]);
});

test("a book that holds nothing, or was said not to be a collection, changes only itself", () => {
  const no = book("Not One", "in_progress", false);
  const s = book("S", "want_to_read");
  hold(no, s);
  expect(setStatus(db, no, "read")).toEqual([]);
  expect(entry(s)?.status).toBe("want_to_read");
  expect(setStatus(db, s, "read")).toEqual([]);
});

test("collections inside collections finish too, and two that hold each other end", () => {
  const [a, b] = [book("A", "in_progress", true), book("B", "want_to_read", true)];
  const s = book("S", "want_to_read");
  hold(a, b); hold(b, a); hold(b, s);
  setStatus(db, a, "read");
  expect([entry(b)?.status, entry(s)?.status]).toEqual(["read", "read"]);
});

test("marking a read collection Read again, or changing it back, leaves the stories alone", () => {
  const c = book("C", "read", true);
  const s = book("S", "want_to_read");
  hold(c, s);
  expect(setStatus(db, c, "read")).toEqual([]);
  expect(entry(s)?.status).toBe("want_to_read");
  setStatus(db, s, "read");
  setStatus(db, c, "want_to_read");
  expect(entry(s)?.status).toBe("read");
});
