import { eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, pairingRejection, series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import {
  clearSeriesMatch, hardcoverBookIdsInLibrary, hardcoverErrorMessage, linkSeriesWorks, resolveSeries,
  setSeriesManually, unlinkSeries,
} from "../app/lib/hardcover-link.server";
import { ProviderAuthError, ProviderUnavailableError } from "../app/providers/http.server";
import type { IsbnBook, SeriesMatch, SeriesSource } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;

function stubSource(books: Record<string, IsbnBook>, known: SeriesMatch[] = []) {
  const isbnCalls: string[] = [];
  const source: SeriesSource = {
    name: "stub",
    async booksByIsbn(isbns) {
      isbnCalls.push(...isbns);
      return new Map(isbns.filter((i) => books[i]).map((i) => [i, books[i]]));
    },
    async listMembers() { return []; },
    async findSeries(ref) {
      return known.find((s) => ("id" in ref ? s.externalId === String(ref.id) : s.slug === ref.slug)) ?? null;
    },
  };
  return { source, isbnCalls };
}

function seed(db: Db, name: string, books: { title: string; isbn: string; pos: number }[]) {
  for (const b of books) {
    ingestCandidate(db, { provider: "t", externalId: b.title, title: b.title, authors: ["A"], isbns: [b.isbn],
      seriesName: name, seriesPosition: b.pos });
  }
  return db.select().from(series).all().find((s) => s.name === name)!.id;
}
const row = (db: Db, id: number) => db.select().from(series).where(eq(series.id, id)).get()!;
const dresden = { externalId: "990", name: "The Dresden Files", slug: "dresden" };
const graphic = { externalId: "17", name: "The Dresden Files Graphic Novels", slug: "dresden-gn" };

test("resolveSeries links works by ISBN and picks the series by name", async () => {
  const db = createTestDb();
  const id = seed(db, "The Dresden Files", [
    { title: "Storm Front", isbn: "9780451457813", pos: 1 }, { title: "Fool Moon", isbn: "9780451458124", pos: 2 },
  ]);
  const { source } = stubSource({
    "9780451457813": { bookId: "B1", series: [dresden, graphic] },
    "9780451458124": { bookId: "B2", series: [dresden] },
  });
  await resolveSeries(db, source, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "matched", hardcoverSeriesId: 990, hardcoverName: "The Dresden Files", hardcoverSlug: "dresden" });
  expect(row(db, id).hardcoverCheckedAt).not.toBeNull();
  expect(hardcoverBookIdsInLibrary(db)).toEqual(new Set(["B1", "B2"]));
});

test("resolveSeries with no overlapping name is unmatched", async () => {
  const db = createTestDb();
  const id = seed(db, "Bioforms", [{ title: "Dogs of War", isbn: "9781788543385", pos: 1 }]);
  const { source } = stubSource({ "9781788543385": { bookId: "B9", series: [{ externalId: "5", name: "Dogs of War", slug: "dow" }] } });
  await resolveSeries(db, source, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "unmatched", hardcoverSeriesId: null });
});

test("resolveSeries never overwrites manual or unlinked", async () => {
  const db = createTestDb();
  const id = seed(db, "The Dresden Files", [{ title: "Storm Front", isbn: "9780451457813", pos: 1 }]);
  const { source, isbnCalls } = stubSource({ "9780451457813": { bookId: "B1", series: [dresden] } });
  unlinkSeries(db, id);
  await resolveSeries(db, source, id);
  expect(row(db, id).hardcoverStatus).toBe("unlinked");
  expect(isbnCalls).toEqual([]);
});

test("linkSeriesWorks only looks up works that are not linked yet", async () => {
  const db = createTestDb();
  const id = seed(db, "The Dresden Files", [{ title: "Storm Front", isbn: "9780451457813", pos: 1 }]);
  const { source, isbnCalls } = stubSource({ "9780451457813": { bookId: "B1", series: [dresden] } });
  await linkSeriesWorks(db, source, id);
  await linkSeriesWorks(db, source, id);
  expect(isbnCalls).toEqual(["9780451457813"]);
});

test("two library works on the same Hardcover book: the second link is a no-op", async () => {
  const db = createTestDb();
  const id = seed(db, "Criminal", [
    { title: "Criminal Vol. 1", isbn: "9781582406640", pos: 1 }, { title: "Criminal Volume 1", isbn: "9781632155719", pos: 1 },
  ]);
  const crim = { externalId: "3", name: "Criminal", slug: "criminal" };
  const { source } = stubSource({
    "9781582406640": { bookId: "B1", series: [crim] }, "9781632155719": { bookId: "B1", series: [crim] },
  });
  await resolveSeries(db, source, id);
  const links = db.select().from(externalId).where(eq(externalId.provider, "hardcover")).all();
  expect(links).toHaveLength(1);
  const first = db.$client.prepare(
    "SELECT work_id w FROM series_work WHERE series_id = ? ORDER BY position, work_id LIMIT 1").get(id) as { w: number };
  expect(links[0].entityId).toBe(first.w);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "matched", hardcoverSeriesId: 3 });
});

test("setSeriesManually accepts a URL, sets manual, and links works", async () => {
  const db = createTestDb();
  const id = seed(db, "Bioforms", [{ title: "Dogs of War", isbn: "9781788543385", pos: 1 }]);
  const dow = { externalId: "5", name: "Dogs of War", slug: "dogs-of-war" };
  const { source } = stubSource({ "9781788543385": { bookId: "B9", series: [dow] } }, [dow]);
  expect(await setSeriesManually(db, source, id, "https://hardcover.app/series/dogs-of-war")).toEqual({ error: null });
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "manual", hardcoverSeriesId: 5, hardcoverName: "Dogs of War" });
  expect(hardcoverBookIdsInLibrary(db)).toEqual(new Set(["B9"]));
});

