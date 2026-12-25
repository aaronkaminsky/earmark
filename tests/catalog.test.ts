import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import {
  addConsumptionEvent, deleteWork, findDuplicateWorkGroups, ingestCandidate, mergeWorks, upsertLibraryEntry,
} from "../app/lib/catalog.server";
import {
  collectionStory, consumptionEvent, creator, edition, externalId, importBatch, importItem,
  libraryEntry, series, seriesWork, work, workCreator,
} from "../app/db/schema";
import type { WorkCandidate } from "../app/providers/types";

const candidate: WorkCandidate = {
  provider: "openlibrary",
  externalId: "/works/OL16810307W",
  title: "The Incrementalists",
  authors: ["Steven Brust", "Skyler White"],
  firstPublicationYear: 2013,
  isbns: ["9780765334220", "0765334224"],
  seriesName: "Incrementalists",
  seriesPosition: 1,
};

test("ingestCandidate creates the full graph once, then reuses", () => {
  const db = createTestDb();
  const first = ingestCandidate(db, candidate);
  expect(first.created).toBe(true);
  const again = ingestCandidate(db, candidate);
  expect(again).toEqual({ workId: first.workId, created: false });

  const counts = db.$client.prepare(
    `SELECT (SELECT count(*) FROM work) w, (SELECT count(*) FROM creator) c,
            (SELECT count(*) FROM series) s, (SELECT count(*) FROM edition) e`,
  ).get() as { w: number; c: number; s: number; e: number };
  expect(counts).toEqual({ w: 1, c: 2, s: 1, e: 1 });
});

test("ingestCandidate matches an existing work via ISBN from a different provider", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, candidate);
  const viaGoogle = ingestCandidate(db, { ...candidate, provider: "googlebooks", externalId: "9UdGAAAAQBAJ" });
  expect(viaGoogle).toEqual({ workId, created: false });
});

test("upsertLibraryEntry and events", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, candidate);
  const a = upsertLibraryEntry(db, workId, { status: "read" });
  const b = upsertLibraryEntry(db, workId, { rating: 5 });
  expect(a.existed).toBe(false);
  expect(b).toEqual({ entryId: a.entryId, existed: true });
  addConsumptionEvent(db, workId, { source: "sjpl", rawData: "{}" });
  const n = db.$client.prepare("SELECT count(*) n FROM consumption_event").get() as { n: number };
  expect(n.n).toBe(1);
});

test("ingestCandidate reuses series whose normalized name matches", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "S1", title: "Storm Front", authors: ["Jim Butcher"], isbns: [],
    seriesName: "The Dresden files", seriesPosition: 1,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "S2", title: "Cold Days", authors: ["Jim Butcher"], isbns: [],
    seriesName: "Dresden files.", seriesPosition: 14,
  });
  const rows = db.select().from(series).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].name).toBe("The Dresden files");
  const links = db.select().from(seriesWork).where(eq(seriesWork.seriesId, rows[0].id)).all();
  expect(links).toHaveLength(2);
});

test("ingestCandidate honors candidate mediaType", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "sjpl", externalId: "movie:big", title: "Big", authors: [], isbns: [], mediaType: "movie",
  });
  const [w] = db.select().from(work).where(eq(work.id, workId)).all();
  expect(w.mediaType).toBe("movie");
});

test("ingestCandidate keeps book and movie series separate by mediaType", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "MT1", title: "Dune", authors: ["Frank Herbert"],
    isbns: [], seriesName: "Dune",
  });
  ingestCandidate(db, {
    provider: "t", externalId: "MT2", title: "Dune Part Two", authors: [],
    isbns: [], seriesName: "Dune", mediaType: "movie",
  });
  ingestCandidate(db, {
    provider: "t", externalId: "MT3", title: "Dune", authors: [],
    isbns: [], seriesName: "The Dune", mediaType: "movie",
  });
  const rows = db.select().from(series).all().map((s) => s.mediaType).sort();
  expect(rows).toEqual(["book", "movie"]);
});

function mkWorkWithAuthor(db: ReturnType<typeof createTestDb>, title: string, authorName: string) {
  const [w] = db.insert(work).values({ title }).returning().all();
  db.insert(creator).values({ name: authorName }).onConflictDoNothing().run();
  const [c] = db.select().from(creator).where(eq(creator.name, authorName)).all();
  db.insert(workCreator).values({ workId: w.id, creatorId: c.id }).run();
  return w.id;
}

