import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import { collectionStory, seriesMemberShown, creator, series, seriesWork, follow, followSuppression, release, work, workCreator, seriesMergeUndo } from "../app/db/schema";
import { addConsumptionEvent, ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { suppressSeriesSuggestion } from "../app/lib/follows.server";
import {
  addWorkToSeries,
  addWorksToSeries,
  createSeries,
  deleteSeries,
  listAllSeries,
  mergeDuplicateSeries,
  mergeSeries,
  pendingUndoForTarget,
  removeWorkFromSeries,
  restampSeriesMediaTypes,
  seriesNotContainingWork,
  seriesOtherThan,
  seriesProgress,
  setSeriesKind,
  setWorkPosition,
  undoLastMerge,
  worksMatchingSearch,
  worksNotInSeries,
} from "../app/lib/series.server";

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

test("seriesProgress treats an excluded work as neither last-read nor next-up", () => {
  const db = createTestDb();
  const mk = (n: number, title: string) =>
    ingestCandidate(db, {
      provider: "t", externalId: `EX${n}`, title, authors: ["A"], isbns: [],
      seriesName: "Excluded Test Series", seriesPosition: n,
    }).workId;
  const w1 = mk(1, "Book One");
  const w2 = mk(2, "Book Two Checked Out By Someone Else");
  const w3 = mk(3, "Book Three");
  upsertLibraryEntry(db, w1, { status: "read" });
  // Auto-imported as "read" by default, but the user never actually read it.
  upsertLibraryEntry(db, w2, { status: "excluded" });

  const [s] = db.select().from(series).where(eq(series.name, "Excluded Test Series")).all();
  const p = seriesProgress(db, s.id);
  expect(p.lastReadWorkId).toBe(w1);
  expect(p.nextUnreadWorkId).toBe(w3);
});

test("seriesProgress falls back to publication year (not title) when position is missing, so next-up is still correct", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "The Singing Hills Cycle" }).run();
  const [s] = db.select().from(series).where(eq(series.name, "The Singing Hills Cycle")).all();
  const mk = (title: string, year: number) => {
    const [w] = db.insert(work).values({ title, mediaType: "book", firstPublicationYear: year }).returning().all();
    db.insert(seriesWork).values({ seriesId: s.id, workId: w.id }).run();
    return w.id;
  };
  // Titles are deliberately out of chronological order alphabetically.
  const empress = mk("The Empress of Salt and Fortune", 2020);
  const tiger = mk("When the Tiger Came Down the Mountain", 2020);
  const riverlands = mk("Into the Riverlands", 2022);
  const mammoths = mk("Mammoths at the Gates", 2023);
  upsertLibraryEntry(db, empress, { status: "read" });
  upsertLibraryEntry(db, tiger, { status: "read" });
  upsertLibraryEntry(db, riverlands, { status: "read" });

  const p = seriesProgress(db, s.id);
  expect(p.works.map((w) => w.title)).toEqual([
    "The Empress of Salt and Fortune", "When the Tiger Came Down the Mountain",
    "Into the Riverlands", "Mammoths at the Gates",
  ]);
  expect(p.lastReadWorkId).toBe(riverlands);
  expect(p.nextUnreadWorkId).toBe(mammoths);
});

test("seriesProgress sorts explicitly-positioned works purely by position, unaffected by the year/title fallback", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Mixed Series" }).run();
  const [s] = db.select().from(series).where(eq(series.name, "Mixed Series")).all();
  const mkPositioned = (title: string, year: number, position: number) => {
    const [w] = db.insert(work).values({ title, mediaType: "book", firstPublicationYear: year }).returning().all();
    db.insert(seriesWork).values({ seriesId: s.id, workId: w.id, position }).run();
    return w.id;
  };
  const mkUnpositioned = (title: string, year: number) => {
    const [w] = db.insert(work).values({ title, mediaType: "book", firstPublicationYear: year }).returning().all();
    db.insert(seriesWork).values({ seriesId: s.id, workId: w.id }).run();
    return w.id;
  };
  // Position 1 has a later year than position 2, to prove position wins over year.
  mkPositioned("Book B (position 2, year 2000)", 2000, 2);
  mkPositioned("Book A (position 1, year 2010)", 2010, 1);
  // Unpositioned works sort after all positioned ones, by year.
  mkUnpositioned("Unpositioned Later (2022)", 2022);
  mkUnpositioned("Unpositioned Earlier (2015)", 2015);

  const p = seriesProgress(db, s.id);
  expect(p.works.map((w) => w.title)).toEqual([
    "Book A (position 1, year 2010)",
    "Book B (position 2, year 2000)",
    "Unpositioned Earlier (2015)",
    "Unpositioned Later (2022)",
  ]);
});

test("setWorkPosition sets and clears a work's position within a series", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A" }).run();
  const [s] = db.select().from(series).where(eq(series.name, "A")).all();
  const workId = mkWork(db, "Book One", "book", s.id);

  setWorkPosition(db, s.id, workId, 2.5);
  expect(db.select().from(seriesWork).all()[0].position).toBe(2.5);

  setWorkPosition(db, s.id, workId, null);
  expect(db.select().from(seriesWork).all()[0].position).toBeNull();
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
  const [tf] = db.insert(follow).values({ targetType: "series", targetId: t.id, status: "archived" }).returning().all();
  const [sf] = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().all();
  db.insert(release).values({ followId: sf.id, title: "New Book", provider: "t", providerRef: "R1" }).run();

  mergeSeries(db, t.id, s.id);

  const follows = db.select().from(follow).all();
  expect(follows).toHaveLength(1);
  expect(follows[0].id).toBe(tf.id);
  expect(follows[0].status).toBe("archived");
  const releases = db.select().from(release).all();
  expect(releases).toHaveLength(1);
  expect(releases[0].followId).toBe(tf.id);
});

