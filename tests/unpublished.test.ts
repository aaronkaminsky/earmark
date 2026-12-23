import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, libraryEntry, work } from "../app/db/schema";
import { checkUnpublished, isUnpublished, noteFutureRelease, unpublishedOnSave } from "../app/lib/unpublished.server";
import type { SeriesSource } from "../app/providers/types";

const now = new Date("2026-12-17T12:00:00Z");

test("saving a future year marks a book Unpublished; this year does not; the checkbox alone does", () => {
  expect(unpublishedOnSave(false, 2027, now)).toBe(true);
  expect(unpublishedOnSave(false, 2026, now)).toBe(false);
  expect(unpublishedOnSave(true, null, now)).toBe(true);
});

test("a future year reads as Unpublished even without the flag", () => {
  expect(isUnpublished({ unpublished: false, firstPublicationYear: 2027 }, now)).toBe(true);
  expect(isUnpublished({ unpublished: false, firstPublicationYear: 2026 }, now)).toBe(false);
});

type Db = ReturnType<typeof createTestDb>;
type Dates = Record<string, { releaseDate: string | null; releaseYear: number | null }>;

function stub(dates: Dates, throws = false): SeriesSource {
  return {
    name: "stub",
    async booksByIsbn() { return new Map(); },
    async listMembers() { return []; },
    async findSeries() { return null; },
    async booksById(ids) {
      if (throws) throw new Error("Hardcover down");
      return new Map(ids.filter((id) => dates[id]).map((id) => [id, dates[id]]));
    },
  };
}

function book(db: Db, o: { year?: number | null; hardcover?: string; unpublished?: boolean } = {}): number {
  const [w] = db.insert(work).values({ title: "A Book", firstPublicationYear: o.year ?? null, unpublished: o.unpublished ?? true })
    .returning().all();
  if (o.hardcover) db.insert(externalId).values({ entityType: "work", entityId: w.id, provider: "hardcover", value: o.hardcover }).run();
  return w.id;
}
const state = (db: Db, id: number) => {
  const [w] = db.select().from(work).where(eq(work.id, id)).all();
  return { year: w.firstPublicationYear, unpublished: w.unpublished, noticed: w.publishedNoticeAt != null };
};

test("a past Hardcover date publishes the book", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1" });
  await checkUnpublished(db, stub({ "1": { releaseDate: "2026-11-03", releaseYear: 2026 } }), now);
  expect(state(db, id)).toEqual({ year: 2026, unpublished: false, noticed: true });
});

test("a future Hardcover date fills the year and keeps the book Unpublished", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1" });
  await checkUnpublished(db, stub({ "1": { releaseDate: "2027-03-02", releaseYear: 2027 } }), now);
  expect(state(db, id)).toEqual({ year: 2027, unpublished: true, noticed: false });
});

test("a year without a date fills the year but does not publish the book", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1" });
  await checkUnpublished(db, stub({ "1": { releaseDate: null, releaseYear: 2027 } }), now);
  expect(state(db, id)).toEqual({ year: 2027, unpublished: true, noticed: false });
});

test("no Hardcover date and no year changes nothing", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1" });
  await checkUnpublished(db, stub({}), now);
  expect(state(db, id)).toEqual({ year: null, unpublished: true, noticed: false });
});

test("a linked book whose own year is over, with no Hardcover date, comes back as due", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1", year: 2025 });
  await checkUnpublished(db, stub({}), now);
  expect(state(db, id)).toEqual({ year: 2025, unpublished: false, noticed: true });
});

test("an unlinked book whose year is over comes back as due; this year's and a future year's stay", async () => {
  const db = createTestDb();
  const due = book(db, { year: 2025 });
  const current = book(db, { year: 2026 });
  const later = book(db, { year: 2027 });
  await checkUnpublished(db, stub({}), now);
  expect(state(db, due)).toEqual({ year: 2025, unpublished: false, noticed: true });
  expect(state(db, current)).toEqual({ year: 2026, unpublished: true, noticed: false });
  expect(state(db, later)).toEqual({ year: 2027, unpublished: true, noticed: false });
});

