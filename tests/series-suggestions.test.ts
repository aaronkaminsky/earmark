import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, externalId, pairingRejection, series, seriesWork } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { linkSuggestedSeries, suggestSeries, worksWithoutSeries } from "../app/lib/series-suggestions.server";
import type { IsbnMembership, SeriesSource } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;
const ISBN = { one: "9780451457813", two: "9780451458124", three: "9780765334220" };
const inSeries = (externalId: string, name: string, position: number | null) => ({ externalId, name, slug: name.toLowerCase().replaceAll(" ", "-"), position });

function source(books: Record<string, IsbnMembership>): SeriesSource {
  return {
    name: "stub", async booksByIsbn() { return new Map(); }, async listMembers() { return []; }, async findSeries() { return null; },
    async seriesByIsbn(isbns) { return new Map(isbns.filter((i) => books[i]).map((i) => [i, books[i]])); },
  };
}
const book = (db: Db, title: string, isbn: string | null, seriesName?: string) =>
  ingestCandidate(db, { provider: "t", externalId: title, title, authors: ["Ann Author"], isbns: isbn ? [isbn] : [], seriesName, seriesPosition: 1 }).workId;
const annId = (db: Db) => db.select().from(creator).where(eq(creator.name, "Ann Author")).get()!.id;
const links = (db: Db, workId: number) => db.select({ name: series.name, position: seriesWork.position }).from(seriesWork)
  .innerJoin(series, eq(series.id, seriesWork.seriesId)).where(eq(seriesWork.workId, workId)).all();

test("only this creator's books that have an ISBN and no series are looked up", () => {
  const db = createTestDb();
  const one = book(db, "One", ISBN.one);
  book(db, "No Isbn", null);
  book(db, "Placed", ISBN.two, "Some Series");
  ingestCandidate(db, { provider: "t", externalId: "x", title: "Else", authors: ["Someone Else"], isbns: [ISBN.three] });
  expect(worksWithoutSeries(db, annId(db))).toEqual([{ workId: one, title: "One", isbn: ISBN.one }]);
});

test("a series already in the library is offered first, under its library name", async () => {
  const db = createTestDb();
  const one = book(db, "One", ISBN.one);
  const two = book(db, "Two", ISBN.two);
  book(db, "Three", ISBN.three);
  db.insert(series).values({ name: "My Saga", hardcoverSeriesId: 20, hardcoverStatus: "manual" }).run();
  db.insert(series).values({ name: "The Named Cycle" }).run();
  const found = await suggestSeries(db, source({
    [ISBN.one]: { bookId: "B1", series: [inSeries("10", "Umbrella", 7), inSeries("20", "Saga", 1)] },
    [ISBN.two]: { bookId: "B2", series: [inSeries("30", "Named Cycle", null)] },
    [ISBN.three]: { bookId: "B3", series: [] },
  }), annId(db));
  expect(found).toEqual([
    { workId: one, title: "One", options: [
      { id: "20", name: "My Saga", position: 1, isNew: false }, { id: "10", name: "Umbrella", position: 7, isNew: true }] },
    { workId: two, title: "Two", options: [{ id: "30", name: "The Named Cycle", position: null, isNew: false }] },
  ]);
});

test("linking makes a new series once, matched on Hardcover, and numbers its books", async () => {
  const db = createTestDb();
  const [one, two, three] = [book(db, "One", ISBN.one), book(db, "Two", ISBN.two), book(db, "Three", ISBN.three)];
  const src = source({
    [ISBN.one]: { bookId: "B1", series: [inSeries("10", "New Saga", 1)] },
    [ISBN.two]: { bookId: "B2", series: [inSeries("99", "Umbrella", 5), inSeries("10", "New Saga", 2)] },
    [ISBN.three]: { bookId: "B3", series: [inSeries("10", "New Saga", 3)] },
  });
  db.insert(pairingRejection).values({ workId: two, hardcoverBookId: "B2" }).run();
  await linkSuggestedSeries(db, src, annId(db), new Map([[one, "10"], [two, "10"]]));
  expect(links(db, one)).toEqual([{ name: "New Saga", position: 1 }]);
  expect(links(db, two)).toEqual([{ name: "New Saga", position: 2 }]);
  expect(links(db, three)).toEqual([]);
  expect(db.select().from(series).all()).toMatchObject([
    { name: "New Saga", hardcoverSeriesId: 10, hardcoverName: "New Saga", hardcoverSlug: "new-saga", hardcoverStatus: "matched" }]);
  // The book link follows too, except where the user said "Not this book".
  expect(db.select({ w: externalId.entityId, v: externalId.value }).from(externalId).where(eq(externalId.provider, "hardcover")).all())
    .toEqual([{ w: one, v: "B1" }]);
});

test("linking to a series already in the library leaves its name and match alone", async () => {
  const db = createTestDb();
  const one = book(db, "One", ISBN.one);
  db.insert(series).values({ name: "New Saga", hardcoverStatus: "unlinked" }).run();
  await linkSuggestedSeries(db, source({ [ISBN.one]: { bookId: "B1", series: [inSeries("10", "The New Saga", 4)] } }), annId(db), new Map([[one, "10"]]));
  expect(links(db, one)).toEqual([{ name: "New Saga", position: 4 }]);
  expect(db.select().from(series).all()).toMatchObject([{ name: "New Saga", hardcoverSeriesId: null, hardcoverStatus: "unlinked" }]);
});

test("a series that wasn't offered is refused and nothing is linked; a book already placed is skipped", async () => {
  const db = createTestDb();
  const [one, two] = [book(db, "One", ISBN.one), book(db, "Two", ISBN.two)];
  const placed = book(db, "Placed", ISBN.three, "Old Series");
  const src = source({
    [ISBN.one]: { bookId: "B1", series: [inSeries("10", "S", 1)] }, [ISBN.two]: { bookId: "B2", series: [inSeries("10", "S", 2)] },
    [ISBN.three]: { bookId: "B3", series: [inSeries("10", "S", 3)] },
  });
  await expect(linkSuggestedSeries(db, src, annId(db), new Map([[one, "10"], [two, "77"]]))).rejects.toThrow("series was not offered");
  expect(links(db, one)).toEqual([]);
  await linkSuggestedSeries(db, src, annId(db), new Map([[placed, "10"]]));
  expect(links(db, placed)).toEqual([{ name: "Old Series", position: 1 }]);
});