test("mergeSeries drops a redundant source release when the target already holds one for the same book", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Collide Target" }).run();
  db.insert(series).values({ name: "Collide Source" }).run();
  const [t] = db.select().from(series).where(eq(series.name, "Collide Target")).all();
  const [s] = db.select().from(series).where(eq(series.name, "Collide Source")).all();
  const [tf] = db.insert(follow).values({ targetType: "series", targetId: t.id }).returning().all();
  const [sf] = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().all();
  const [targetRelease] = db.insert(release)
    .values({ followId: tf.id, title: "Shared Book (target copy)", provider: "t", providerRef: "SAME" }).returning().all();
  db.insert(release).values({ followId: sf.id, title: "Shared Book (source copy)", provider: "t", providerRef: "SAME" }).run();

  mergeSeries(db, t.id, s.id);

  const releases = db.select().from(release).all();
  expect(releases).toHaveLength(1);
  expect(releases[0].id).toBe(targetRelease.id);
  expect(releases[0].followId).toBe(tf.id);

  const [snap] = db.select().from(seriesMergeUndo).all();
  expect(snap.movedReleaseIds).toBeNull();
});

test("mergeSeries drops a redundant source release that collides on match_key despite a different provider", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "MK Target" }).run();
  db.insert(series).values({ name: "MK Source" }).run();
  const [t] = db.select().from(series).where(eq(series.name, "MK Target")).all();
  const [s] = db.select().from(series).where(eq(series.name, "MK Source")).all();
  const [tf] = db.insert(follow).values({ targetType: "series", targetId: t.id }).returning().all();
  const [sf] = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().all();
  // Same book (same match_key), seen through two different providers. The old
  // (provider, providerRef) collision check would miss this pair entirely and try to
  // repoint the source row straight into a UNIQUE-constraint collision on (follow_id,
  // match_key).
  const [targetRelease] = db.insert(release)
    .values({ followId: tf.id, title: "Shared Book", provider: "openlibrary", providerRef: "OL-1", matchKey: "shared book|author" })
    .returning().all();
  db.insert(release).values({ followId: sf.id, title: "Shared Book", provider: "googlebooks", providerRef: "GB-1", matchKey: "shared book|author" }).run();

  mergeSeries(db, t.id, s.id);

  const releases = db.select().from(release).all();
  expect(releases).toHaveLength(1);
  expect(releases[0].id).toBe(targetRelease.id);
  expect(releases[0].followId).toBe(tf.id);

  const [snap] = db.select().from(seriesMergeUndo).all();
  expect(snap.movedReleaseIds).toBeNull();
});

function attachAuthor(db: ReturnType<typeof createTestDb>, workId: number, name: string) {
  db.insert(creator).values({ name }).onConflictDoNothing().run();
  const [c] = db.select().from(creator).where(eq(creator.name, name)).all();
  db.insert(workCreator).values({ workId, creatorId: c.id }).onConflictDoNothing().run();
}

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

test("mergeSeries snapshots moved works and a repointed follow", () => {
  const db = createTestDb();
  const mk = (ext: string, title: string, seriesName: string, pos?: number) =>
    ingestCandidate(db, {
      provider: "t", externalId: ext, title, authors: [], isbns: [],
      seriesName, ...(pos !== undefined ? { seriesPosition: pos } : {}),
    }).workId;
  const w1 = mk("SN1", "Book A", "Snap Source", 1);
  const [target] = db.insert(series).values({ name: "Snap Target" }).returning().all();
  const [source] = db.select().from(series).where(eq(series.name, "Snap Source")).all();
  const [sf] = db.insert(follow).values({ targetType: "series", targetId: source.id }).returning().all();

  mergeSeries(db, target.id, source.id);

  const [snap] = db.select().from(seriesMergeUndo).all();
  expect(snap.sourceName).toBe("Snap Source");
  expect(snap.targetSeriesId).toBe(target.id);
  expect(JSON.parse(snap.movedWorkIds)).toEqual([{ workId: w1, position: 1, kind: null, wasOnTargetBefore: false }]);
  expect(snap.repointedFollowId).toBe(sf.id);
  expect(snap.deletedFollowStatus).toBeNull();
});

test("mergeSeries snapshots a deleted follow's moved releases", () => {
  const db = createTestDb();
  const [target] = db.insert(series).values({ name: "Snap Target 2" }).returning().all();
  const [source] = db.insert(series).values({ name: "Snap Source 2" }).returning().all();
  db.insert(follow).values({ targetType: "series", targetId: target.id }).run();
  const [sf] = db.insert(follow)
    .values({ targetType: "series", targetId: source.id, status: "archived", lastCheckedAt: "2026-01-01T00:00:00.000Z" })
    .returning().all();
  const [r1] = db.insert(release).values({ followId: sf.id, title: "R1", provider: "p", providerRef: "ref1" }).returning().all();

  mergeSeries(db, target.id, source.id);

  const [snap] = db.select().from(seriesMergeUndo).all();
  expect(snap.repointedFollowId).toBeNull();
  expect(snap.deletedFollowStatus).toBe("archived");
  expect(snap.deletedFollowLastCheckedAt).toBe("2026-01-01T00:00:00.000Z");
  expect(JSON.parse(snap.movedReleaseIds!)).toEqual([r1.id]);
});

test("mergeSeries snapshot has null follow fields when source has no follow", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "No Follow Target" }).run();
  db.insert(series).values({ name: "No Follow Source" }).run();
  const [target] = db.select().from(series).where(eq(series.name, "No Follow Target")).all();
  const [source] = db.select().from(series).where(eq(series.name, "No Follow Source")).all();

  mergeSeries(db, target.id, source.id);

  const [snap] = db.select().from(seriesMergeUndo).all();
  expect(snap.repointedFollowId).toBeNull();
  expect(snap.deletedFollowStatus).toBeNull();
  expect(snap.movedReleaseIds).toBeNull();
});

test("a second merge overwrites the first merge's snapshot", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A" }).run();
  db.insert(series).values({ name: "B" }).run();
  db.insert(series).values({ name: "C" }).run();
  const [a] = db.select().from(series).where(eq(series.name, "A")).all();
  const [b] = db.select().from(series).where(eq(series.name, "B")).all();
  const [c] = db.select().from(series).where(eq(series.name, "C")).all();

  mergeSeries(db, a.id, b.id);
  mergeSeries(db, a.id, c.id);

  const snaps = db.select().from(seriesMergeUndo).all();
  expect(snaps).toHaveLength(1);
  expect(snaps[0].sourceName).toBe("C");
});

