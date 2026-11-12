import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { collectionStories, removeCollectionStory, saveCollectionStories } from "../app/lib/collection-stories.server";
import { CompareError } from "../app/lib/series-compare.server";

type Db = ReturnType<typeof createTestDb>;
const addWork = (db: Db, title: string) =>
  ingestCandidate(db, { provider: "t", externalId: title, title, authors: ["Story Author"], isbns: [] }).workId;
const addSeries = (db: Db, name: string) => db.insert(series).values({ name, mediaType: "book" }).returning().get().id;
const add = (title: string, position: number | null = null) => ({ remove: [], add: [{ title, position }] });

test("save adds one story, trims it, and skips blanks", () => {
  const db = createTestDb();
  const s = addSeries(db, "Story Series");
  const c = addWork(db, "Story Box");
  saveCollectionStories(db, s, c, add("  Something Borrowed  ", 1.1));
  saveCollectionStories(db, s, c, add("   "));
  saveCollectionStories(db, s, c, { remove: [], add: [] });
  expect(collectionStories(db, s, [c])).toEqual({ [c]: [{ id: expect.any(Number), title: "Something Borrowed", position: 1.1 }] });
});

test("a duplicate title in a different case is not added twice", () => {
  const db = createTestDb();
  const s = addSeries(db, "Story Series");
  const c = addWork(db, "Story Box");
  saveCollectionStories(db, s, c, add("Zeta"));
  saveCollectionStories(db, s, c, add("ZETA"));
  expect(collectionStories(db, s, [c])[c].map((x) => x.title)).toEqual(["Zeta"]);
  // Positive control: a different title is added.
  saveCollectionStories(db, s, c, add("Eta"));
  expect(collectionStories(db, s, [c])[c].map((x) => x.title)).toEqual(["Zeta", "Eta"]);
});

test("save removes this collection's story, and throws for another collection's", () => {
  const db = createTestDb();
  const s = addSeries(db, "Story Series");
  const c1 = addWork(db, "Story Box One");
  const c2 = addWork(db, "Story Box Two");
  saveCollectionStories(db, s, c1, add("One"));
  saveCollectionStories(db, s, c2, add("Two"));
  const other = collectionStories(db, s, [c2])[c2][0].id;
  const mine = collectionStories(db, s, [c1])[c1][0].id;
  expect(() => saveCollectionStories(db, s, c1, { remove: [other], add: [] })).toThrow(CompareError);
  expect(collectionStories(db, s, [c2])[c2]).toHaveLength(1);
  saveCollectionStories(db, s, c1, { remove: [mine], add: [] });
  expect(collectionStories(db, s, [c1])).toEqual({});
});

test("removeCollectionStory removes a story of the series and refuses one of another series", () => {
  const db = createTestDb();
  const s1 = addSeries(db, "Story Series One");
  const s2 = addSeries(db, "Story Series Two");
  const c = addWork(db, "Story Box");
  saveCollectionStories(db, s1, c, add("One"));
  const id = collectionStories(db, s1, [c])[c][0].id;
  expect(() => removeCollectionStory(db, s2, id)).toThrow(CompareError);
  expect(collectionStories(db, s1, [c])[c]).toHaveLength(1);
  removeCollectionStory(db, s1, id);
  expect(collectionStories(db, s1, [c])).toEqual({});
});

test("collectionStories returns only the requested series' stories", () => {
  const db = createTestDb();
  const s1 = addSeries(db, "Story Series One");
  const s2 = addSeries(db, "Story Series Two");
  const c = addWork(db, "Story Box");
  saveCollectionStories(db, s1, c, add("In One"));
  saveCollectionStories(db, s2, c, add("In Two"));
  expect(collectionStories(db, s1, [c])[c].map((x) => x.title)).toEqual(["In One"]);
  expect(collectionStories(db, s2, [c])[c].map((x) => x.title)).toEqual(["In Two"]);
});

test("a removal id from the same collection's story in another series is refused and kept", () => {
  const db = createTestDb();
  const a = addSeries(db, "Story Series A");
  const b = addSeries(db, "Story Series B");
  const c = addWork(db, "Story Box");
  saveCollectionStories(db, a, c, add("In A"));
  saveCollectionStories(db, b, c, add("In B"));
  const inB = collectionStories(db, b, [c])[c][0].id;
  expect(() => saveCollectionStories(db, a, c, { remove: [inB], add: [] })).toThrow(CompareError);
  expect(collectionStories(db, b, [c])[c].map((x) => x.title)).toEqual(["In B"]);
});

test("save adds several stories at once, skipping blanks and case-insensitive repeats, and removes in the same call", () => {
  const db = createTestDb();
  const s = addSeries(db, "Story Series");
  const c = addWork(db, "Story Box");
  saveCollectionStories(db, s, c, add("Old", 1));
  const old = collectionStories(db, s, [c])[c][0].id;
  saveCollectionStories(db, s, c, {
    remove: [old],
    add: [{ title: "New A", position: 2 }, { title: " ", position: 3 }, { title: "new a", position: 4 }, { title: "Old", position: 1 }, { title: "New B", position: null }],
  });
  expect(collectionStories(db, s, [c])[c].map((x) => [x.title, x.position])).toEqual([["New A", 2], ["Old", 1], ["New B", null]]);
});