test("findDuplicateWorkGroups finds a bare title and its subtitled duplicate, but not unrelated works", () => {
  const db = createTestDb();
  // Direct inserts (rather than two ingestCandidate calls) since matchKey deliberately
  // does NOT strip series-suffix subtitles -- ingestCandidate would create two separate
  // works here too, exactly like it did for the real duplicate this scan is meant to find.
  const bare = mkWorkWithAuthor(db, "Salute the dark", "Adrian Tchaikovsky");
  const subtitled = mkWorkWithAuthor(db, "Salute the Dark: Shadows of the Apt 4", "Adrian Tchaikovsky");
  mkWorkWithAuthor(db, "Dragonfly Falling: Shadows of the Apt 2", "Adrian Tchaikovsky");

  const groups = findDuplicateWorkGroups(db);
  expect(groups).toHaveLength(1);
  expect(groups[0].works.map((w) => w.id).sort()).toEqual([bare, subtitled].sort());
  expect(groups[0].works.map((w) => w.title).sort()).toEqual([
    "Salute the Dark: Shadows of the Apt 4", "Salute the dark",
  ]);
});

test("findDuplicateWorkGroups returns nothing when there are no duplicates", () => {
  const db = createTestDb();
  ingestCandidate(db, { provider: "t", externalId: "D1", title: "Dune", authors: ["Frank Herbert"], isbns: [] });
  expect(findDuplicateWorkGroups(db)).toEqual([]);
});

test("mergeWorks moves editions, creators, consumption events, and deletes the source", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "sjpl", externalId: "M1", title: "Work Alpha", authors: ["Some Author"], isbns: ["9781616142391"],
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "googlebooks", externalId: "M2", title: "Work Beta", authors: ["Some Author"], isbns: ["9781743032626"],
  });
  addConsumptionEvent(db, sourceId, { source: "manual" });

  mergeWorks(db, targetId, sourceId);

  expect(db.select().from(work).where(eq(work.id, sourceId)).all()).toHaveLength(0);
  expect(db.select().from(edition).where(eq(edition.workId, targetId)).all()).toHaveLength(2);
  expect(db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, targetId)).all()).toHaveLength(1);
  const creators = db.select({ name: creator.name }).from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, targetId)).all();
  expect(creators).toEqual([{ name: "Some Author" }]);
});

test("mergeWorks keeps the creators of both works", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, { provider: "t", externalId: "C1", title: "Alpha", authors: ["Writer One"], isbns: [] });
  const { workId: sourceId } = ingestCandidate(db, { provider: "t", externalId: "C2", title: "Beta", authors: ["Artist Two"], isbns: [] });
  mergeWorks(db, targetId, sourceId);
  const names = db.select({ name: creator.name }).from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, targetId)).all().map((c) => c.name);
  expect(names.sort()).toEqual(["Artist Two", "Writer One"]);
});

test("mergeWorks keeps the target's series link and drops the source's when both are linked", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "SW1", title: "Work Alpha", authors: ["A"], isbns: [],
    seriesName: "Shadows of the Apt", seriesPosition: 4,
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "t", externalId: "SW2", title: "Work Beta", authors: ["A"], isbns: [],
    seriesName: "Shadows of the Apt", seriesPosition: 5,
  });

  mergeWorks(db, targetId, sourceId);

  const links = db.select().from(seriesWork).all();
  expect(links).toHaveLength(1);
  expect(links[0]).toMatchObject({ workId: targetId, position: 4 });
});

test("mergeWorks fills in the target's null position from the source, matching mergeSeries's precedent", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "SW5", title: "Work Alpha", authors: ["A"], isbns: [],
    seriesName: "Shadows of the Apt",
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "t", externalId: "SW6", title: "Work Beta", authors: ["A"], isbns: [],
    seriesName: "Shadows of the Apt", seriesPosition: 4,
  });

  mergeWorks(db, targetId, sourceId);

  const links = db.select().from(seriesWork).all();
  expect(links).toHaveLength(1);
  expect(links[0]).toMatchObject({ workId: targetId, position: 4 });
});

