import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { collectionContent, collectionItem, externalId, libraryEntry, seriesWork, work } from "../app/db/schema";
import { deleteWork, ingestCandidate, mergeWorks, upsertLibraryEntry } from "../app/lib/catalog.server";
import { collectionsForRows, collectionsHolding } from "../app/lib/collected-in.server";
import { collectionContents, containedBookIds } from "../app/lib/collection-contents.server";
import { bookLabels, saveStoryEdit } from "../app/lib/collection-edit.server";
import { collectionListing } from "../app/lib/collection-listing.server";
import type { LibraryStatus } from "../app/lib/import.server";

let db: ReturnType<typeof createTestDb>;
let c: number;
beforeEach(() => { db = createTestDb(); c = book("Terrible Worlds"); });

const book = (title: string, status?: LibraryStatus, author = "Ann Author", key = title) => {
  const id = ingestCandidate(db, { provider: "t", externalId: key, title, authors: [author], isbns: [] }).workId;
  if (status) upsertLibraryEntry(db, id, { status });
  return id;
};
const link = (id: number, value: string) => db.insert(externalId).values({ entityType: "work", entityId: id, provider: "hardcover", value }).run();
const save = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return saveStoryEdit(db, null, c, form);
};
const ok = async (fields: Record<string, string>) => {
  const r = await save(fields);
  if ("error" in r) throw new Error(r.error);
  return r;
};
const stories = async () => (await collectionListing(db, null, c)).stories;
const brief = async () => (await stories()).map((s) => [s.number, s.title, s.workId, s.status]);
const entry = (id: number) => db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).get();

test("a typed title is a library book when it is exactly one, else a story, listed by number then title", async () => {
  const one = book("Firewalkers", "want_to_read");
  await ok({ intent: "add_story", name: "ogres", position: "3" });
  await ok({ intent: "add_story", name: " firewalkers ", position: "1" });
  const r = await ok({ intent: "add_story", name: "Afterword", position: "" });
  expect(await brief()).toEqual([[1, "Firewalkers", one, "want_to_read"], [3, "ogres", null, null], [null, "Afterword", null, null]]);
  expect(db.select().from(work).where(eq(work.id, c)).get()?.isCollection).toBe(true);
  await ok(r.undo!);
  expect((await brief()).map((s) => s[1])).toEqual(["Firewalkers", "ogres"]);
});

test("a title several books share asks which, and the suggestions tell them apart", async () => {
  const [a, b] = [book("Home", undefined, "Ann Author", "h1"), book("Home", undefined, "Bo Writer", "h2")];
  expect(await save({ intent: "add_story", name: "Home" })).toEqual({ error: "Several of your books are called “Home”. Choose one of the suggestions." });
  expect(bookLabels(db, c).filter((l) => l.title === "Home").map((l) => [l.id, l.label])).toEqual([[a, "Home (Ann Author)"], [b, "Home (Bo Writer)"]]);
  await ok({ intent: "add_story", name: "Home (Bo Writer)" });
  expect((await stories())[0]).toMatchObject({ title: "Home", workId: b, byline: "Bo Writer" });
});

test("nothing is listed twice, and a bad number or an empty name is refused", async () => {
  book("Firewalkers");
  await ok({ intent: "add_story", name: "Firewalkers" });
  await ok({ intent: "add_story", name: "Ogres" });
  for (const name of ["Firewalkers", "OGRES"]) expect(await save({ intent: "add_story", name })).toMatchObject({ error: expect.stringContaining("already on the list") });
  expect(await save({ intent: "add_story", name: "" })).toMatchObject({ error: expect.any(String) });
  expect(await save({ intent: "add_story", name: "X", position: "two" })).toMatchObject({ error: expect.any(String) });
});

test("a book ticked and added by hand is one story; removing it takes both, keeps the book, and is undone", async () => {
  const f = book("Firewalkers", "read");
  await ok({ intent: "add_story", name: "Firewalkers", position: "2" });
  link(f, "H1");
  db.insert(collectionContent).values({ collectionWorkId: c, hardcoverBookId: "H1", createdAt: "2026-01-01" }).run();
  const [s, ...rest] = await stories();
  expect(rest).toEqual([]);
  expect(s.number).toBe(2);
  const r = await ok({ intent: "remove_story", key: s.key });
  expect(await stories()).toEqual([]);
  expect(entry(f)?.status).toBe("read");
  await ok(r.undo!);
  expect(await stories()).toEqual([expect.objectContaining({ workId: f, number: 2 })]);
  expect(db.select().from(collectionContent).all()).toHaveLength(1);
});