test("undoLastMerge restores works and a repointed follow", () => {
  const db = createTestDb();
  const w1 = ingestCandidate(db, {
    provider: "t", externalId: "UN1", title: "Undo Book", authors: [], isbns: [],
    seriesName: "Undo Source", seriesPosition: 1,
  }).workId;
  const [target] = db.insert(series).values({ name: "Undo Target" }).returning().all();
  const [source] = db.select().from(series).where(eq(series.name, "Undo Source")).all();
  const [sf] = db.insert(follow).values({ targetType: "series", targetId: source.id }).returning().all();

  mergeSeries(db, target.id, source.id);
  expect(pendingUndoForTarget(db, target.id)).toBe("Undo Source");

  const newSourceId = undoLastMerge(db);

  const names = db.select().from(series).all().map((s) => s.name).sort();
  expect(names).toEqual(["Undo Source", "Undo Target"]);
  const links = db.select().from(seriesWork).where(eq(seriesWork.seriesId, newSourceId)).all();
  expect(links).toEqual([expect.objectContaining({ workId: w1, position: 1 })]);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, target.id)).all()).toHaveLength(0);
  const [restoredFollow] = db.select().from(follow).where(eq(follow.id, sf.id)).all();
  expect(restoredFollow.targetId).toBe(newSourceId);
  expect(pendingUndoForTarget(db, target.id)).toBeNull();
});

test("undoLastMerge preserves target's pre-existing link to a work that overlapped both series", () => {
  const db = createTestDb();
  const w1 = ingestCandidate(db, {
    provider: "t", externalId: "OV1", title: "Overlap Book", authors: [], isbns: [],
    seriesName: "Overlap Source", seriesPosition: 5,
  }).workId;
  const [target] = db.insert(series).values({ name: "Overlap Target" }).returning().all();
  const [source] = db.select().from(series).where(eq(series.name, "Overlap Source")).all();
  db.insert(seriesWork).values({ seriesId: target.id, workId: w1, position: 9 }).run();

  mergeSeries(db, target.id, source.id);
  const newSourceId = undoLastMerge(db);

  const targetLinks = db.select().from(seriesWork).where(eq(seriesWork.seriesId, target.id)).all();
  expect(targetLinks).toEqual([expect.objectContaining({ workId: w1, position: 9 })]);
  const sourceLinks = db.select().from(seriesWork).where(eq(seriesWork.seriesId, newSourceId)).all();
  expect(sourceLinks).toEqual([expect.objectContaining({ workId: w1, position: 5 })]);
});

test("undoLastMerge restores a deleted follow and its releases", () => {
  const db = createTestDb();
  const [target] = db.insert(series).values({ name: "Undo Target 2" }).returning().all();
  const [source] = db.insert(series).values({ name: "Undo Source 2" }).returning().all();
  db.insert(follow).values({ targetType: "series", targetId: target.id }).run();
  const [sf] = db.insert(follow)
    .values({ targetType: "series", targetId: source.id, status: "archived" }).returning().all();
  const [r1] = db.insert(release).values({ followId: sf.id, title: "R", provider: "p", providerRef: "ref2" }).returning().all();

  mergeSeries(db, target.id, source.id);
  const newSourceId = undoLastMerge(db);

  const restoredFollows = db.select().from(follow).where(eq(follow.targetId, newSourceId)).all();
  expect(restoredFollows).toHaveLength(1);
  expect(restoredFollows[0].status).toBe("archived");
  const [restoredRelease] = db.select().from(release).where(eq(release.id, r1.id)).all();
  expect(restoredRelease.followId).toBe(restoredFollows[0].id);
});

test("undoLastMerge restores a series with no follow, no follow recreated", () => {
  const db = createTestDb();
  const w1 = ingestCandidate(db, {
    provider: "t", externalId: "UN3", title: "No Follow Book", authors: [], isbns: [],
    seriesName: "No Follow Undo Source", seriesPosition: 1,
  }).workId;
  const [target] = db.insert(series).values({ name: "No Follow Undo Target" }).returning().all();
  const [source] = db.select().from(series).where(eq(series.name, "No Follow Undo Source")).all();

  mergeSeries(db, target.id, source.id);
  const newSourceId = undoLastMerge(db);

  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, newSourceId)).all())
    .toEqual([expect.objectContaining({ workId: w1 })]);
  expect(db.select().from(follow).all()).toHaveLength(0);
});

test("undoLastMerge throws when there is nothing to undo", () => {
  const db = createTestDb();
  expect(() => undoLastMerge(db)).toThrow("nothing to undo");
});

test("undoLastMerge throws when the target series has since changed", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A" }).run();
  db.insert(series).values({ name: "B" }).run();
  const [a] = db.select().from(series).where(eq(series.name, "A")).all();
  const [b] = db.select().from(series).where(eq(series.name, "B")).all();

  mergeSeries(db, a.id, b.id);
  db.$client.pragma("foreign_keys = OFF");
  db.delete(series).where(eq(series.id, a.id)).run();
  db.$client.pragma("foreign_keys = ON");

  expect(() => undoLastMerge(db)).toThrow("target series has since changed, can't undo");
});

test("listAllSeries sorts, searches, and reports work count and follow status", () => {
  const db = createTestDb();
  const mk = (ext: string, title: string, seriesName: string) =>
    ingestCandidate(db, { provider: "t", externalId: ext, title, authors: [], isbns: [], seriesName });
  mk("LS1", "Book 1", "Alpha Series");
  mk("LS2", "Book 2", "Alpha Series");
  mk("LS3", "Book 3", "Beta Series");
  const [alpha] = db.select().from(series).where(eq(series.name, "Alpha Series")).all();
  db.insert(follow).values({ targetType: "series", targetId: alpha.id, status: "active" }).run();

  const all = listAllSeries(db);
  expect(all.map((r) => r.name)).toEqual(["Alpha Series", "Beta Series"]);
  const alphaRow = all.find((r) => r.name === "Alpha Series")!;
  expect(alphaRow.workCount).toBe(2);
  expect(alphaRow.followStatus).toBe("active");
  expect(all.find((r) => r.name === "Beta Series")!.followStatus).toBeNull();

  expect(listAllSeries(db, { q: "beta" }).map((r) => r.name)).toEqual(["Beta Series"]);
  expect(listAllSeries(db, { sort: "workCount", dir: "desc" }).map((r) => r.name)).toEqual(["Alpha Series", "Beta Series"]);
});

