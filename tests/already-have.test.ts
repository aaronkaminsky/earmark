import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, externalId, release, series, work } from "../app/db/schema";
import { ownedMatches, settleAsOwned } from "../app/lib/already-have.server";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { setCreatorFollowStatus, setSeriesFollowStatus } from "../app/lib/follows.server";
import { listInboxCandidates, runReleaseCheck } from "../app/lib/releases.server";
import { undo, undoable } from "../app/lib/undo.server";
import type { MetadataProvider, WorkCandidate } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;
const YEAR = new Date().getFullYear();
const source = (name: string, results: WorkCandidate[]): MetadataProvider =>
  ({ name, async searchWorks() { return results; }, async lookupByIsbn() { return null; } });
const found = (over: Partial<WorkCandidate>): WorkCandidate =>
  ({ provider: "openlibrary", externalId: "OL-DAYS", title: "Salt Days", authors: ["Mara Quill"], isbns: [], firstPublicationYear: YEAR, ...over });

function own(db: Db, title: string, id: string, over: Partial<WorkCandidate> = {}) {
  const { workId } = ingestCandidate(db, { provider: "openlibrary", externalId: id, title, authors: ["Mara Quill"], isbns: [], ...over });
  upsertLibraryEntry(db, workId, { status: "read" });
  return workId;
}
const followAuthor = (db: Db) => setCreatorFollowStatus(db, db.select().from(creator).where(eq(creator.name, "Mara Quill")).get()!.id, "active");
const followSeries = (db: Db, name: string) => setSeriesFollowStatus(db, db.select().from(series).where(eq(series.name, name)).get()!.id, "active");
const idsOf = (db: Db, workId: number) => db.select().from(externalId).where(eq(externalId.entityId, workId)).all()
  .filter((e) => e.entityType === "work").map((e) => `${e.provider}:${e.value}`).sort();

test("an author check skips a book whose id is already on a library book, under any title and from any source", async () => {
  const db = createTestDb();
  const id = own(db, "Salt Years", "OL-YEARS");
  db.insert(externalId).values({ entityType: "work", entityId: id, provider: "openlibrary", value: "OL-DAYS" }).run();
  followAuthor(db);
  // The other source answers first and has the same wrong title under an id of its own.
  await runReleaseCheck(db, [
    source("googlebooks", [found({ provider: "googlebooks", externalId: "G1" })]),
    source("openlibrary", [found({}), found({ externalId: "OL-NEW", title: "Night Ferry" })]),
  ]);
  expect(listInboxCandidates(db).map((r) => r.title)).toEqual(["Night Ferry"]);
});

test("settling a find saves its id on the chosen book and changes nothing else about it", async () => {
  const db = createTestDb();
  const id = own(db, "Salt Years", "OL-YEARS");
  followAuthor(db);
  await runReleaseCheck(db, [source("openlibrary", [found({})])]);
  const before = db.select().from(work).all();
  const [r] = listInboxCandidates(db);

  settleAsOwned(db, r.id, id);

  expect(listInboxCandidates(db)).toEqual([]);
  expect(db.select().from(release).get()!.state).toBe("dismissed");
  expect(idsOf(db, id)).toEqual(["openlibrary:OL-DAYS", "openlibrary:OL-YEARS"]);
  expect(db.select().from(work).all()).toEqual(before);
});

test("the same find waiting under another follow is settled too, with its own id", async () => {
  const db = createTestDb();
  const id = own(db, "Salt Years", "OL-YEARS", { seriesName: "Salt Roads", seriesPosition: 1 });
  followAuthor(db);
  await runReleaseCheck(db, [source("openlibrary", [found({})])]);
  followSeries(db, "Salt Roads");
  await runReleaseCheck(db, [source("googlebooks", [found({ provider: "googlebooks", externalId: "G1" }), found({ provider: "googlebooks", externalId: "G2", title: "Night Ferry" })])]);
  expect(listInboxCandidates(db).filter((r) => r.title === "Salt Days")).toHaveLength(2);

  settleAsOwned(db, listInboxCandidates(db).find((r) => r.title === "Salt Days")!.id, id);

  expect(new Set(listInboxCandidates(db).map((r) => r.title))).toEqual(new Set(["Night Ferry"]));
  expect(idsOf(db, id)).toEqual(["googlebooks:G1", "openlibrary:OL-DAYS", "openlibrary:OL-YEARS"]);
});

test("undo puts the find back and takes its id off the book", async () => {
  const db = createTestDb();
  const id = own(db, "Salt Years", "OL-YEARS");
  followAuthor(db);
  await runReleaseCheck(db, [source("openlibrary", [found({})])]);
  settleAsOwned(db, listInboxCandidates(db)[0].id, id);
  const [last] = undoable(db);
  expect(last.label).toBe('Marked "Salt Days" as your copy of "Salt Years"');
  undo(db, last.id);
  expect(listInboxCandidates(db).map((r) => r.title)).toEqual(["Salt Days"]);
  expect(idsOf(db, id)).toEqual(["openlibrary:OL-YEARS"]);
});

test("a find or book that isn't there is refused", async () => {
  const db = createTestDb();
  const id = own(db, "Salt Years", "OL-YEARS");
  followAuthor(db);
  await runReleaseCheck(db, [source("openlibrary", [found({})])]);
  const [r] = listInboxCandidates(db);
  expect(() => settleAsOwned(db, 999, id)).toThrow("release not found");
  expect(() => settleAsOwned(db, r.id, 999)).toThrow("work not found");
  expect(listInboxCandidates(db)).toHaveLength(1);
});

test("likely books share the author or the series, closest title first; a search looks at every book", async () => {
  const db = createTestDb();
  own(db, "Fog", "OL-FOG");
  own(db, "Salt Years", "OL-YEARS");
  own(db, "The Ferry", "OL-FERRY", { authors: ["Mara Quill"] });
  own(db, "Harbor Lights", "OL-HARBOR", { authors: ["Somebody Else"] });
  own(db, "Harbor Lights", "TV1", { authors: [], mediaType: "movie", provider: "t" });
  followAuthor(db);
  await runReleaseCheck(db, [source("openlibrary", [found({}), found({ externalId: "OL-UK", title: "The Ferry / Night Crossing" })])]);
  const id = (title: string) => listInboxCandidates(db).find((r) => r.title === title)!.id;
  expect(ownedMatches(db, id("Salt Days")).map((m) => m.title)).toEqual(["Salt Years", "Fog", "The Ferry"]);
  expect(ownedMatches(db, id("The Ferry / Night Crossing"))[0].title).toBe("The Ferry");
  const searched = ownedMatches(db, id("Salt Days"), "harbor");
  expect(searched).toHaveLength(1);
  expect(searched[0]).toMatchObject({ title: "Harbor Lights", authors: ["Somebody Else"] });
});

test("a book at the find's own number in the series comes first", async () => {
  const db = createTestDb();
  own(db, "Fog", "OL-FOG", { seriesName: "Salt Roads", seriesPosition: 1 });
  own(db, "Night Ferry", "OL-FERRY", { seriesName: "Salt Roads", seriesPosition: 4 });
  followSeries(db, "Salt Roads");
  await runReleaseCheck(db, [source("openlibrary", [found({ title: "Low Water", seriesPosition: 4 })])]);
  expect(ownedMatches(db, listInboxCandidates(db)[0].id).map((m) => m.title)).toEqual(["Night Ferry", "Fog"]);
});
