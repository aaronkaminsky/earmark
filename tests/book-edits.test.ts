import { and, eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import { createTestDb, type Db } from "../app/db/client.server";
import { creator, follow, series, seriesWork, work, workCreator } from "../app/db/schema";
import type { EditResult, Fields } from "../app/lib/book-edits";
import { editBook } from "../app/lib/book-edits.server";

let db: Db;
let id: number;
beforeEach(() => {
  db = createTestDb();
  id = db.insert(work).values({ title: "Start", firstPublicationYear: 2001 }).returning().get().id;
});
const save = (fields: Fields, workId = id): EditResult => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return editBook(db, workId, form);
};
const row = () => db.select().from(work).where(eq(work.id, id)).get()!;
const patch = (v: Partial<typeof work.$inferInsert>) => db.update(work).set(v).where(eq(work.id, id)).run();
/** Saves, checks it worked, and hands back what to post to undo it. */
const saved = (fields: Fields) => {
  const r = save(fields);
  if ("error" in r) throw new Error(r.error);
  return r;
};
const undo = (r: { undo?: Fields }) => saved(r.undo!);
const nextYear = new Date().getUTCFullYear() + 1;

test("title: trimmed, never blank, undone", () => {
  const r = saved({ intent: "set_title", title: "  New name " });
  expect([row().title, r.saved]).toEqual(["New name", "Title saved"]);
  undo(r);
  expect(row().title).toBe("Start");
  expect(save({ intent: "set_title", title: "  " })).toEqual({ error: "A book needs a title." });
  expect(row().title).toBe("Start");
});

test("type: one of the four, undone", () => {
  const r = saved({ intent: "set_type", mediaType: "movie" });
  expect(row().mediaType).toBe("movie");
  undo(r);
  expect(row().mediaType).toBe("book");
  expect(save({ intent: "set_type", mediaType: "audiobook" })).toHaveProperty("error");
});

test("published: a year, a full date, or nothing", () => {
  const typed = (published: string) => { saved({ intent: "set_published", published }); return [row().firstPublicationYear, row().releaseDate, row().unpublished]; };
  expect(typed("1813")).toEqual([1813, null, false]);
  expect(typed("Mar 12, 2024")).toEqual([2024, "2024-03-12", false]);
  // A year alone replaces the date it had.
  expect(typed("2019")).toEqual([2019, null, false]);
  expect(typed("")).toEqual([null, null, false]);
  for (const bad of ["soon", "Mar 2024", "2027-02-31", "20244"]) {
    expect(save({ intent: "set_published", published: bad })).toEqual({ error: "Enter a year or a full date, like 2024 or Mar 12, 2024." });
  }
  expect(row().firstPublicationYear).toBeNull();
});

test("published: a date or year still to come marks the book unpublished, clears old notices, and Undo restores both", () => {
  patch({ publishedNoticeAt: "x", releaseAlertedAt: "x" });
  const r = saved({ intent: "set_published", published: `May 4, ${nextYear}` });
  expect(row()).toMatchObject({ releaseDate: `${nextYear}-05-04`, firstPublicationYear: nextYear, unpublished: true, publishedNoticeAt: null, releaseAlertedAt: null });
  undo(r);
  expect(row()).toMatchObject({ releaseDate: null, firstPublicationYear: 2001, unpublished: false });
  saved({ intent: "set_published", published: String(nextYear) });
  expect(row().unpublished).toBe(true);
  expect(saved({ intent: "set_published", published: `Jan 1, ${nextYear}` }) && row().releaseDate).toBe(`${nextYear}-01-01`);
});

test("not out yet: ticked on its own keeps the date; it can't be unticked while the date is to come", () => {
  patch({ publishedNoticeAt: "x" });
  const r = saved({ intent: "set_published", unpublished: "1" });
  expect(row()).toMatchObject({ unpublished: true, firstPublicationYear: 2001, publishedNoticeAt: null });
  undo(r);
  expect(row().unpublished).toBe(false);
  saved({ intent: "set_published", published: String(nextYear) });
  expect(save({ intent: "set_published", unpublished: "0" })).toEqual({ error: "That date is still to come. Change Published first." });
  expect(row().unpublished).toBe(true);
  saved({ intent: "set_published", published: "2001" });
  patch({ publishedNoticeAt: "x" });
  saved({ intent: "set_published", unpublished: "0" });
  expect(row()).toMatchObject({ unpublished: false, publishedNoticeAt: "x" });
});