test("pendingUndoForTarget only matches the actual target series", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A" }).run();
  db.insert(series).values({ name: "B" }).run();
  db.insert(series).values({ name: "C" }).run();
  const [a] = db.select().from(series).where(eq(series.name, "A")).all();
  const [b] = db.select().from(series).where(eq(series.name, "B")).all();
  const [c] = db.select().from(series).where(eq(series.name, "C")).all();
  mergeSeries(db, a.id, b.id);
  expect(pendingUndoForTarget(db, a.id)).toBe("B");
  expect(pendingUndoForTarget(db, c.id)).toBeNull();
});

test("seriesProgress reports the series mediaType and each work's coverUrl", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "CV1", title: "Covered", authors: [],
    isbns: ["9780000000002"], coverUrl: "https://covers.example/cv.jpg",
    seriesName: "Cover Series", seriesPosition: 1,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "CV2", title: "Coverless", authors: [], isbns: [],
    seriesName: "Cover Series", seriesPosition: 2,
  });
  const [s] = db.select().from(series).where(eq(series.name, "Cover Series")).all();
  const p = seriesProgress(db, s.id);
  expect(p.mediaType).toBe("book");
  expect(p.works.find((w) => w.title === "Covered")!.coverUrl).toBe("https://covers.example/cv.jpg");
  expect(p.works.find((w) => w.title === "Coverless")!.coverUrl).toBeNull();
});

test("removeWorkFromSeries drops the link but keeps the work and the series", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A Bantam Spectra" }).run();
  const [s] = db.select().from(series).where(eq(series.name, "A Bantam Spectra")).all();
  const workId = mkWork(db, "Some Book", "book", s.id);

  removeWorkFromSeries(db, s.id, workId);

  expect(db.select().from(seriesWork).all()).toHaveLength(0);
  expect(db.select().from(work).where(eq(work.id, workId)).all()).toHaveLength(1);
  expect(db.select().from(series).where(eq(series.id, s.id)).all()).toHaveLength(1);
});

test("removeWorkFromSeries on a link that doesn't exist is a no-op, not an error", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A" }).run();
  const [s] = db.select().from(series).where(eq(series.name, "A")).all();
  const [w] = db.insert(work).values({ title: "Unlinked" }).returning().all();
  expect(() => removeWorkFromSeries(db, s.id, w.id)).not.toThrow();
});

test("addWorkToSeries links a work that wasn't previously in the series", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Dune Chronicles" }).run();
  const [s] = db.select().from(series).where(eq(series.name, "Dune Chronicles")).all();
  const [w] = db.insert(work).values({ title: "Dune Messiah" }).returning().all();

  addWorkToSeries(db, s.id, w.id, 2);

  const links = db.select().from(seriesWork).all();
  expect(links).toHaveLength(1);
  expect(links[0]).toMatchObject({ seriesId: s.id, workId: w.id, position: 2 });
});

test("addWorkToSeries is idempotent when the work is already linked", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A" }).run();
  const [s] = db.select().from(series).where(eq(series.name, "A")).all();
  const workId = mkWork(db, "Already Linked", "book", s.id);
  expect(() => addWorkToSeries(db, s.id, workId, 5)).not.toThrow();
  expect(db.select().from(seriesWork).all()).toHaveLength(1);
});

test("worksNotInSeries excludes works already linked and works of a different media type", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Book Series", mediaType: "book" }).run();
  const [s] = db.select().from(series).where(eq(series.name, "Book Series")).all();
  const linked = mkWork(db, "Already In Series", "book", s.id);
  const [candidate] = db.insert(work).values({ title: "Candidate Book", mediaType: "book" }).returning().all();
  const [wrongType] = db.insert(work).values({ title: "A Movie", mediaType: "movie" }).returning().all();
  attachAuthor(db, linked, "Shared Author");
  attachAuthor(db, candidate.id, "Shared Author");
  attachAuthor(db, wrongType.id, "Shared Author");

  const rows = worksNotInSeries(db, s.id, "Shared");
  const ids = rows.map((r) => r.id);
  expect(ids).toContain(candidate.id);
  expect(ids).not.toContain(linked);
  expect(ids).not.toContain(wrongType.id);
});

test("seriesNotContainingWork excludes series the work is already in and series of a different media type", () => {
  const db = createTestDb();
  const [w] = db.insert(work).values({ title: "Loose Book", mediaType: "book" }).returning().all();
  db.insert(series).values({ name: "Already Linked", mediaType: "book" }).run();
  const [linkedSeries] = db.select().from(series).where(eq(series.name, "Already Linked")).all();
  db.insert(seriesWork).values({ seriesId: linkedSeries.id, workId: w.id }).run();
  db.insert(series).values({ name: "Candidate Series", mediaType: "book" }).run();
  const [candidateSeries] = db.select().from(series).where(eq(series.name, "Candidate Series")).all();
  db.insert(series).values({ name: "Wrong Type Series", mediaType: "movie" }).run();
  const [wrongTypeSeries] = db.select().from(series).where(eq(series.name, "Wrong Type Series")).all();

  const rows = seriesNotContainingWork(db, w.id, "book");
  const ids = rows.map((r) => r.id);
  expect(ids).toContain(candidateSeries.id);
  expect(ids).not.toContain(linkedSeries.id);
  expect(ids).not.toContain(wrongTypeSeries.id);
});

test("deleteSeries removes the series and its links but leaves the works untouched", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A Bantam Spectra" }).run();
  const [s] = db.select().from(series).where(eq(series.name, "A Bantam Spectra")).all();
  const w1 = mkWork(db, "Book One", "book", s.id);
  const w2 = mkWork(db, "Book Two", "book", s.id);

  deleteSeries(db, s.id);

  expect(db.select().from(series).where(eq(series.id, s.id)).all()).toHaveLength(0);
  expect(db.select().from(seriesWork).all()).toHaveLength(0);
  expect(db.select().from(work).where(eq(work.id, w1)).all()).toHaveLength(1);
  expect(db.select().from(work).where(eq(work.id, w2)).all()).toHaveLength(1);
});

