import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import { series, seriesWork, follow, release, work } from "../app/db/schema";
import { addConsumptionEvent, ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { mergeDuplicateSeries, mergeSeries, restampSeriesMediaTypes, seriesProgress } from "../app/lib/series.server";

test("seriesProgress orders works and finds last-read / next-up", () => {
  const db = createTestDb();
  const mk = (n: number, title: string) =>
    ingestCandidate(db, {
      provider: "t", externalId: `W${n}`, title, authors: ["A"], isbns: [],
      seriesName: "Dune Chronicles", seriesPosition: n,
    }).workId;
  const w1 = mk(1, "Dune");
  const w2 = mk(2, "Dune Messiah");
  const w3 = mk(3, "Children of Dune");
  upsertLibraryEntry(db, w1, { status: "read" });
  upsertLibraryEntry(db, w2, { status: "read" });

  const [s] = db.select().from(series).where(eq(series.name, "Dune Chronicles")).all();
  const p = seriesProgress(db, s.id);
  expect(p.works.map((w) => w.title)).toEqual(["Dune", "Dune Messiah", "Children of Dune"]);
  expect(p.lastReadWorkId).toBe(w2);
  expect(p.nextUnreadWorkId).toBe(w3);
});

test("fully read series has no next-up", () => {
  const db = createTestDb();
  const w = ingestCandidate(db, {
    provider: "t", externalId: "X1", title: "Solo", authors: [], isbns: [],
    seriesName: "Solo Series", seriesPosition: 1,
  }).workId;
  upsertLibraryEntry(db, w, { status: "read" });
  const [s] = db.select().from(series).where(eq(series.name, "Solo Series")).all();
  const p = seriesProgress(db, s.id);
  expect(p.lastReadWorkId).toBe(w);
  expect(p.nextUnreadWorkId).toBeNull();
});

test("mergeSeries repoints links, keeps positions and target name", () => {
  const db = createTestDb();
  const mk = (ext: string, title: string, seriesName: string, pos?: number) =>
    ingestCandidate(db, {
      provider: "t", externalId: ext, title, authors: [], isbns: [],
      seriesName, ...(pos !== undefined ? { seriesPosition: pos } : {}),
    }).workId;
  const shared = mk("M1", "Storm Front", "Dresden Files X");
  const only = mk("M2", "Cold Days", "Dresden Files Y!!", 14);
  const [a] = db.select().from(series).where(eq(series.name, "Dresden Files X")).all();
  const [b] = db.select().from(series).where(eq(series.name, "Dresden Files Y!!")).all();
  db.insert(seriesWork).values({ seriesId: b.id, workId: shared, position: 1 }).onConflictDoNothing().run();

  mergeSeries(db, a.id, b.id);

  expect(db.select().from(series).all().map((s) => s.name)).toEqual(["Dresden Files X"]);
  const links = db.select().from(seriesWork).where(eq(seriesWork.seriesId, a.id)).all();
  expect(links).toHaveLength(2);
  expect(links.find((l) => l.workId === shared)?.position).toBe(1);
  expect(links.find((l) => l.workId === only)?.position).toBe(14);
});

test("mergeSeries rejects unknown ids and self-merge is a no-op", () => {
  const db = createTestDb();
  const w = ingestCandidate(db, {
    provider: "t", externalId: "M3", title: "Solo", authors: [], isbns: [], seriesName: "Only",
  }).workId;
  const [s] = db.select().from(series).where(eq(series.name, "Only")).all();
  expect(() => mergeSeries(db, s.id, 999)).toThrow("series not found");
  mergeSeries(db, s.id, s.id);
  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, w)).all()).toHaveLength(1);
});

test("mergeDuplicateSeries collapses normalized-name duplicates", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "The Dresden files" }).run();
  db.insert(series).values({ name: "Dresden files" }).run();
  db.insert(series).values({ name: "Murderbot" }).run();
  expect(mergeDuplicateSeries(db)).toBe(1);
  const names = db.select().from(series).all().map((s) => s.name).sort();
  expect(names).toEqual(["Murderbot", "The Dresden files"]);
  expect(mergeDuplicateSeries(db)).toBe(0);
});

test("mergeDuplicateSeries renames the lower-id survivor when a later duplicate has the longer name", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Dresden files" }).run();
  db.insert(series).values({ name: "The Dresden files" }).run();
  expect(mergeDuplicateSeries(db)).toBe(1);
  const names = db.select().from(series).all().map((s) => s.name);
  expect(names).toEqual(["The Dresden files"]);
});