test("a source whose booksById throws changes nothing and does not throw", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1" });
  await expect(checkUnpublished(db, stub({}, true), now)).resolves.toBeDefined();
  expect(state(db, id)).toEqual({ year: null, unpublished: true, noticed: false });
});

test("a null source still applies the due path", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1", year: 2025 });
  await checkUnpublished(db, null, now);
  expect(state(db, id)).toEqual({ year: 2025, unpublished: false, noticed: true });
});

test("already published works are never touched", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1", year: 2020, unpublished: false });
  await checkUnpublished(db, stub({ "1": { releaseDate: "2026-11-03", releaseYear: 2026 } }), now);
  expect(state(db, id)).toEqual({ year: 2020, unpublished: false, noticed: false });
});

test("a book given a future year without the flag (e.g. added from a release) is flagged by the next check", async () => {
  const db = createTestDb();
  const id = book(db, { year: 2027, unpublished: false });
  await checkUnpublished(db, stub({}), now);
  expect(state(db, id)).toEqual({ year: 2027, unpublished: true, noticed: false });
});

test("a Hardcover year of this year with no date fills the year but keeps the book Unpublished", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1" });
  await checkUnpublished(db, stub({ "1": { releaseDate: null, releaseYear: 2026 } }), now);
  expect(state(db, id)).toEqual({ year: 2026, unpublished: true, noticed: false });
});

test("a Hardcover year already over, with no date, publishes the book", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1" });
  await checkUnpublished(db, stub({ "1": { releaseDate: null, releaseYear: 2024 } }), now);
  expect(state(db, id)).toEqual({ year: 2024, unpublished: false, noticed: true });
});

test("a book flagged Unpublished with this year's year is not undone by the check", async () => {
  const db = createTestDb();
  const id = book(db, { year: 2026 });
  await checkUnpublished(db, stub({}), now);
  expect(state(db, id)).toEqual({ year: 2026, unpublished: true, noticed: false });
});

test("flagging a future-year book clears an old Newly published notice", async () => {
  const db = createTestDb();
  const [w] = db.insert(work).values({ title: "A Book", unpublished: false, firstPublicationYear: 2027, publishedNoticeAt: "2026-01-01T00:00:00Z" })
    .returning().all();
  await checkUnpublished(db, stub({}), now);
  expect(state(db, w.id)).toEqual({ year: 2027, unpublished: true, noticed: false });
});

const dated = (db: Db, id: number, releaseDate: string) => db.update(work).set({ releaseDate }).where(eq(work.id, id)).run();
const row = (db: Db, id: number) => db.select().from(work).where(eq(work.id, id)).get()!;

test("a future Hardcover date is stored", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1" });
  await checkUnpublished(db, stub({ "1": { releaseDate: "2027-03-02", releaseYear: 2027 } }), now);
  expect(row(db, id)).toMatchObject({ releaseDate: "2027-03-02", unpublished: true });
});

test("Hardcover's January 1 does not publish the book or become its date", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1", year: 2026 });
  await checkUnpublished(db, stub({ "1": { releaseDate: "2026-01-01", releaseYear: 2026 } }), now);
  expect(row(db, id)).toMatchObject({ releaseDate: null, unpublished: true, firstPublicationYear: 2026 });
});

test("a stored date publishes an unlinked book on the day, not before", async () => {
  const db = createTestDb();
  const today = book(db);
  const tomorrow = book(db);
  dated(db, today, "2026-12-17");
  dated(db, tomorrow, "2026-12-18");
  await checkUnpublished(db, stub({}), now);
  expect(state(db, today)).toEqual({ year: 2026, unpublished: false, noticed: true });
  expect(row(db, today).releaseDate).toBe("2026-12-17");
  expect(row(db, tomorrow).unpublished).toBe(true);
});