test("deleteSeries also removes the series' follow and any releases tied to it", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Doomed Series" }).run();
  const [s] = db.select().from(series).where(eq(series.name, "Doomed Series")).all();
  const [f] = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().all();
  db.insert(release).values({ followId: f.id, title: "New Book", provider: "t", providerRef: "R1" }).run();

  deleteSeries(db, s.id);

  expect(db.select().from(follow).all()).toHaveLength(0);
  expect(db.select().from(release).all()).toHaveLength(0);
});

test("deleteSeries removes the series' suggestion suppression and leaves others alone", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Doomed Series" }).run();
  db.insert(series).values({ name: "Other Series" }).run();
  const [doomed] = db.select().from(series).where(eq(series.name, "Doomed Series")).all();
  const [other] = db.select().from(series).where(eq(series.name, "Other Series")).all();
  suppressSeriesSuggestion(db, doomed.id);
  suppressSeriesSuggestion(db, other.id);

  deleteSeries(db, doomed.id);

  expect(db.select().from(followSuppression).all().map((r) => r.targetId)).toEqual([other.id]);
});

test("mergeSeries removes the absorbed series' suppression without silencing the target", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Target Series" }).run();
  db.insert(series).values({ name: "Source Series" }).run();
  const [target] = db.select().from(series).where(eq(series.name, "Target Series")).all();
  const [source] = db.select().from(series).where(eq(series.name, "Source Series")).all();
  suppressSeriesSuggestion(db, source.id);

  mergeSeries(db, target.id, source.id);

  // The source series no longer exists, and the user never dismissed the target.
  expect(db.select().from(followSuppression).all()).toHaveLength(0);
});

test("deleteSeries rejects an unknown series id", () => {
  const db = createTestDb();
  expect(() => deleteSeries(db, 999999)).toThrow();
});

test("deleteSeries does not disturb an unrelated series' follow", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Doomed" }).run();
  db.insert(series).values({ name: "Safe" }).run();
  const [doomed] = db.select().from(series).where(eq(series.name, "Doomed")).all();
  const [safe] = db.select().from(series).where(eq(series.name, "Safe")).all();
  db.insert(follow).values({ targetType: "series", targetId: safe.id }).run();

  deleteSeries(db, doomed.id);

  const follows = db.select().from(follow).all();
  expect(follows).toHaveLength(1);
  expect(follows[0].targetId).toBe(safe.id);
});

test("deleteSeries on a series that is a pending merge-undo target clears the stale undo instead of failing", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Target" }).run();
  db.insert(series).values({ name: "Source" }).run();
  const [t] = db.select().from(series).where(eq(series.name, "Target")).all();
  const [s] = db.select().from(series).where(eq(series.name, "Source")).all();
  mergeSeries(db, t.id, s.id);
  expect(pendingUndoForTarget(db, t.id)).toBe("Source");

  expect(() => deleteSeries(db, t.id)).not.toThrow();

  expect(db.select().from(series).where(eq(series.id, t.id)).all()).toHaveLength(0);
  expect(pendingUndoForTarget(db, t.id)).toBeNull();
});

test("createSeries inserts a new series and reports created", () => {
  const db = createTestDb();
  const { seriesId, created } = createSeries(db, { name: "Dungeon Crawler Carl", mediaType: "book" });
  expect(created).toBe(true);
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  expect(s.name).toBe("Dungeon Crawler Carl");
  expect(s.mediaType).toBe("book");
});

test("createSeries reuses an existing series matching on the normalized name", () => {
  const db = createTestDb();
  const first = createSeries(db, { name: "Dungeon Crawler Carl", mediaType: "book" });
  const second = createSeries(db, { name: "The Dungeon Crawler Carl!", mediaType: "book" });
  expect(second.created).toBe(false);
  expect(second.seriesId).toBe(first.seriesId);
  expect(db.select().from(series).all()).toHaveLength(1);
});

test("createSeries keeps the same name under a different media type distinct", () => {
  const db = createTestDb();
  const book = createSeries(db, { name: "Dungeon Crawler Carl", mediaType: "book" });
  const tv = createSeries(db, { name: "Dungeon Crawler Carl", mediaType: "tv" });
  expect(tv.created).toBe(true);
  expect(tv.seriesId).not.toBe(book.seriesId);
});

test("worksMatchingSearch matches authors case-insensitively by substring", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "DCC1", title: "Dungeon Crawler Carl",
    authors: ["Matt Dinniman"], isbns: [], firstPublicationYear: 2020,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "DCC2", title: "Carl's Doomsday Scenario",
    authors: ["Matt Dinniman"], isbns: [], firstPublicationYear: 2021,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "OTHER", title: "Unrelated Book",
    authors: ["Someone Else"], isbns: [], firstPublicationYear: 1999,
  });

  const rows = worksMatchingSearch(db, "dinniman", "book");
  expect(rows.map((r) => r.title)).toEqual(["Dungeon Crawler Carl", "Carl's Doomsday Scenario"]);
  expect(rows[0].authorName).toBe("Matt Dinniman");
  expect(rows[0].firstPublicationYear).toBe(2020);
});

test("worksMatchingSearch returns nothing for a blank query", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "BLANK1", title: "Some Book", authors: ["An Author"], isbns: [],
  });
  expect(worksMatchingSearch(db, "", "book")).toEqual([]);
  expect(worksMatchingSearch(db, "   ", "book")).toEqual([]);
});

test("worksMatchingSearch scopes results to the given media type", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "MT1", title: "A Book", authors: ["Same Person"], isbns: [], mediaType: "book",
  });
  ingestCandidate(db, {
    provider: "t", externalId: "MT2", title: "A Movie", authors: ["Same Person"], isbns: [], mediaType: "movie",
  });
  expect(worksMatchingSearch(db, "Same Person", "book").map((r) => r.title)).toEqual(["A Book"]);
  expect(worksMatchingSearch(db, "Same Person", "movie").map((r) => r.title)).toEqual(["A Movie"]);
});

test("worksMatchingSearch sorts works with no publication year last", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "Y0", title: "Undated Book", authors: ["Yearless Author"], isbns: [],
  });
  ingestCandidate(db, {
    provider: "t", externalId: "Y2", title: "Second Book",
    authors: ["Yearless Author"], isbns: [], firstPublicationYear: 2005,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "Y1", title: "First Book",
    authors: ["Yearless Author"], isbns: [], firstPublicationYear: 2001,
  });
  expect(worksMatchingSearch(db, "Yearless", "book").map((r) => r.title))
    .toEqual(["First Book", "Second Book", "Undated Book"]);
});