test("last read follows source_ordinal, not alphabetical order", () => {
  const db = createTestDb();
  const mk = (n: number, title: string) =>
    ingestCandidate(db, {
      provider: "t", externalId: `O${n}`, title, authors: [], isbns: [],
      seriesName: "Ordinal Series",
    }).workId;
  const storm = mk(1, "Storm Front");
  const battle = mk(2, "Battle Ground");
  upsertLibraryEntry(db, storm, { status: "read" });
  upsertLibraryEntry(db, battle, { status: "read" });
  addConsumptionEvent(db, storm, { source: "sjpl", sourceOrdinal: 481 });
  addConsumptionEvent(db, battle, { source: "sjpl", sourceOrdinal: 532 });
  const [s] = db.select().from(series).where(eq(series.name, "Ordinal Series")).all();
  const p = seriesProgress(db, s.id);
  expect(p.lastReadWorkId).toBe(battle);
});

test("mergeSeries repoints a source-only follow", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Target" }).run();
  db.insert(series).values({ name: "Source" }).run();
  const [t] = db.select().from(series).where(eq(series.name, "Target")).all();
  const [s] = db.select().from(series).where(eq(series.name, "Source")).all();
  db.insert(follow).values({ targetType: "series", targetId: s.id }).run();

  mergeSeries(db, t.id, s.id);

  const follows = db.select().from(follow).all();
  expect(follows).toHaveLength(1);
  expect(follows[0].targetType).toBe("series");
  expect(follows[0].targetId).toBe(t.id);
});

test("mergeSeries keeps the target follow and repoints source releases", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Target" }).run();
  db.insert(series).values({ name: "Source" }).run();
  const [t] = db.select().from(series).where(eq(series.name, "Target")).all();
  const [s] = db.select().from(series).where(eq(series.name, "Source")).all();
  const [tf] = db.insert(follow).values({ targetType: "series", targetId: t.id, status: "paused" }).returning().all();
  const [sf] = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().all();
  db.insert(release).values({ followId: sf.id, title: "New Book", provider: "t", providerRef: "R1" }).run();

  mergeSeries(db, t.id, s.id);

  const follows = db.select().from(follow).all();
  expect(follows).toHaveLength(1);
  expect(follows[0].id).toBe(tf.id);
  expect(follows[0].status).toBe("paused");
  const releases = db.select().from(release).all();
  expect(releases).toHaveLength(1);
  expect(releases[0].followId).toBe(tf.id);
});

function mkWork(db: ReturnType<typeof createTestDb>, title: string, mediaType: "book" | "movie", seriesId: number) {
  const [w] = db.insert(work).values({ title, mediaType }).returning().all();
  db.insert(seriesWork).values({ seriesId, workId: w.id }).run();
  return w.id;
}

test("restampSeriesMediaTypes flips a series to its members' majority type", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Mission Impossible" }).returning().all();
  mkWork(db, "MI Fallout", "movie", s.id);
  mkWork(db, "MI Dead Reckoning", "movie", s.id);
  expect(restampSeriesMediaTypes(db)).toBe(1);
  expect(db.select().from(series).all()[0].mediaType).toBe("movie");
  expect(restampSeriesMediaTypes(db)).toBe(0);
});

test("restampSeriesMediaTypes leaves ties and empty series alone", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Mixed" }).returning().all();
  db.insert(series).values({ name: "Empty" }).run();
  mkWork(db, "The Book", "book", s.id);
  mkWork(db, "The Movie", "movie", s.id);
  expect(restampSeriesMediaTypes(db)).toBe(0);
  expect(db.select().from(series).all().map((x) => x.mediaType)).toEqual(["book", "book"]);
});

test("restampSeriesMediaTypes merges into an existing series on name collision", () => {
  const db = createTestDb();
  const [movieSeries] = db.insert(series).values({ name: "Dune", mediaType: "movie" }).returning().all();
  const [bookSeries] = db.insert(series).values({ name: "Dune", mediaType: "book" }).returning().all();
  const wReal = mkWork(db, "Dune Part One", "movie", movieSeries.id);
  const wStray = mkWork(db, "Dune Part Two", "movie", bookSeries.id);
  expect(restampSeriesMediaTypes(db)).toBe(1);
  const remaining = db.select().from(series).all();
  expect(remaining).toHaveLength(1);
  expect(remaining[0].id).toBe(movieSeries.id);
  const linked = db.select().from(seriesWork).where(eq(seriesWork.seriesId, movieSeries.id)).all()
    .map((l) => l.workId).sort();
  expect(linked).toEqual([wReal, wStray].sort());
});