test("collection: yes, no, or Hardcover's answer, undone to exactly what it was", () => {
  const r = saved({ intent: "set_collection", collection: "1" });
  expect(row().isCollection).toBe(true);
  const back = saved({ intent: "set_collection", collection: "0" });
  expect(row().isCollection).toBe(false);
  undo(back);
  expect(row().isCollection).toBe(true);
  undo(r);
  expect(row().isCollection).toBeNull();
});

test("plot: a changed one is yours, an emptied one is looked up again, an untouched one stays automatic", () => {
  patch({ description: "One.\nTwo.", descriptionSource: "hardcover", detailsCheckedAt: "2026-12-22" });
  // Browsers send a textarea's line breaks as CRLF.
  saved({ intent: "set_plot", plot: "One.\r\nTwo." });
  expect(row().descriptionSource).toBe("hardcover");
  const mine = saved({ intent: "set_plot", plot: " My words. " });
  expect(row()).toMatchObject({ description: "My words.", descriptionSource: "user", detailsCheckedAt: "2026-12-22" });
  undo(mine);
  expect(row()).toMatchObject({ description: "One.\nTwo.", descriptionSource: "hardcover" });
  const emptied = saved({ intent: "set_plot", plot: " " });
  expect(row()).toMatchObject({ description: null, descriptionSource: null, detailsCheckedAt: null });
  undo(emptied);
  expect(row()).toMatchObject({ description: "One.\nTwo.", descriptionSource: "hardcover" });
  patch({ descriptionSource: "googlebooks" });
  undo(saved({ intent: "set_plot", plot: "Mine" }));
  expect(row().descriptionSource).toBe("googlebooks");
});

const credits = () => db.select({ name: creator.name, role: workCreator.role }).from(workCreator)
  .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, id)).all().map((c) => `${c.name}/${c.role}`).sort();
const creatorNamed = (name: string) => db.select().from(creator).where(eq(creator.name, name)).get();

test("creators: a new name is created, and Undo leaves nothing behind", () => {
  const r = saved({ intent: "add_creator", name: " Ann  Author ", role: "author" });
  expect([credits(), r.saved]).toEqual([["Ann Author/author"], "Ann Author added, new to your library"]);
  undo(r);
  expect([credits(), creatorNamed("Ann Author")]).toEqual([[], undefined]);
});

test("creators: an existing name is reused whatever its capitals, and Undo keeps the person", () => {
  db.insert(creator).values({ name: "Ann Author" }).run();
  const r = saved({ intent: "add_creator", name: "ann author", role: "editor" });
  expect([credits(), r.saved]).toEqual([["Ann Author/editor"], "Ann Author added"]);
  expect(save({ intent: "add_creator", name: "Ann Author", role: "editor" })).toEqual({ error: "Ann Author is already listed as editor." });
  undo(r);
  expect(creatorNamed("Ann Author")).toBeDefined();
});

test("creators: undoing an add keeps a new person who has since been used elsewhere", () => {
  const r = saved({ intent: "add_creator", name: "Ann Author", role: "author" });
  const other = db.insert(work).values({ title: "Other" }).returning().get().id;
  save({ intent: "add_creator", name: "Ann Author", role: "author" }, other);
  undo(r);
  expect([credits(), creatorNamed("Ann Author")?.name]).toEqual([[], "Ann Author"]);
});

test("creators: role changes and removals are undone, even when the two roles become one", () => {
  saved({ intent: "add_creator", name: "Ann Author", role: "author" });
  const creatorId = String(creatorNamed("Ann Author")!.id);
  const role = saved({ intent: "set_creator_role", creatorId, fromRole: "author", role: "letterer" });
  expect(credits()).toEqual(["Ann Author/letterer"]);
  undo(role);
  expect(credits()).toEqual(["Ann Author/author"]);
  saved({ intent: "add_creator", name: "Ann Author", role: "editor" });
  const folded = saved({ intent: "set_creator_role", creatorId, fromRole: "author", role: "editor" });
  expect(credits()).toEqual(["Ann Author/editor"]);
  undo(folded);
  expect(credits()).toEqual(["Ann Author/author", "Ann Author/editor"]);
  const gone = saved({ intent: "remove_creator", creatorId, role: "editor" });
  expect(credits()).toEqual(["Ann Author/author"]);
  undo(gone);
  expect(credits()).toEqual(["Ann Author/author", "Ann Author/editor"]);
});