test("mergeWorks moves the source's series link when the target has none", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "SW3", title: "Work Alpha", authors: ["A"], isbns: [],
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "t", externalId: "SW4", title: "Work Beta", authors: ["A"], isbns: [],
    seriesName: "Some Series", seriesPosition: 1,
  });

  mergeWorks(db, targetId, sourceId);

  const links = db.select().from(seriesWork).all();
  expect(links).toHaveLength(1);
  expect(links[0]).toMatchObject({ workId: targetId, position: 1 });
});

test("mergeWorks keeps the target's library entry when both have one", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "LE1", title: "Work Alpha", authors: ["A"], isbns: [],
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "t", externalId: "LE2", title: "Work Beta", authors: ["A"], isbns: [],
  });
  upsertLibraryEntry(db, targetId, { status: "read", rating: 5 });
  upsertLibraryEntry(db, sourceId, { status: "want_to_read" });

  mergeWorks(db, targetId, sourceId);

  const entries = db.select().from(libraryEntry).all();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ workId: targetId, status: "read", rating: 5 });
});

test("mergeWorks moves the source's library entry when the target has none", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "LE3", title: "Work Alpha", authors: ["A"], isbns: [],
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "t", externalId: "LE4", title: "Work Beta", authors: ["A"], isbns: [],
  });
  upsertLibraryEntry(db, sourceId, { status: "abandoned", notes: "gave up" });

  mergeWorks(db, targetId, sourceId);

  const entries = db.select().from(libraryEntry).all();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ workId: targetId, status: "abandoned", notes: "gave up" });
});

test("mergeWorks repoints external_id rows onto the target", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "openlibrary", externalId: "/works/OL1", title: "Work Alpha", authors: ["A"], isbns: [],
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "googlebooks", externalId: "gb1", title: "Work Beta", authors: ["A"], isbns: [],
  });
  mergeWorks(db, targetId, sourceId);

  const rows = db.select({ provider: externalId.provider, value: externalId.value })
    .from(externalId).where(eq(externalId.entityId, targetId)).all();
  expect(rows).toEqual(expect.arrayContaining([
    { provider: "openlibrary", value: "/works/OL1" },
    { provider: "googlebooks", value: "gb1" },
  ]));
});

test("mergeWorks moves import_item rows pointing at the source work", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "II1", title: "Work Alpha", authors: ["A"], isbns: [],
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "t", externalId: "II2", title: "Work Beta", authors: ["A"], isbns: [],
  });
  const [batch] = db.insert(importBatch).values({ source: "manual" }).returning().all();
  db.insert(importItem).values({ batchId: batch.id, raw: "{}", workId: sourceId }).run();

  mergeWorks(db, targetId, sourceId);

  const items = db.select().from(importItem).all();
  expect(items[0].workId).toBe(targetId);
});

test("mergeWorks rejects unknown ids and self-merge is a no-op", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "X1", title: "X", authors: [], isbns: [] });
  expect(() => mergeWorks(db, 999999, workId)).toThrow();
  expect(() => mergeWorks(db, workId, workId)).not.toThrow();
  expect(db.select().from(work).all()).toHaveLength(1);
});

test("findExistingWork matches an ingested candidate without creating one", async () => {
  const { createTestDb } = await import("../app/db/client.server");
  const { findExistingWork, ingestCandidate } = await import("../app/lib/catalog.server");
  const { work } = await import("../app/db/schema");
  const db = createTestDb();

  const candidate = {
    provider: "openlibrary", externalId: "OL1W", title: "Piranesi",
    authors: ["Susanna Clarke"], isbns: ["9781635575637"],
  };

  expect(findExistingWork(db, candidate)).toBeNull();

  const { workId } = ingestCandidate(db, candidate);

  expect(findExistingWork(db, candidate)).toBe(workId);
  // a different provider id for the same book still matches, by isbn
  expect(findExistingWork(db, { ...candidate, provider: "googlebooks", externalId: "GB9" })).toBe(workId);
  // and by title+author when there is no isbn at all
  expect(findExistingWork(db, {
    ...candidate, provider: "googlebooks", externalId: "GB9", isbns: [],
  })).toBe(workId);
  // the lookup must not have inserted anything
  expect(db.select().from(work).all()).toHaveLength(1);
});

