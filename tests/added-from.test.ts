import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { follow, importBatch, importItem, libraryEntry, release, series } from "../app/db/schema";
import { addBookByHand, ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { addedFrom } from "../app/lib/added-from.server";
import { matchKey } from "../app/lib/normalize";

type Db = ReturnType<typeof createTestDb>;
const book = (db: Db, title: string) => {
  const { workId } = ingestCandidate(db, { provider: "t", externalId: title, title, authors: ["Writer"], isbns: [] });
  upsertLibraryEntry(db, workId, { status: "read" });
  db.update(libraryEntry).set({ createdAt: "2026-07-11 23:30:23" }).where(eq(libraryEntry.workId, workId)).run();
  return workId;
};
const imported = (db: Db, workId: number, source: string, at: string) => {
  const [b] = db.insert(importBatch).values({ source }).returning().all();
  db.insert(importItem).values({ batchId: b.id, raw: "{}", workId, createdAt: at }).run();
};
const released = (db: Db, title: string, seriesName: string, at: string) => {
  const [s] = db.insert(series).values({ name: seriesName }).returning().all();
  const [f] = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().all();
  db.insert(release).values({ followId: f.id, title, provider: "hardcover", providerRef: title, state: "added", matchKey: matchKey(title, "Writer"), updatedAt: at }).run();
};

test("a book from the library import says so, with the date it was added", () => {
  const db = createTestDb();
  const w = book(db, "Imported");
  imported(db, w, "sjpl", "2026-07-11 23:30:00");
  expect(addedFrom(db, w)).toEqual({ at: "2026-07-11", from: "from the library import" });
});

test("a photo scan says so", () => {
  const db = createTestDb();
  const w = book(db, "Scanned");
  imported(db, w, "photo", "2026-08-16 10:00:00");
  expect(addedFrom(db, w).from).toBe("from a photo scan");
});

test("a book added from a follow names the series", () => {
  const db = createTestDb();
  const w = book(db, "Crowded #1");
  released(db, "Crowded #1", "Crowded", "2026-11-21 10:00:00");
  expect(addedFrom(db, w).from).toBe("from following Crowded");
});

test("the earliest source wins: an import before a later release", () => {
  const db = createTestDb();
  const w = book(db, "Both");
  imported(db, w, "sjpl", "2026-07-11 23:30:00");
  released(db, "Both", "Some Series", "2026-11-21 10:00:00");
  expect(addedFrom(db, w).from).toBe("from the library import");
});

test("a book with no outside link and no import was added by hand; otherwise only the date", () => {
  const db = createTestDb();
  const hand = addBookByHand(db, { title: "Typed In", authors: [], year: null, isbn: null, status: "want_to_read", seriesId: null, position: null }).workId;
  expect(addedFrom(db, hand).from).toBe("by hand");
  const plain = book(db, "Searched");
  expect(addedFrom(db, plain)).toEqual({ at: "2026-07-11", from: null });
});

test("a co-authored book matches its release whichever author the release listed first", () => {
  const db = createTestDb();
  ingestCandidate(db, { provider: "t", externalId: "older", title: "Other", authors: ["Second Artist"], isbns: [] });
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "co", title: "Co Book", authors: ["First Writer", "Second Artist"], isbns: [] });
  const [s] = db.insert(series).values({ name: "Co Series" }).returning().all();
  const [f] = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().all();
  db.insert(release).values({ followId: f.id, title: "Co Book", provider: "hardcover", providerRef: "co", state: "added", matchKey: matchKey("Co Book", "First Writer") }).run();
  expect(addedFrom(db, workId).from).toBe("from following Co Series");
});