test("creators: bad roles, blank names and people on other books are refused", () => {
  const other = db.insert(work).values({ title: "Other" }).returning().get().id;
  save({ intent: "add_creator", name: "Elsewhere", role: "author" }, other);
  const creatorId = String(creatorNamed("Elsewhere")!.id);
  for (const fields of [
    { intent: "add_creator", name: "Ann", role: "chief vibes officer" }, { intent: "add_creator", name: " ", role: "author" },
    { intent: "remove_creator", creatorId, role: "author" }, { intent: "set_creator_role", creatorId, fromRole: "author", role: "editor" },
  ] as unknown as Fields[]) expect(save(fields)).toHaveProperty("error");
  expect(db.select().from(workCreator).all()).toHaveLength(1);
  expect(creatorNamed("Ann")).toBeUndefined();
});

const links = () => db.select().from(seriesWork).where(eq(seriesWork.workId, id)).all().map((l) => [l.seriesId, l.position, l.kind]);
const newSeries = (name: string, mediaType: "book" | "movie" = "book") => db.insert(series).values({ name, mediaType }).returning().get().id;

test("series: added by name with a number, reused whatever its capitals, and undone", () => {
  const s = newSeries("Dune Saga");
  const r = saved({ intent: "add_to_series", name: "dune saga", position: "2.5" });
  expect([links(), r.saved]).toEqual([[[s, 2.5, null]], "Added to Dune Saga"]);
  expect(save({ intent: "add_to_series", name: "Dune Saga" })).toEqual({ error: "This book is already in Dune Saga." });
  undo(r);
  expect([links(), db.select().from(series).all().length]).toEqual([[], 1]);
});

test("series: a new name creates it; Undo removes it only while it is empty and not followed", () => {
  const names = () => db.select().from(series).all().map((s) => s.name);
  const r = saved({ intent: "add_to_series", name: "Brand New" });
  expect([names(), r.saved]).toEqual([["Brand New"], "Added to Brand New, a new series"]);
  undo(r);
  expect(names()).toEqual([]);

  const again = saved({ intent: "add_to_series", name: "Brand New" });
  const s = db.select().from(series).get()!.id;
  db.insert(follow).values({ targetType: "series", targetId: s, status: "active" }).run();
  undo(again);
  expect([names(), links()]).toEqual([["Brand New"], []]);
});

test("series: a book joins a series of films when asked to, but its own kind of series of that name comes first", () => {
  const film = newSeries("Dune", "movie");
  saved({ intent: "add_to_series", name: "Dune" });
  expect(links()[0][0]).toBe(film);
  undo(saved({ intent: "remove_from_series", seriesId: String(film) }));
  saved({ intent: "remove_from_series", seriesId: String(film) });
  const own = newSeries("Dune");
  saved({ intent: "add_to_series", name: "Dune" });
  expect(links().map((l) => l[0])).toEqual([own]);
});

test("series: number and kind save apart, and removal is undone with both", () => {
  const s = newSeries("Saga");
  saved({ intent: "add_to_series", seriesId: String(s) });
  const num = saved({ intent: "set_series_membership", seriesId: String(s), position: "3" });
  saved({ intent: "set_series_membership", seriesId: String(s), kind: "spinoff" });
  expect(links()).toEqual([[s, 3, "spinoff"]]);
  const gone = saved({ intent: "remove_from_series", seriesId: String(s) });
  expect(links()).toEqual([]);
  undo(gone);
  expect(links()).toEqual([[s, 3, "spinoff"]]);
  undo(num);
  expect(links()).toEqual([[s, null, "spinoff"]]);
  saved({ intent: "set_series_membership", seriesId: String(s), kind: "" });
  expect(links()).toEqual([[s, null, null]]);
});