test("mergeWorks combines both library entries: furthest status, kept rating else other's, notes joined", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "LC1", title: "Combine Alpha", authors: ["A"], isbns: [],
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "t", externalId: "LC2", title: "Combine Beta", authors: ["A"], isbns: [],
  });
  // The target is behind on status and has no rating, so keeping the target entry as-is (today's
  // behaviour) fails every assertion below.
  upsertLibraryEntry(db, targetId, { status: "want_to_read", notes: "from target" });
  upsertLibraryEntry(db, sourceId, { status: "read", rating: 4, notes: "from source", statusOverridden: true });

  mergeWorks(db, targetId, sourceId);

  const entries = db.select().from(libraryEntry).all();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    workId: targetId, status: "read", rating: 4, notes: "from target\n\nfrom source", statusOverridden: true,
  });
});

const mkWork = (db: ReturnType<typeof createTestDb>, title: string) =>
  ingestCandidate(db, { provider: "t", externalId: title, title, authors: ["Story Author"], isbns: [] }).workId;
const mkSeries = (db: ReturnType<typeof createTestDb>, name: string) =>
  db.insert(series).values({ name, mediaType: "book" }).returning().get().id;

test("mergeWorks moves the source's typed stories to the target", () => {
  const db = createTestDb();
  const a = mkWork(db, "A");
  const b = mkWork(db, "B");
  const s = mkSeries(db, "S");
  db.insert(collectionStory).values({ collectionWorkId: b, seriesId: s, title: "Side Story", position: 2.5, createdAt: "2026-01-01" }).run();
  mergeWorks(db, a, b);
  const rows = db.select().from(collectionStory).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ collectionWorkId: a, seriesId: s, title: "Side Story", position: 2.5 });
});

test("deleteWork removes the work's typed stories through the cascade", () => {
  const db = createTestDb();
  const a = mkWork(db, "A");
  const c = mkWork(db, "C");
  const s = mkSeries(db, "S");
  db.insert(collectionStory).values({ collectionWorkId: a, seriesId: s, title: "Gone", position: null, createdAt: "2026-01-01" }).run();
  db.insert(collectionStory).values({ collectionWorkId: c, seriesId: s, title: "Kept", position: null, createdAt: "2026-01-01" }).run();
  deleteWork(db, a);
  expect(db.select().from(collectionStory).all().map((r) => r.title)).toEqual(["Kept"]);
});

test("mergeWorks flags the target when either work is flagged; deleteWork removes the flag with the work", () => {
  const db = createTestDb();
  const flag = (id: number) => db.update(work).set({ isCollection: true }).where(eq(work.id, id)).run();
  const read = (id: number) => db.select().from(work).where(eq(work.id, id)).get()?.isCollection;
  const a = mkWork(db, "A");
  const b = mkWork(db, "B");
  flag(b);
  mergeWorks(db, a, b);
  expect(read(a)).toBe(true);
  const c = mkWork(db, "C");
  const d = mkWork(db, "D");
  flag(c);
  mergeWorks(db, c, d);
  expect(read(c)).toBe(true);
  const e = mkWork(db, "E");
  const f = mkWork(db, "F");
  mergeWorks(db, e, f);
  expect(read(e)).toBeNull();
  const g = mkWork(db, "G");
  flag(g);
  deleteWork(db, g);
  expect(read(g)).toBeUndefined();
  expect(read(a)).toBe(true);
});

test("mergeWorks flags the target when either work is flagged; deleteWork removes the flag with the work", () => {
  const db = createTestDb();
  const flag = (id: number) => db.update(work).set({ isCollection: true }).where(eq(work.id, id)).run();
  const read = (id: number) => db.select().from(work).where(eq(work.id, id)).get()?.isCollection;
  const a = mkWork(db, "A");
  const b = mkWork(db, "B");
  flag(b);
  mergeWorks(db, a, b);
  expect(read(a)).toBe(true);
  const c = mkWork(db, "C");
  const d = mkWork(db, "D");
  flag(c);
  mergeWorks(db, c, d);
  expect(read(c)).toBe(true);
  const e = mkWork(db, "E");
  const f = mkWork(db, "F");
  mergeWorks(db, e, f);
  expect(read(e)).toBeNull();
  const g = mkWork(db, "G");
  flag(g);
  deleteWork(db, g);
  expect(read(g)).toBeUndefined();
  expect(read(a)).toBe(true);
});

/** Open Library titles several Baltimore volumes plain "Baltimore"; each is a separate Open Library work. */
const baltimore = (id: string, isbn: string): WorkCandidate => ({
  provider: "openlibrary", externalId: id, title: "Baltimore", authors: ["Mike Mignola"], firstPublicationYear: 2016, isbns: [isbn],
});