test("listAllSeries treats LIKE wildcards in the query as literal characters", () => {
  const db = createTestDb();
  const mk = (ext: string, title: string, seriesName: string) =>
    ingestCandidate(db, { provider: "t", externalId: ext, title, authors: [], isbns: [], seriesName });
  mk("WC1", "Book 1", "100% Adventure");
  mk("WC2", "Book 2", "Plain Series");
  mk("WC3", "Book 3", "Under_score Series");

  mk("WC4", "Book 4", "Back\\slash Series");

  expect(listAllSeries(db, { q: "%" }).map((r) => r.name)).toEqual(["100% Adventure"]);
  expect(listAllSeries(db, { q: "_" }).map((r) => r.name)).toEqual(["Under_score Series"]);
  expect(listAllSeries(db, { q: "\\" }).map((r) => r.name)).toEqual(["Back\\slash Series"]);
  expect(listAllSeries(db, { q: "Plain" }).map((r) => r.name)).toEqual(["Plain Series"]);
});

test("worksMatchingSearch treats LIKE wildcards in the query as literal characters", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "AWC1", title: "Wildcard Book",
    authors: ["Ann Percent"], isbns: [],
  });
  ingestCandidate(db, {
    provider: "t", externalId: "AWC2", title: "Literal Book",
    authors: ["A_B Writer"], isbns: [],
  });

  ingestCandidate(db, {
    provider: "t", externalId: "AWC3", title: "Backslash Book",
    authors: ["C\\D Author"], isbns: [],
  });

  expect(worksMatchingSearch(db, "%", "book")).toEqual([]);
  expect(worksMatchingSearch(db, "_", "book").map((r) => r.title)).toEqual(["Literal Book"]);
  expect(worksMatchingSearch(db, "\\", "book").map((r) => r.title)).toEqual(["Backslash Book"]);
  expect(worksMatchingSearch(db, "Percent", "book").map((r) => r.title)).toEqual(["Wildcard Book"]);
});

test("listAllSeries filters by follow status, including unfollowed", () => {
  const db = createTestDb();
  const mk = (ext: string, title: string, seriesName: string) =>
    ingestCandidate(db, { provider: "t", externalId: ext, title, authors: [], isbns: [], seriesName });
  mk("FF1", "Book 1", "Followed Active");
  mk("FF2", "Book 2", "Followed Archived");
  mk("FF3", "Book 3", "Not Followed");
  const byName = (n: string) => db.select().from(series).where(eq(series.name, n)).all()[0];
  db.insert(follow).values({ targetType: "series", targetId: byName("Followed Active").id, status: "active" }).run();
  db.insert(follow).values({ targetType: "series", targetId: byName("Followed Archived").id, status: "archived" }).run();

  expect(listAllSeries(db, { followStatus: "active" }).map((r) => r.name)).toEqual(["Followed Active"]);
  expect(listAllSeries(db, { followStatus: "archived" }).map((r) => r.name)).toEqual(["Followed Archived"]);
  expect(listAllSeries(db, { followStatus: "none" }).map((r) => r.name)).toEqual(["Not Followed"]);
  expect(listAllSeries(db).map((r) => r.name)).toHaveLength(3);
});

test("listAllSeries sorts by follow status, unfollowed last", () => {
  const db = createTestDb();
  const mk = (ext: string, title: string, seriesName: string) =>
    ingestCandidate(db, { provider: "t", externalId: ext, title, authors: [], isbns: [], seriesName });
  mk("FS1", "Book 1", "Zeta Archived");
  mk("FS2", "Book 2", "Yankee Unfollowed");
  mk("FS3", "Book 3", "Xray Active");
  mk("FS4", "Book 4", "Whiskey Archived");
  const byName = (n: string) => db.select().from(series).where(eq(series.name, n)).all()[0];
  db.insert(follow).values({ targetType: "series", targetId: byName("Zeta Archived").id, status: "archived" }).run();
  db.insert(follow).values({ targetType: "series", targetId: byName("Xray Active").id, status: "active" }).run();
  db.insert(follow).values({ targetType: "series", targetId: byName("Whiskey Archived").id, status: "archived" }).run();

  expect(listAllSeries(db, { sort: "followStatus" }).map((r) => r.name))
    .toEqual(["Xray Active", "Whiskey Archived", "Zeta Archived", "Yankee Unfollowed"]);
  expect(listAllSeries(db, { sort: "followStatus", dir: "desc" }).map((r) => r.name))
    .toEqual(["Yankee Unfollowed", "Whiskey Archived", "Zeta Archived", "Xray Active"]);
});

test("listAllSeries combines a wildcard-containing search with a follow filter", () => {
  const db = createTestDb();
  const mk = (ext: string, title: string, seriesName: string) =>
    ingestCandidate(db, { provider: "t", externalId: ext, title, authors: [], isbns: [], seriesName });
  mk("CF1", "Book 1", "50% Off");
  mk("CF2", "Book 2", "50% More");
  const byName = (n: string) => db.select().from(series).where(eq(series.name, n)).all()[0];
  db.insert(follow).values({ targetType: "series", targetId: byName("50% Off").id, status: "active" }).run();

  expect(listAllSeries(db, { q: "50%", followStatus: "active" }).map((r) => r.name)).toEqual(["50% Off"]);
  expect(listAllSeries(db, { q: "50%", followStatus: "none" }).map((r) => r.name)).toEqual(["50% More"]);
});

test("worksNotInSeries returns nothing until an author is searched", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Empty Query Series", mediaType: "book" }).returning().all();
  const [w] = db.insert(work).values({ title: "Findable Book", mediaType: "book" }).returning().all();
  attachAuthor(db, w.id, "Findable Author");

  expect(worksNotInSeries(db, s.id, "")).toEqual([]);
  expect(worksNotInSeries(db, s.id, "   ")).toEqual([]);
  expect(worksNotInSeries(db, s.id, "Findable").map((r) => r.title)).toEqual(["Findable Book"]);
});