test("setSeriesManually reports bad input and unknown series without changing anything", async () => {
  const db = createTestDb();
  const id = seed(db, "X Series", [{ title: "X", isbn: "9780000000002", pos: 1 }]);
  const { source } = stubSource({}, []);
  expect((await setSeriesManually(db, source, id, "https://example.com/x")).error).toMatch(/URL or id/);
  expect((await setSeriesManually(db, source, id, "12345")).error).toMatch(/No Hardcover series/);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: null, hardcoverSeriesId: null, hardcoverName: null,
    hardcoverSlug: null, hardcoverCheckedAt: null });
});

test("clearSeriesMatch resets every column; unlinkSeries clears the match but remembers the choice", () => {
  const db = createTestDb();
  const id = seed(db, "S", [{ title: "S1", isbn: "9780000000003", pos: 1 }]);
  db.update(series).set({ hardcoverSeriesId: 1, hardcoverName: "S", hardcoverSlug: "s", hardcoverStatus: "matched",
    hardcoverCheckedAt: "2026-01-01" }).where(eq(series.id, id)).run();
  unlinkSeries(db, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "unlinked", hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null,
    hardcoverCheckedAt: "2026-01-01" });
  clearSeriesMatch(db, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: null, hardcoverCheckedAt: null });
});

test("hardcoverErrorMessage distinguishes auth, outage and other failures", () => {
  expect(hardcoverErrorMessage(new ProviderAuthError("hardcover", 1, "x"))).toMatch(/rejected the API token/);
  expect(hardcoverErrorMessage(new ProviderUnavailableError("hardcover", 1, "x"))).toMatch(/unavailable/);
  expect(hardcoverErrorMessage(new Error("x"))).toMatch(/failed/);
});

test("re-matching after clearSeriesMatch looks up every work again, linked or not", async () => {
  const db = createTestDb();
  const id = seed(db, "The Dresden Files", [{ title: "Storm Front", isbn: "9780451457813", pos: 1 }]);
  const { source, isbnCalls } = stubSource({ "9780451457813": { bookId: "B1", series: [dresden] } });
  await resolveSeries(db, source, id);
  clearSeriesMatch(db, id);
  await resolveSeries(db, source, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "matched", hardcoverSeriesId: 990 });
  expect(isbnCalls).toEqual(["9780451457813", "9780451457813"]);
});

test("resolveSeries leaves a manual match alone even when the works vote for a better series", async () => {
  const db = createTestDb();
  const id = seed(db, "The Dresden Files", [{ title: "Storm Front", isbn: "9780451457813", pos: 1 }]);
  const a = { externalId: "5", name: "Other Series", slug: "other" };
  const manual = stubSource({}, [a]);
  expect(await setSeriesManually(db, manual.source, id, "5")).toEqual({ error: null });
  const { source, isbnCalls } = stubSource({ "9780451457813": { bookId: "B1", series: [dresden] } });
  isbnCalls.length = 0;
  await resolveSeries(db, source, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "manual", hardcoverSeriesId: 5 });
  expect(isbnCalls).toEqual([]);
});

test("setSeriesManually returns the outage message and changes nothing when findSeries throws", async () => {
  const db = createTestDb();
  const id = seed(db, "X Series", [{ title: "X", isbn: "9780000000002", pos: 1 }]);
  const before = row(db, id);
  const source: SeriesSource = {
    name: "down", booksByIsbn: async () => new Map(), listMembers: async () => [],
    findSeries: async () => { throw new ProviderUnavailableError("hardcover", 1, "x"); },
  };
  expect((await setSeriesManually(db, source, id, "12345")).error).toMatch(/unavailable/);
  expect(row(db, id)).toEqual(before);
});

test("setSeriesManually keeps the match when linking the works fails", async () => {
  const db = createTestDb();
  const id = seed(db, "X Series", [{ title: "X", isbn: "9780000000002", pos: 1 }]);
  const known = { externalId: "5", name: "Known", slug: "known" };
  const source: SeriesSource = {
    name: "flaky", booksByIsbn: async () => { throw new Error("boom"); }, listMembers: async () => [],
    findSeries: async () => known,
  };
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await setSeriesManually(db, source, id, "5")).toEqual({ error: null });
    expect(spy).toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "manual", hardcoverSeriesId: 5 });
});

test("an unlink during resolveSeries' lookup is not overwritten", async () => {
  const db = createTestDb();
  const id = seed(db, "The Dresden Files", [{ title: "Storm Front", isbn: "9780451457813", pos: 1 }]);
  const source: SeriesSource = {
    name: "racy", listMembers: async () => [], findSeries: async () => null,
    async booksByIsbn(isbns) {
      unlinkSeries(db, id);
      return new Map(isbns.map((i) => [i, { bookId: "B1", series: [dresden] }]));
    },
  };
  await resolveSeries(db, source, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "unlinked", hardcoverSeriesId: null });
});

test("linkSeriesWorks does not bring back a link the user rejected with Not this book", async () => {
  const db = createTestDb();
  const id = seed(db, "The Dresden Files", [{ title: "Storm Front", isbn: "9780451457813", pos: 1 }]);
  const { source } = stubSource({ "9780451457813": { bookId: "B1", series: [dresden] } });
  const w = db.$client.prepare("SELECT work_id id FROM series_work WHERE series_id = ?").get(id) as { id: number };
  db.insert(pairingRejection).values({ workId: w.id, hardcoverBookId: "B1" }).run();
  await linkSeriesWorks(db, source, id);
  expect(db.select().from(externalId).all().filter((r) => r.provider === "hardcover")).toEqual([]);
});