test("a same-titled book Open Library files as a different work is a new book, not a merge into the one you have", () => {
  const db = createTestDb();
  const vol3 = ingestCandidate(db, baltimore("/works/OL19980284W", "9781616551827"));
  const vol7 = ingestCandidate(db, baltimore("/works/OL20051832W", "150670042X"));
  expect(vol7.created).toBe(true);
  expect(vol7.workId).not.toBe(vol3.workId);
  const ids = db.select().from(externalId).where(eq(externalId.entityId, vol3.workId)).all().map((r) => r.value);
  expect(ids).toEqual(["/works/OL19980284W"]);
});

test("a same-titled book still merges when the existing one has no id from that source", () => {
  const db = createTestDb();
  const imported = ingestCandidate(db, { ...baltimore("GB-1", "9781616551827"), provider: "googlebooks" });
  const again = ingestCandidate(db, baltimore("/works/OL19980284W", "9780000000001"));
  expect(again).toEqual({ workId: imported.workId, created: false });
});

test("Google Books ids name an edition, so a different one still merges by title", () => {
  const db = createTestDb();
  const first = ingestCandidate(db, { ...baltimore("GB-1", "9781616551827"), provider: "googlebooks" });
  const second = ingestCandidate(db, { ...baltimore("GB-2", "9780000000001"), provider: "googlebooks" });
  expect(second).toEqual({ workId: first.workId, created: false });
});

test("mergeWorks keeps the target's own collection answer and fills an unset one from the source", () => {
  const db = createTestDb();
  const set = (id: number, v: boolean | null) => db.update(work).set({ isCollection: v }).where(eq(work.id, id)).run();
  const read = (id: number) => db.select().from(work).where(eq(work.id, id)).get()?.isCollection;
  const [a, b] = [mkWork(db, "A"), mkWork(db, "B")];
  set(a, false); set(b, true);
  mergeWorks(db, a, b);
  expect(read(a)).toBe(false);
  const [c, d] = [mkWork(db, "C"), mkWork(db, "D")];
  set(d, true);
  mergeWorks(db, c, d);
  expect(read(c)).toBe(true);
  const [e, f] = [mkWork(db, "E"), mkWork(db, "F")];
  set(f, false);
  mergeWorks(db, e, f);
  expect(read(e)).toBe(false);
});

function storedEditions(db: ReturnType<typeof createTestDb>) {
  return db.select({ isbn13: edition.isbn13, isbn10: edition.isbn10 }).from(edition).all();
}

test("ingestCandidate keeps the ISBN-10 only when it pairs with the stored ISBN-13", () => {
  const unpaired = createTestDb();
  ingestCandidate(unpaired, { ...candidate, isbns: ["9781250153708", "1250793793"] });
  expect(storedEditions(unpaired)).toEqual([{ isbn13: "9781250153708", isbn10: null }]);

  const paired = createTestDb();
  ingestCandidate(paired, { ...candidate, isbns: ["9781250793799", "1250793793"] });
  expect(storedEditions(paired)).toEqual([{ isbn13: "9781250793799", isbn10: "1250793793" }]);

  const tenOnly = createTestDb();
  ingestCandidate(tenOnly, { ...candidate, isbns: ["1250793793"] });
  expect(storedEditions(tenOnly)).toEqual([{ isbn13: null, isbn10: "1250793793" }]);

  const picksMatch = createTestDb();
  ingestCandidate(picksMatch, { ...candidate, isbns: ["9781250153708", "1250793793", "1250153700"] });
  expect(storedEditions(picksMatch)).toEqual([{ isbn13: "9781250153708", isbn10: "1250153700" }]);
});

test("merging gives an Unpublished book without a release date the other's, and never replaces one", () => {
  const db = createTestDb();
  const add = (v: Partial<typeof work.$inferInsert>) => db.insert(work).values({ title: "Due", ...v }).returning().get().id;
  const dateOf = (id: number) => db.select().from(work).where(eq(work.id, id)).get()!.releaseDate;
  const undated = add({ unpublished: true });
  const dated = add({ unpublished: true, releaseDate: "2099-03-03" });
  const published = add({});
  for (const target of [undated, dated, published]) mergeWorks(db, target, add({ unpublished: true, releaseDate: "2099-05-04" }));
  expect([undated, dated, published].map(dateOf)).toEqual(["2099-05-04", "2099-03-03", null]);
});