test("worksNotInSeries returns the author and year needed to tell candidates apart", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Detail Series", mediaType: "book" }).returning().all();
  const [w] = db.insert(work).values({ title: "Detailed Book", mediaType: "book", firstPublicationYear: 1999 })
    .returning().all();
  attachAuthor(db, w.id, "Detail Author");

  const [row] = worksNotInSeries(db, s.id, "Detail Author");
  expect(row).toEqual({ id: w.id, title: "Detailed Book", firstPublicationYear: 1999, authorName: "Detail Author" });
});

test("worksNotInSeries treats LIKE wildcards in the author query literally", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Wildcard Pick Series", mediaType: "book" }).returning().all();
  const [w] = db.insert(work).values({ title: "Some Book", mediaType: "book" }).returning().all();
  attachAuthor(db, w.id, "Plain Author");

  expect(worksNotInSeries(db, s.id, "%")).toEqual([]);
  expect(worksNotInSeries(db, s.id, "_")).toEqual([]);
});

test("seriesNotContainingWork narrows by name search but lists everything when blank", () => {
  const db = createTestDb();
  const [w] = db.insert(work).values({ title: "Loose Book 2", mediaType: "book" }).returning().all();
  db.insert(series).values({ name: "Dresden Files", mediaType: "book" }).run();
  db.insert(series).values({ name: "Discworld", mediaType: "book" }).run();
  db.insert(series).values({ name: "100% Literal", mediaType: "book" }).run();

  expect(seriesNotContainingWork(db, w.id, "book").map((r) => r.name))
    .toEqual(["100% Literal", "Discworld", "Dresden Files"]);
  expect(seriesNotContainingWork(db, w.id, "book", "dresden").map((r) => r.name)).toEqual(["Dresden Files"]);
  expect(seriesNotContainingWork(db, w.id, "book", "%").map((r) => r.name)).toEqual(["100% Literal"]);
});

test("seriesOtherThan excludes the given series and narrows by name search", () => {
  const db = createTestDb();
  const [self] = db.insert(series).values({ name: "Self Series", mediaType: "book" }).returning().all();
  db.insert(series).values({ name: "Other Alpha", mediaType: "book" }).run();
  db.insert(series).values({ name: "Other Beta", mediaType: "book" }).run();
  db.insert(series).values({ name: "50% Other", mediaType: "book" }).run();

  expect(seriesOtherThan(db, self.id).map((r) => r.name)).toEqual(["50% Other", "Other Alpha", "Other Beta"]);
  expect(seriesOtherThan(db, self.id, "alpha").map((r) => r.name)).toEqual(["Other Alpha"]);
  expect(seriesOtherThan(db, self.id, "%").map((r) => r.name)).toEqual(["50% Other"]);
  expect(seriesOtherThan(db, self.id, "Self")).toEqual([]);
});

test("worksMatchingSearch finds works by title, including works with no author at all", () => {
  const db = createTestDb();
  const [orphan] = db.insert(work).values({ title: "Transmetropolitan", mediaType: "book" }).returning().all();
  ingestCandidate(db, {
    provider: "t", externalId: "TM1", title: "Something Else", authors: ["Warren Ellis"], isbns: [],
  });

  const byTitle = worksMatchingSearch(db, "Transmetro", "book");
  expect(byTitle.map((r) => r.id)).toEqual([orphan.id]);
  expect(byTitle[0].authorName).toBeNull();

  expect(worksMatchingSearch(db, "Ellis", "book").map((r) => r.title)).toEqual(["Something Else"]);
});

test("worksNotInSeries finds works by title, including works with no author at all", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Orphan Host Series", mediaType: "book" }).returning().all();
  const [orphan] = db.insert(work).values({ title: "Hellboy", mediaType: "book" }).returning().all();
  const [linked] = db.insert(work).values({ title: "Hellboy Two", mediaType: "book" }).returning().all();
  db.insert(seriesWork).values({ seriesId: s.id, workId: linked.id }).run();

  const rows = worksNotInSeries(db, s.id, "Hellboy");
  expect(rows.map((r) => r.id)).toEqual([orphan.id]);
  expect(rows[0].authorName).toBeNull();
});

test("worksMatchingSearch reports the matched author when a work has several", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "MA1", title: "Co-written Book",
    authors: ["Aaron First", "Zoe Second"], isbns: [],
  });
  expect(worksMatchingSearch(db, "Zoe", "book")[0].authorName).toBe("Zoe Second");
  expect(worksMatchingSearch(db, "Aaron", "book")[0].authorName).toBe("Aaron First");
});

test("addWorksToSeries links every work in one call", () => {
  const db = createTestDb();
  const { seriesId } = createSeries(db, { name: "Batch Series", mediaType: "book" });
  const ids = ["Alpha", "Beta", "Gamma"].map(
    (title) => db.insert(work).values({ title, mediaType: "book" }).returning().all()[0].id,
  );

  addWorksToSeries(db, seriesId, ids);

  const linked = db.select().from(seriesWork).where(eq(seriesWork.seriesId, seriesId)).all();
  expect(linked.map((r) => r.workId).sort()).toEqual([...ids].sort());
  expect(linked.every((r) => r.position === null)).toBe(true);
});

test("addWorksToSeries is a no-op for a work already in the series", () => {
  const db = createTestDb();
  const { seriesId } = createSeries(db, { name: "Rebatch Series", mediaType: "book" });
  const [w] = db.insert(work).values({ title: "Already Here", mediaType: "book" }).returning().all();
  addWorkToSeries(db, seriesId, w.id, 3);

  addWorksToSeries(db, seriesId, [w.id]);

  const linked = db.select().from(seriesWork).where(eq(seriesWork.seriesId, seriesId)).all();
  expect(linked).toHaveLength(1);
  expect(linked[0].position).toBe(3);
});

test("addWorksToSeries writes nothing when one id is not a real work", () => {
  const db = createTestDb();
  const { seriesId } = createSeries(db, { name: "Partial Series", mediaType: "book" });
  const [good] = db.insert(work).values({ title: "Real Book", mediaType: "book" }).returning().all();

  expect(() => addWorksToSeries(db, seriesId, [good.id, 999999])).toThrow();

  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, seriesId)).all()).toHaveLength(0);
});