test("series: bad numbers, kinds and series are refused and change nothing", () => {
  const s = newSeries("Saga");
  saved({ intent: "add_to_series", seriesId: String(s), position: "1" });
  const other = newSeries("Other");
  for (const fields of [
    { intent: "set_series_membership", seriesId: String(s), position: "x" }, { intent: "set_series_membership", seriesId: String(s), kind: "nope" },
    { intent: "set_series_membership", seriesId: String(other), position: "1" }, { intent: "remove_from_series", seriesId: String(other) },
    { intent: "add_to_series", seriesId: "abc" }, { intent: "add_to_series", seriesId: "999" }, { intent: "add_to_series", name: " " },
    { intent: "add_to_series", name: "Never Made", position: "x" },
  ] as unknown as Fields[]) expect(save(fields)).toHaveProperty("error");
  expect(links()).toEqual([[s, 1, null]]);
  expect(db.select().from(series).where(and(eq(series.name, "Never Made"))).all()).toEqual([]);
});

test("a book that is gone says so", () => {
  expect(save({ intent: "set_title", title: "X" }, 999)).toEqual({ error: "This book is no longer in your library." });
});

test("tagline and pages: a change is the user's, an unchanged save isn't, and Undo restores both", () => {
  patch({ headline: "Found", pageCount: 200, detailsCheckedAt: "x" });
  saved({ intent: "set_tagline", tagline: "Found" });
  saved({ intent: "set_pages", pages: "200" });
  expect(row()).toMatchObject({ headlineOwn: false, pageCountOwn: false });
  const [line, pages] = [saved({ intent: "set_tagline", tagline: " My  line " }), saved({ intent: "set_pages", pages: "212" })];
  expect(row()).toMatchObject({ headline: "My line", headlineOwn: true, pageCount: 212, pageCountOwn: true, detailsCheckedAt: "x" });
  undo(line);
  undo(pages);
  expect(row()).toMatchObject({ headline: "Found", headlineOwn: false, pageCount: 200, pageCountOwn: false });
});

test("tagline and pages: emptied, they go back to the lookups, and Undo makes them the user's again", () => {
  patch({ headline: "Mine", headlineOwn: true, pageCount: 9, pageCountOwn: true, detailsCheckedAt: "x" });
  const line = saved({ intent: "set_tagline", tagline: "" });
  expect(row()).toMatchObject({ headline: null, headlineOwn: false, detailsCheckedAt: null });
  patch({ detailsCheckedAt: "x" });
  const pages = saved({ intent: "set_pages", pages: "" });
  expect(row()).toMatchObject({ pageCount: null, pageCountOwn: false, detailsCheckedAt: null });
  undo(line);
  undo(pages);
  expect(row()).toMatchObject({ headline: "Mine", headlineOwn: true, pageCount: 9, pageCountOwn: true });
});

test("pages: a whole number from 1", () => {
  for (const pages of ["0", "-3", "12.5", "lots", "1000000"]) expect(save({ intent: "set_pages", pages })).toEqual({ error: "Enter a whole number of pages." });
  expect(row().pageCount).toBeNull();
});

test("tags: added, several at once, and removed without disturbing one that has a comma", () => {
  const tags = () => [JSON.parse(row().subjects), row().subjectsOwn];
  patch({ subjects: '["Dresden, Harry","Magic"]', detailsCheckedAt: "x" });
  const added = saved({ intent: "add_tag", tag: " Noir , chicago,magic" });
  expect(tags()).toEqual([["Dresden, Harry", "Magic", "Noir", "chicago"], true]);
  undo(added);
  expect(tags()).toEqual([["Dresden, Harry", "Magic"], false]);
  const removed = saved({ intent: "remove_tag", tag: "Magic" });
  expect([tags(), removed.saved]).toEqual([[["Dresden, Harry"], true], "Magic removed"]);
  saved({ intent: "remove_tag", tag: "Dresden, Harry" });
  expect([tags(), row().detailsCheckedAt]).toEqual([[[], false], null]);
  expect(save({ intent: "add_tag", tag: " , " })).toEqual({ error: "Enter a tag." });
  undo(removed);
  expect(save({ intent: "add_tag", tag: "MAGIC" })).toEqual({ error: "That tag is already here." });
  expect(save({ intent: "remove_tag", tag: "Gone" })).toHaveProperty("error");
});
