import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import { createTestDb, type Db } from "../app/db/client.server";
import { edition, externalId, work } from "../app/db/schema";
import type { EditResult, Fields } from "../app/lib/book-edits";
import { editBook } from "../app/lib/book-edits.server";

const DUNE = { isbn13: "9780441013593", isbn10: "0441013597" };
const OTHER = { isbn13: "9780451457813", isbn10: "0451457811" };
let db: Db;
let id: number;
beforeEach(() => {
  db = createTestDb();
  id = db.insert(work).values({ title: "Start", detailsCheckedAt: "x" }).returning().get().id;
});
const save = (fields: Fields, workId = id): EditResult => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return editBook(db, workId, form);
};
const saved = (fields: Fields) => {
  const r = save(fields);
  if ("error" in r) throw new Error(r.error);
  return r;
};
const editions = () => db.select().from(edition).where(eq(edition.workId, id)).all();
const checked = () => db.select().from(work).where(eq(work.id, id)).get()!.detailsCheckedAt;
const add = (v: Partial<typeof edition.$inferInsert> = DUNE) => db.insert(edition).values({ workId: id, ...v }).returning().get().id;

test("an ISBN typed in either length is stored in both, and Undo takes it away", () => {
  for (const isbn of ["0-441-01359-7", "978-0-441-01359-3"]) {
    const r = saved({ intent: "add_edition", isbn, format: "ebook" });
    expect(editions()).toMatchObject([{ ...DUNE, format: "ebook" }]);
    saved(r.undo!);
    expect(editions()).toEqual([]);
  }
  saved({ intent: "add_edition", isbn: "9798217013661" });
  expect(editions()).toMatchObject([{ isbn13: "9798217013661", isbn10: null, format: "print" }]);
});

test("a mistyped ISBN is refused", () => {
  const editionId = String(add());
  for (const isbn of ["9780441013594", "12345", ""]) {
    expect(save({ intent: "add_edition", isbn })).toHaveProperty("error");
    expect(save({ intent: "set_isbn", editionId, isbn })).toHaveProperty("error");
  }
  expect(editions()).toMatchObject([DUNE]);
});

test("an ISBN another book has, in either length, is refused and names that book", () => {
  const editionId = String(add());
  const other = db.insert(work).values({ title: "The Other" }).returning().get().id;
  db.insert(edition).values({ workId: other, isbn10: OTHER.isbn10 }).run();
  const refusal = { error: "“The Other” already has that ISBN.", book: { id: other, title: "The Other" } };
  expect(save({ intent: "add_edition", isbn: OTHER.isbn13 })).toEqual(refusal);
  expect(save({ intent: "set_isbn", editionId, isbn: OTHER.isbn13 })).toEqual(refusal);
  expect(save({ intent: "add_edition", isbn: DUNE.isbn10 })).toEqual({ error: "This book already has that ISBN." });
  expect(editions()).toMatchObject([DUNE]);
});

test("changing an ISBN replaces both lengths; Undo restores exactly what was stored, even a lone or bad one", () => {
  const editionId = String(add({ isbn10: "0441013590", publisher: "Ace" }));
  const r = saved({ intent: "set_isbn", editionId, isbn: OTHER.isbn10 });
  expect(editions()).toMatchObject([{ ...OTHER, publisher: "Ace" }]);
  saved(r.undo!);
  expect(editions()).toMatchObject([{ isbn13: null, isbn10: "0441013590" }]);
});

test("a new first ISBN sends an unmatched book back to the lookups; a matched one is looked up by its match", () => {
  const editionId = String(add());
  saved({ intent: "add_edition", isbn: OTHER.isbn13 });
  expect(checked()).toBe("x");
  saved({ intent: "set_isbn", editionId, isbn: "9798217013661" });
  expect(checked()).toBeNull();
  db.update(work).set({ detailsCheckedAt: "x" }).run();
  db.insert(externalId).values({ entityType: "work", entityId: id, provider: "hardcover", value: "1" }).run();
  saved({ intent: "set_isbn", editionId, isbn: DUNE.isbn13 });
  expect(checked()).toBe("x");
});

test("format: one of the four, undone", () => {
  const editionId = String(add());
  const r = saved({ intent: "set_format", editionId, format: "audiobook" });
  expect(editions()[0].format).toBe("audiobook");
  saved(r.undo!);
  expect(editions()[0].format).toBe("print");
  expect(save({ intent: "set_format", editionId, format: "scroll" })).toHaveProperty("error");
});

test("removing an edition says when its cover goes too, and Undo restores all of it", () => {
  const editionId = String(add({ ...DUNE, format: "ebook", publisher: "Ace", publicationDate: "2005", coverUrl: "https://x/c.jpg" }));
  const r = saved({ intent: "remove_edition", editionId });
  expect([editions(), r.saved]).toEqual([[], "ISBN and its cover removed"]);
  saved(r.undo!);
  expect(editions()).toMatchObject([{ ...DUNE, format: "ebook", publisher: "Ace", publicationDate: "2005", coverUrl: "https://x/c.jpg" }]);
  add(OTHER);
  expect(saved({ intent: "remove_edition", editionId: String(editions()[1].id) }).saved).toBe("ISBN removed");
});

test("another book's edition can't be changed from here", () => {
  const other = db.insert(work).values({ title: "Other" }).returning().get().id;
  const editionId = String(db.insert(edition).values({ workId: other, ...OTHER }).returning().get().id);
  for (const intent of ["set_isbn", "set_format", "remove_edition"]) expect(save({ intent, editionId, isbn: DUNE.isbn13, format: "ebook" })).toHaveProperty("error");
  expect(db.select().from(edition).all()).toMatchObject([OTHER]);
});