test("mergeSeries moves typed stories and put-back members to the target", () => {
  const db = createTestDb();
  const src = createSeries(db, { name: "Source Saga", mediaType: "book" }).seriesId;
  const tgt = createSeries(db, { name: "Target Saga", mediaType: "book" }).seriesId;
  const w = ingestCandidate(db, { provider: "t", externalId: "w", title: "Box", authors: ["X"], isbns: [] }).workId;
  db.insert(collectionStory).values({ collectionWorkId: w, seriesId: src, title: "Typed", position: 1, createdAt: "2026-01-01" }).run();
  for (const id of ["1", "2"]) db.insert(seriesMemberShown).values({ seriesId: src, hardcoverBookId: id, createdAt: "2026-01-01" }).run();
  db.insert(seriesMemberShown).values({ seriesId: tgt, hardcoverBookId: "2", createdAt: "2026-01-02" }).run();
  mergeSeries(db, tgt, src);
  const stories = db.select().from(collectionStory).all();
  expect(stories).toHaveLength(1);
  expect(stories[0]).toMatchObject({ seriesId: tgt, title: "Typed" });
  const shown = db.select().from(seriesMemberShown).all();
  expect(shown.map((r) => [r.seriesId, r.hardcoverBookId]).sort()).toEqual([[tgt, "1"], [tgt, "2"]]);
});

function seedKinds(db: ReturnType<typeof createTestDb>, items: { t: string; pos: number; status?: "read" | "want_to_read"; kind?: "spinoff" | "stories" | "other" }[]) {
  const ids: number[] = [];
  for (const [i, it] of items.entries()) {
    const id = ingestCandidate(db, {
      provider: "t", externalId: `K${i}`, title: it.t, authors: [], isbns: [],
      seriesName: "Kinds", seriesPosition: it.pos,
    }).workId;
    if (it.status) upsertLibraryEntry(db, id, { status: it.status });
    ids.push(id);
  }
  const [s] = db.select().from(series).where(eq(series.name, "Kinds")).all();
  items.forEach((it, i) => { if (it.kind) setSeriesKind(db, s.id, ids[i], it.kind); });
  return { sid: s.id, ids };
}

test("seriesProgress follows the last-read main book, not a later-read story", () => {
  const db = createTestDb();
  const { sid, ids } = seedKinds(db, [
    { t: "A", pos: 1, status: "read" },
    { t: "B", pos: 2 },
    { t: "C", pos: 3, status: "read" },
    { t: "D", pos: 4 },
    { t: "Story", pos: 1.5, status: "read", kind: "stories" },
  ]);
  addConsumptionEvent(db, ids[0], { source: "manual", occurredAt: "2024-01-01T00:00:00Z" });
  addConsumptionEvent(db, ids[2], { source: "manual", occurredAt: "2024-02-01T00:00:00Z" });
  addConsumptionEvent(db, ids[4], { source: "manual", occurredAt: "2024-03-01T00:00:00Z" });
  const p = seriesProgress(db, sid);
  expect(p.works.map((w) => w.title)).toEqual(["A", "Story", "B", "C", "D"]);
  expect(p.works.map((w) => w.kind)).toEqual([null, "stories", null, null, null]);
  expect(p.lastReadWorkId).toBe(ids[4]);
  expect(p.nextUnreadWorkId).toBe(ids[3]);
  expect(p.alsoNext).toBeNull();
});

test("seriesProgress wraps to the first unread main book when none follows the last read one", () => {
  const db = createTestDb();
  const { sid, ids } = seedKinds(db, [
    { t: "A", pos: 1 },
    { t: "B", pos: 2, status: "read" },
  ]);
  expect(seriesProgress(db, sid).nextUnreadWorkId).toBe(ids[0]);
});

test("seriesProgress offers an also-next book, stories before other, only when the main books are done", () => {
  const db = createTestDb();
  const { sid, ids } = seedKinds(db, [
    { t: "A", pos: 1, status: "read" },
    { t: "Other", pos: 2, kind: "other" },
    { t: "Story", pos: 3, kind: "stories" },
  ]);
  const p = seriesProgress(db, sid);
  expect(p.nextUnreadWorkId).toBeNull();
  expect(p.alsoNext).toEqual({ workId: ids[2], kind: "stories" });
});

test("read up to and next up go by the furthest numbered main book read, not the latest date", () => {
  const db = createTestDb();
  const { sid, ids } = seedKinds(db, [
    { t: "A", pos: 1, status: "read" },
    { t: "B", pos: 2, status: "read" },
    { t: "C", pos: 3 },
    { t: "Story", pos: 9, status: "read", kind: "stories" },
  ]);
  addConsumptionEvent(db, ids[0], { source: "manual", occurredAt: "2026-02-01T00:00:00Z" });
  const p = seriesProgress(db, sid);
  expect(p.lastReadWorkId).toBe(ids[0]);
  expect(p.readUpToWorkId).toBe(ids[1]);
  expect(p.nextUnreadWorkId).toBe(ids[2]);
});

test("read up to falls back to the latest read when no numbered main book is read", () => {
  const db = createTestDb();
  const { sid, ids } = seedKinds(db, [{ t: "A", pos: 1 }, { t: "Story", pos: 2, status: "read", kind: "stories" }]);
  expect(seriesProgress(db, sid).readUpToWorkId).toBe(ids[1]);
});

test("seriesProgress skips books that aren't out yet and names the first as waiting", () => {
  const db = createTestDb();
  const { sid, ids } = seedKinds(db, [{ t: "A", pos: 1, status: "read" }, { t: "B", pos: 2, status: "want_to_read" }, { t: "Story", pos: 3, kind: "stories" }]);
  db.update(work).set({ unpublished: true }).where(eq(work.id, ids[1])).run();
  const p = seriesProgress(db, sid);
  expect([p.nextUnreadWorkId, p.alsoNext, p.waitingWorkId]).toEqual([null, { workId: ids[2], kind: "stories" }, ids[1]]);
  // Positive control: out, it is next and nothing is waited for.
  db.update(work).set({ unpublished: false }).where(eq(work.id, ids[1])).run();
  const out = seriesProgress(db, sid);
  expect([out.nextUnreadWorkId, out.alsoNext, out.waitingWorkId]).toEqual([ids[1], null, null]);
});
