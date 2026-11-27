import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { deleteWork, ingestCandidate, mergeWorks, upsertLibraryEntry } from "../app/lib/catalog.server";

type Db = ReturnType<typeof createTestDb>;

const plainWork = (db: Db, title: string) =>
  ingestCandidate(db, { provider: "t", externalId: title, title, authors: [], isbns: [] }).workId;

const changes = (db: Db, workId: number) =>
  db.$client.prepare(
    "SELECT kind, from_status, to_status, rating FROM library_entry_change WHERE work_id = ? ORDER BY id",
  ).all(workId) as { kind: string; from_status: string | null; to_status: string | null; rating: number | null }[];

test("adding an entry writes added with its status", () => {
  const db = createTestDb();
  const w = plainWork(db, "Added");
  upsertLibraryEntry(db, w, { status: "want_to_read" });
  expect(changes(db, w)).toEqual([{ kind: "added", from_status: null, to_status: "want_to_read", rating: null }]);
});

test("a status change writes from and to", () => {
  const db = createTestDb();
  const w = plainWork(db, "Started");
  upsertLibraryEntry(db, w, { status: "want_to_read" });
  upsertLibraryEntry(db, w, { status: "in_progress" });
  expect(changes(db, w).at(-1)).toEqual({ kind: "status", from_status: "want_to_read", to_status: "in_progress", rating: null });
});

test("re-saving the same status writes nothing", () => {
  const db = createTestDb();
  const w = plainWork(db, "Same");
  upsertLibraryEntry(db, w, { status: "read" });
  upsertLibraryEntry(db, w, { status: "read" });
  expect(changes(db, w)).toHaveLength(1);
});

test("rating set and cleared", () => {
  const db = createTestDb();
  const w = plainWork(db, "Rated");
  upsertLibraryEntry(db, w, { status: "read" });
  upsertLibraryEntry(db, w, { rating: 4 });
  upsertLibraryEntry(db, w, { rating: null });
  expect(changes(db, w).slice(1)).toEqual([
    { kind: "rating", from_status: null, to_status: null, rating: 4 },
    { kind: "rating", from_status: null, to_status: null, rating: null },
  ]);
});

test("a note edit writes note", () => {
  const db = createTestDb();
  const w = plainWork(db, "Noted");
  upsertLibraryEntry(db, w, { status: "read" });
  upsertLibraryEntry(db, w, { notes: "hi" });
  expect(changes(db, w).map((c) => c.kind)).toEqual(["added", "note"]);
});

test("a blank note over no note writes no row", () => {
  const db = createTestDb();
  const w = plainWork(db, "Blank");
  upsertLibraryEntry(db, w, { status: "read" });
  upsertLibraryEntry(db, w, { notes: null });
  expect(changes(db, w)).toHaveLength(1);
});

test("moving an entry to another work carries its changes", () => {
  const db = createTestDb();
  const kept = plainWork(db, "Kept");
  const dropped = plainWork(db, "Dropped");
  upsertLibraryEntry(db, dropped, { status: "want_to_read" });
  upsertLibraryEntry(db, dropped, { status: "read" });
  mergeWorks(db, kept, dropped);
  expect(changes(db, kept).map((c) => c.kind)).toEqual(["added", "status"]);
  expect(changes(db, dropped)).toEqual([]);
});

test("deleting an entry deletes its changes", () => {
  const db = createTestDb();
  const w = plainWork(db, "Removed");
  upsertLibraryEntry(db, w, { status: "read" });
  upsertLibraryEntry(db, w, { rating: 2 });
  deleteWork(db, w);
  expect(changes(db, w)).toEqual([]);
});
