import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, work } from "../app/db/schema";
import { checkUnpublished, isUnpublished, unpublishedOnSave } from "../app/lib/unpublished.server";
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