test("a later Hardcover year without a date drops the stored date, even one that has arrived", async () => {
  // Year only, and the January 1 placeholder with and without its year.
  for (const hc of [{ releaseDate: null, releaseYear: 2028 }, { releaseDate: "2028-01-01", releaseYear: 2028 }, { releaseDate: "2028-01-01", releaseYear: null }]) {
    const db = createTestDb();
    const id = book(db, { hardcover: "1", year: 2026 });
    dated(db, id, "2026-12-17");
    await checkUnpublished(db, stub({ "1": hc }), now);
    expect(row(db, id)).toMatchObject({ releaseDate: null, firstPublicationYear: 2028, unpublished: true, publishedNoticeAt: null });
  }
});

test("a Hardcover year that is the same, earlier or missing keeps the stored date", async () => {
  for (const releaseYear of [2027, 2026, null]) {
    const db = createTestDb();
    const id = book(db, { hardcover: "1", year: 2027 });
    dated(db, id, "2027-06-01");
    await checkUnpublished(db, stub({ "1": { releaseDate: null, releaseYear } }), now);
    expect(row(db, id)).toMatchObject({ releaseDate: "2027-06-01", firstPublicationYear: 2027, unpublished: true });
  }
});

test("a full Hardcover date replaces a stored one that has passed", async () => {
  const db = createTestDb();
  const id = book(db, { hardcover: "1", year: 2026 });
  dated(db, id, "2026-12-10");
  await checkUnpublished(db, stub({ "1": { releaseDate: "2027-02-02", releaseYear: 2027 } }), now);
  expect(row(db, id)).toMatchObject({ releaseDate: "2027-02-02", firstPublicationYear: 2027, unpublished: true });
});

test("flagging a future-year book clears an old release alert", async () => {
  const db = createTestDb();
  const id = book(db, { year: 2027, unpublished: false });
  db.update(work).set({ releaseAlertedAt: "2026-01-02T00:00:00Z" }).where(eq(work.id, id)).run();
  await checkUnpublished(db, stub({}), now);
  expect(row(db, id)).toMatchObject({ unpublished: true, releaseAlertedAt: null });
});

function shelved(db: Db, status: "want_to_read" | "read"): number {
  const id = book(db, { year: 2026, unpublished: false });
  db.insert(libraryEntry).values({ workId: id, status }).run();
  db.update(work).set({ publishedNoticeAt: "2026-01-02T00:00:00Z", releaseAlertedAt: "2026-01-02T00:00:00Z" }).where(eq(work.id, id)).run();
  return id;
}

test("a future release date marks a want-to-read book Unpublished, even one due this year", () => {
  const db = createTestDb();
  const id = shelved(db, "want_to_read");
  expect(noteFutureRelease(db, id, "2026-12-29", now)).toBe(true);
  expect(row(db, id)).toMatchObject({
    releaseDate: "2026-12-29", firstPublicationYear: 2026, unpublished: true, publishedNoticeAt: null, releaseAlertedAt: null,
  });
});

test("a read book, a past date and a January 1 placeholder are left alone", () => {
  const db = createTestDb();
  const read = shelved(db, "read");
  const wanted = shelved(db, "want_to_read");
  const before = [row(db, read), row(db, wanted)];
  expect(noteFutureRelease(db, read, "2026-12-29", now)).toBe(false);
  expect(noteFutureRelease(db, wanted, "2026-12-01", now)).toBe(false);
  expect(noteFutureRelease(db, wanted, "2027-01-01", now)).toBe(false);
  expect([row(db, read), row(db, wanted)]).toEqual(before);
});

test("a future date does not take back a book published in an earlier year, but still moves one that is waiting", () => {
  const db = createTestDb();
  const reissued = shelved(db, "want_to_read");
  const waiting = shelved(db, "want_to_read");
  db.update(work).set({ firstPublicationYear: 2019 }).where(eq(work.id, reissued)).run();
  db.update(work).set({ firstPublicationYear: 2025, unpublished: true }).where(eq(work.id, waiting)).run();
  const before = row(db, reissued);
  expect(noteFutureRelease(db, reissued, "2027-03-02", now)).toBe(false);
  expect(row(db, reissued)).toEqual(before);
  expect(noteFutureRelease(db, waiting, "2027-03-02", now)).toBe(true);
  expect(row(db, waiting)).toMatchObject({ releaseDate: "2027-03-02", firstPublicationYear: 2027 });
});
