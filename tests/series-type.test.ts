import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { follow, release, series, seriesWork, work } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import type { MediaType } from "../app/lib/media";
import { createSeries, listAllSeries, mergeDuplicateSeries, mergeSeries, seriesProgress, undoLastMerge } from "../app/lib/series.server";
import { seriesTypeOf, setSeriesType } from "../app/lib/series-type.server";

type TestDb = ReturnType<typeof createTestDb>;

const book = (db: TestDb, title: string, mediaType: MediaType = "book") => db.insert(work).values({ title, mediaType }).returning().get().id;
function filled(db: TestDb, name: string, types: MediaType[], born: MediaType = "book") {
  const { id } = db.insert(series).values({ name, mediaType: born }).returning().get();
  types.forEach((t, i) => db.insert(seriesWork).values({ seriesId: id, workId: book(db, `${name} ${i + 1}`, t) }).run());
  return id;
}

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

test("a series' type is the one its works share, Mixed when they differ, and its own when it has none", () => {
  const db = createTestDb();
  expect(seriesTypeOf(db, filled(db, "Panels", ["graphic_novel", "graphic_novel"]))).toEqual({ type: "graphic_novel", own: false, automatic: "graphic_novel" });
  expect(seriesTypeOf(db, filled(db, "Both", ["book", "book", "graphic_novel"]))).toMatchObject({ type: "mixed" });
  expect(seriesTypeOf(db, filled(db, "Empty", [], "tv"))).toMatchObject({ type: "tv" });
});

test("a type the user sets wins over the works until it goes back to automatic", () => {
  const db = createTestDb();
  const id = filled(db, "Crawler", ["book", "graphic_novel"]);
  expect(setSeriesType(db, id, "book")).toEqual({ ok: true });
  expect(seriesTypeOf(db, id)).toEqual({ type: "book", own: true, automatic: "mixed" });
  expect(seriesProgress(db, id).mediaType).toBe("book");
  expect(db.select().from(work).all().map((w) => w.mediaType)).toEqual(["book", "graphic_novel"]);
  setSeriesType(db, id, null);
  expect(seriesTypeOf(db, id)).toEqual({ type: "mixed", own: false, automatic: "mixed" });
});

test("a set type is refused when another series already has that name and type", () => {
  const db = createTestDb();
  filled(db, "Dune", ["movie"], "movie");
  const id = filled(db, "Dune", ["book"]);
  expect(setSeriesType(db, id, "movie")).toEqual({ error: "Another series called Dune already has that type." });
  expect(seriesTypeOf(db, id).own).toBe(false);
});

test("the Series list shows, sorts and filters by the type as shown", () => {
  const db = createTestDb();
  filled(db, "Panels", ["graphic_novel"]);
  filled(db, "Both", ["book", "graphic_novel"]);
  setSeriesType(db, filled(db, "Crawler", ["book", "graphic_novel"]), "book");
  const list = (o: Parameters<typeof listAllSeries>[1]) => listAllSeries(db, o).map((s) => [s.name, s.mediaType]);
  expect(list({ sort: "mediaType" })).toEqual([["Crawler", "book"], ["Panels", "graphic_novel"], ["Both", "mixed"]]);
  expect(list({ mediaType: "mixed" })).toEqual([["Both", "mixed"]]);
  expect(list({ mediaType: "book" })).toEqual([["Crawler", "book"]]);
});

test("a type set by hand is still there after a restart", async () => {
  vi.stubEnv("DATABASE_PATH", join(mkdtempSync(join(tmpdir(), "earmark-")), "app.db"));
  vi.resetModules();
  const first = (await import("../app/db/client.server")).getDb();
  const id = filled(first, "Crawler", ["graphic_novel", "graphic_novel", "book"]);
  setSeriesType(first, id, "book");
  vi.resetModules();
  const second = (await import("../app/db/client.server")).getDb();
  expect(second).not.toBe(first);
  expect(seriesTypeOf(second, id)).toMatchObject({ type: "book", own: true });
});

test("a graphic novel joins the series of that name whatever its type, but never the films", () => {
  const db = createTestDb();
  filled(db, "Saga", ["movie"], "movie");
  const comics = filled(db, "Saga", ["graphic_novel"]);
  expect(createSeries(db, { name: "The Saga", mediaType: "book" })).toEqual({ seriesId: comics, created: false });
  expect(createSeries(db, { name: "Saga", mediaType: "graphic_novel" })).toEqual({ seriesId: comics, created: false });
  setSeriesType(db, comics, "mixed");
  const { workId } = ingestCandidate(db, { provider: "openlibrary", externalId: "OL1W", title: "Saga 9", authors: ["B"], isbns: [], seriesName: "Saga" });
  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, workId)).get()?.seriesId).toBe(comics);
  expect(createSeries(db, { name: "Saga", mediaType: "tv" }).created).toBe(true);
});

test("start-up merging joins same-named book and graphic novel series but leaves films apart", () => {
  const db = createTestDb();
  filled(db, "Saga", ["movie"], "movie");
  const kept = filled(db, "Saga", ["graphic_novel"]);
  filled(db, "The Saga", ["book"]);
  expect(mergeDuplicateSeries(db)).toBe(1);
  expect(db.select().from(series).all()).toHaveLength(2);
  expect(seriesTypeOf(db, kept).type).toBe("mixed");
});

test("undoing a merge brings back a type the user had set, and leaves an automatic one automatic", () => {
  const db = createTestDb();
  const target = filled(db, "Target", ["book"]);
  const own = filled(db, "Crawler", ["book", "graphic_novel"]);
  setSeriesType(db, own, "book");
  mergeSeries(db, target, own);
  expect(seriesTypeOf(db, undoLastMerge(db))).toMatchObject({ type: "book", own: true });
  const auto = filled(db, "Panels", ["graphic_novel"]);
  mergeSeries(db, target, auto);
  expect(seriesTypeOf(db, undoLastMerge(db))).toMatchObject({ type: "graphic_novel", own: false });
});

test("a followed graphic novel series still picks up new releases by author", async () => {
  const db = createTestDb();
  const id = filled(db, "Panels", ["graphic_novel"]);
  const w = db.select().from(seriesWork).where(eq(seriesWork.seriesId, id)).get()!.workId;
  const { addCreatorToWork } = await import("../app/lib/creators.server");
  addCreatorToWork(db, w, "Ann Artist", "author");
  const { id: followId } = db.insert(follow).values({ targetType: "series", targetId: id }).returning().get();
  const { runReleaseCheck } = await import("../app/lib/releases.server");
  await runReleaseCheck(db, [{
    name: "openlibrary", lookupByIsbn: async () => null,
    searchWorks: async () => [{ provider: "openlibrary", externalId: "OL2W", title: "A Fresh Volume", authors: ["Ann Artist"], isbns: [], firstPublicationYear: new Date().getFullYear() }],
  }]);
  expect(db.select().from(release).where(eq(release.followId, followId)).all().map((r) => r.title)).toEqual(["A Fresh Volume"]);
});