test("adding to a read collection marks the book Read, only that one, and Undo puts both back", async () => {
  const [a, b] = [book("A Story", "want_to_read"), book("B Story", "want_to_read")];
  upsertLibraryEntry(db, c, { status: "read" });
  await ok({ intent: "add_story", name: "A Story" });
  expect(entry(a)?.status).toBe("read");
  upsertLibraryEntry(db, a, { status: "want_to_read" });
  const r = await ok({ intent: "add_story", name: "B Story" });
  expect(r.saved).toBe("B Story added and marked Read");
  expect([entry(a)?.status, entry(b)?.status]).toEqual(["want_to_read", "read"]);
  await ok(r.undo!);
  expect(entry(b)?.status).toBe("want_to_read");
  expect((await stories()).map((s) => s.title)).toEqual(["A Story"]);
});

test("Add to library makes the book with the collection's authors, in place; Undo takes it away again", async () => {
  await ok({ intent: "add_story", name: "Ogres", position: "3" });
  const [{ key }] = await stories();
  const r = await ok({ intent: "add_story_to_library", key });
  const [s] = await stories();
  expect(s).toMatchObject({ title: "Ogres", number: 3, status: "want_to_read", workId: expect.any(Number), byline: null });
  await ok(r.undo!);
  expect(db.select().from(work).where(eq(work.id, s.workId!)).get()).toBeUndefined();
  expect(await brief()).toEqual([[3, "Ogres", null, null]]);
});

test("Undo of Add to library keeps a book that has a note by now, or that was there before", async () => {
  await ok({ intent: "add_story", name: "Ogres" });
  const add = async () => ok({ intent: "add_story_to_library", key: (await stories())[0].key });
  const made = await add();
  const ogres = (await stories())[0].workId!;
  upsertLibraryEntry(db, ogres, { notes: "Good" });
  await ok(made.undo!);
  expect(entry(ogres)?.notes).toBe("Good");
  expect((await stories())[0].workId).toBeNull();
  const found = await add();
  expect((await stories())[0].workId).toBe(ogres);
  await ok(found.undo!);
  expect(entry(ogres)?.notes).toBe("Good");
});

test("deleting a held book leaves its title; merging it, or the collection, carries the story", async () => {
  const [f, g] = [book("Firewalkers"), book("Fire Walkers")];
  await ok({ intent: "add_story", name: "Firewalkers", position: "1" });
  mergeWorks(db, g, f);
  expect(await brief()).toEqual([[1, "Fire Walkers", g, null]]);
  deleteWork(db, g);
  expect(await brief()).toEqual([[1, "Firewalkers", null, null]]);
  const other = c;
  c = book("Terrible Worlds: Revolutions");
  mergeWorks(db, c, other);
  expect((await brief()).map((s) => s[1])).toEqual(["Firewalkers"]);
  expect(db.select().from(collectionItem).all()).toHaveLength(1);
});

test("merging a collection with a book in it doesn't leave it holding itself", async () => {
  const f = book("Firewalkers");
  await ok({ intent: "add_story", name: "Firewalkers" });
  mergeWorks(db, c, f);
  expect(await stories()).toEqual([]);
});

test("what is added counts wherever contents do", async () => {
  const f = book("Firewalkers");
  link(f, "H1");
  upsertLibraryEntry(db, c, { status: "read" });
  await ok({ intent: "add_story", name: "Firewalkers" });
  await ok({ intent: "add_story", name: "Ogres" });
  const held = { workId: c, title: "Terrible Worlds", status: "read" };
  expect(await collectionsHolding(db, null, f)).toEqual([held]);
  expect(collectionContents(db, [c])).toEqual({ [c]: ["H1"] });
  expect(containedBookIds(db)).toEqual(new Set(["H1"]));
  expect(await collectionsForRows(db, null, [{ id: 7, title: "Ogres", authors: ["Ann Author"] }, { id: 8, title: "Ogres", authors: ["Someone Else"] }])).toEqual({ 7: [held] });
});

test("a story without its own number has the one of the series both are in", async () => {
  const f = book("Firewalkers");
  const { seriesId } = (await import("../app/lib/series.server")).createSeries(db, { name: "Worlds", mediaType: "book" });
  db.insert(seriesWork).values([{ seriesId, workId: c, position: 9 }, { seriesId, workId: f, position: 4 }]).run();
  await ok({ intent: "add_story", name: "Firewalkers" });
  expect((await stories())[0].number).toBe(4);
});

test("a story typed before its book was in the library becomes that book, in one row", async () => {
  await ok({ intent: "add_story", name: "Ogres", position: "3" });
  const ogres = book("Ogres", "in_progress");
  await ok({ intent: "add_story", name: "Ogres" });
  expect(await brief()).toEqual([[3, "Ogres", ogres, "in_progress"]]);
  await ok({ intent: "remove_story", key: (await stories())[0].key });
  expect(await stories()).toEqual([]);
});
