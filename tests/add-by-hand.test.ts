import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, edition, externalId, libraryEntry, series, seriesWork, work, workCreator } from "../app/db/schema";
import { addBookByHand, ingestCandidate } from "../app/lib/catalog.server";

const base = { authors: ["Rick Remender"], year: 2017, isbn: null, status: "want_to_read" as const, seriesId: null, position: null };

test("a hand-added book has its creators, ISBN edition, series number and status, and no outside link", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Black Science" }).returning().all();
  const r = addBookByHand(db, { ...base, title: "Black Science, Vol. 5: True Atonement", isbn: "978-1-63215-730-2", seriesId: s.id, position: 5 });
  expect(r.created).toBe(true);
  expect(db.select().from(work).where(eq(work.id, r.workId)).get()).toMatchObject({ title: "Black Science, Vol. 5: True Atonement", firstPublicationYear: 2017, mediaType: "book" });
  expect(db.select().from(workCreator).where(eq(workCreator.workId, r.workId)).all()).toHaveLength(1);
  expect(db.select().from(edition).where(eq(edition.workId, r.workId)).get()).toMatchObject({ isbn13: "9781632157302" });
  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, r.workId)).get()).toMatchObject({ seriesId: s.id, position: 5 });
  expect(db.select().from(libraryEntry).where(eq(libraryEntry.workId, r.workId)).get()?.status).toBe("want_to_read");
  expect(db.select().from(externalId).where(eq(externalId.entityId, r.workId)).all()).toEqual([]);
  expect(db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, r.workId)).all()).toEqual([]);
});

test("an ISBN already in the library opens that book and creates nothing", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "x", title: "Existing", authors: ["A"], isbns: ["9781632157302"] });
  const before = db.select().from(work).all().length;
  expect(addBookByHand(db, { ...base, title: "Something Else", isbn: "9781632157302" })).toEqual({ workId, created: false });
  expect(db.select().from(work).all()).toHaveLength(before);
});

test("a title matching an existing book still creates a new one", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "x", title: "Baltimore", authors: ["Mike Mignola"], isbns: [] });
  const r = addBookByHand(db, { ...base, title: "Baltimore", authors: ["Mike Mignola"] });
  expect(r.created).toBe(true);
  expect(r.workId).not.toBe(workId);
});

test("a hand-added read book gets a read event", () => {
  const db = createTestDb();
  const r = addBookByHand(db, { ...base, title: "Read One", status: "read" });
  expect(db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, r.workId)).all()).toHaveLength(1);
});

test("an ISBN-10 finds a book stored with the same ISBN-13, and the other way round", () => {
  const db = createTestDb();
  const a = ingestCandidate(db, { provider: "t", externalId: "a", title: "Thirteen", authors: ["A"], isbns: ["9781401240431"] }).workId;
  const b = ingestCandidate(db, { provider: "t", externalId: "b", title: "Ten", authors: ["B"], isbns: ["1401251374"] }).workId;
  expect(addBookByHand(db, { ...base, title: "x", isbn: "1401240437" })).toEqual({ workId: a, created: false });
  expect(addBookByHand(db, { ...base, title: "y", isbn: "978-1-4012-5137-6" })).toEqual({ workId: b, created: false });
});
