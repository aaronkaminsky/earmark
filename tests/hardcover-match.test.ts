import { and, eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import { createTestDb, type Db } from "../app/db/client.server";
import { edition, externalId, pairingRejection, work } from "../app/db/schema";
import type { Fields } from "../app/lib/book-edits";
import { ingestCandidate } from "../app/lib/catalog.server";
import { findMatches, matchState, resolveMatch, saveBookEdit } from "../app/lib/hardcover-match.server";
import type { BookHit, SeriesSource } from "../app/providers/types";

const ISBN = "9780441013593";
const NEW_ISBN = "9780451457813";
const hit = (bookId: string, title = `Book ${bookId}`): BookHit => ({ bookId, title, authors: ["A"], year: 2000, slug: `b-${bookId}`, coverUrl: null });
let down = false;
const byIsbn: Record<string, string> = { [ISBN]: "50", [NEW_ISBN]: "60" };
const answer = <T>(v: T) => { if (down) throw new Error("down"); return v; };
const source: SeriesSource = {
  name: "hardcover", async listMembers() { return []; }, async findSeries() { return null; },
  async booksByIsbn(isbns) { return answer(new Map(isbns.filter((i) => byIsbn[i]).map((i) => [i, { bookId: byIsbn[i], series: [] }]))); },
  async bookByRef(ref) { return answer("id" in ref ? hit(ref.id) : ref.slug === "known" ? hit("77") : null); },
  async findBooks(q) { return answer(q.startsWith("start") ? [hit("1"), hit("2")] : []); },
};
const FOUND = {
  description: "Theirs", descriptionSource: "hardcover" as const, headline: "Line", subjects: '["Tag"]', pageCount: 300,
  averageRating: 4.1, ratingsCount: 20, hardcoverCoverUrl: "https://x/c.jpg", detailsCheckedAt: "x",
};
const BLANK = {
  description: null, descriptionSource: null, headline: null, subjects: "[]", pageCount: null,
  averageRating: null, ratingsCount: null, hardcoverCoverUrl: null, detailsCheckedAt: null,
};
let db: Db;
let id: number;
beforeEach(() => {
  down = false;
  db = createTestDb();
  id = db.insert(work).values({ title: "Start", ...FOUND }).returning().get().id;
});
const post = (fields: Fields, src: SeriesSource | null = source, workId = id) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return saveBookEdit(db, src, workId, form);
};
const saved = async (fields: Fields) => {
  const r = await post(fields);
  if ("error" in r) throw new Error(r.error);
  return r;
};
const row = () => db.select().from(work).where(eq(work.id, id)).get()!;
const links = (workId = id) => db.select().from(externalId).where(and(eq(externalId.provider, "hardcover"), eq(externalId.entityId, workId))).orderBy(externalId.id).all().map((l) => l.value);
const refused = () => db.select().from(pairingRejection).where(eq(pairingRejection.workId, id)).all().map((r) => r.hardcoverBookId).sort();
const link = (value: string, workId = id) => db.insert(externalId).values({ entityType: "work", entityId: workId, provider: "hardcover", value }).run();

test("unlink drops the match, remembers it, and takes what it supplied; Undo restores all of it with Hardcover down", async () => {
  link("1");
  link("2");
  down = true;
  const r = await saved({ intent: "unlink_match" });
  expect([links(), refused(), r.saved]).toEqual([["2"], ["1"], "Hardcover match removed"]);
  expect(row()).toMatchObject(BLANK);
  await saved(r.undo!);
  expect([links(), refused()]).toEqual([["1", "2"], []]);
  expect(row()).toMatchObject(FOUND);
});

test("the user's own fields, and a plot from elsewhere, outlive the match", async () => {
  link("1");
  db.update(work).set({ descriptionSource: "openlibrary", headlineOwn: true, subjectsOwn: true, pageCountOwn: true }).run();
  await saved({ intent: "unlink_match" });
  expect(row()).toMatchObject({ description: "Theirs", descriptionSource: "openlibrary", headline: "Line", subjects: '["Tag"]', pageCount: 300, averageRating: null });
  db.update(work).set({ description: "Mine", descriptionSource: "user" }).run();
  link("3");
  await saved({ intent: "set_match", bookId: "4" });
  expect(row().description).toBe("Mine");
});

test("changing the match replaces only the one shown, refuses the old one and lifts a refusal of the new", async () => {
  link("1");
  link("2");
  db.insert(pairingRejection).values({ workId: id, hardcoverBookId: "9" }).run();
  const r = await saved({ intent: "set_match", bookId: "9" });
  expect([links(), refused(), row().detailsCheckedAt, row().headline]).toEqual([["9", "2"], ["1"], null, null]);
  await saved(r.undo!);
  expect([links(), refused(), row().headline]).toEqual([["1", "2"], ["9"], "Line"]);
  await saved({ intent: "set_match", bookId: "2" });
  expect(links()).toEqual(["2"]);
  expect(await post({ intent: "set_match", bookId: "2" })).toHaveProperty("error");
});

test("a match another library book has is refused and names it; so is undoing into one", async () => {
  link("1");
  const r = await saved({ intent: "unlink_match" });
  const other = db.insert(work).values({ title: "The Other" }).returning().get().id;
  link("1", other);
  const refusal = { error: "“The Other” is already matched to that book.", book: { id: other, title: "The Other" } };
  expect(await post({ intent: "set_match", bookId: "1" })).toEqual(refusal);
  expect(await post(r.undo!)).toEqual(refusal);
  expect([links(), links(other)]).toEqual([[], ["1"]]);
});

test("a book found by its ISBN alone can be unlinked, or matched to another, and the ISBN's book is refused", async () => {
  db.insert(edition).values({ workId: id, isbn13: ISBN }).run();
  expect(await matchState(db, source, id)).toMatchObject({ by: "isbn", title: "Book 50" });
  down = true;
  expect(await post({ intent: "unlink_match" })).toHaveProperty("error");
  expect(row()).toMatchObject(FOUND);
  down = false;
  const r = await saved({ intent: "unlink_match" });
  expect([refused(), row().averageRating]).toEqual([["50"], null]);
  expect(await matchState(db, source, id)).toMatchObject({ by: null, title: null });
  expect(await resolveMatch(db, source, id)).toBeNull();
  await saved(r.undo!);
  expect(refused()).toEqual([]);
  await saved({ intent: "set_match", bookId: "8" });
  expect([links(), refused()]).toEqual([["8"], ["50"]]);
  await saved({ intent: "set_match", bookId: "50" });
  expect([links(), refused()]).toEqual([["50"], ["8"]]);
});

test("nothing to unlink is said plainly", async () => {
  db.update(work).set(BLANK).run();
  expect(await post({ intent: "unlink_match" })).toEqual({ error: "This book has no Hardcover match." });
});

test("a refused book isn't linked again when the same ISBN is added from Hardcover", async () => {
  db.insert(edition).values({ workId: id, isbn13: ISBN }).run();
  await saved({ intent: "unlink_match" });
  const added = ingestCandidate(db, { provider: "hardcover", externalId: "50", title: "Start", authors: [], isbns: [ISBN] });
  expect([added, links()]).toEqual([{ workId: id, created: false }, []]);
});

test("an ISBN of a different Hardcover book offers a switch, and never makes it", async () => {
  link("1");
  const r = await saved({ intent: "add_edition", isbn: NEW_ISBN });
  expect([r.offer, links()]).toEqual([{ bookId: "60", title: "Book 60" }, ["1"]]);
  await saved(r.undo!);
  link("60");
  expect((await saved({ intent: "add_edition", isbn: NEW_ISBN })).offer).toBeUndefined();
});

test("no offer when the book is refused, unmatched, or Hardcover is down; the ISBN saves all the same", async () => {
  const add = async () => { const r = await saved({ intent: "add_edition", isbn: NEW_ISBN }); await saved(r.undo!); return r.offer; };
  expect(await add()).toBeUndefined();
  link("1");
  down = true;
  expect(await add()).toBeUndefined();
  down = false;
  db.insert(pairingRejection).values({ workId: id, hardcoverBookId: "60" }).run();
  expect(await add()).toBeUndefined();
  expect(await post({ intent: "add_edition", isbn: NEW_ISBN }, null)).toMatchObject({ ok: true });
});

test("finding: by words or a pasted link, marking books the library has, with errors as words", async () => {
  link("2");
  expect(await findMatches(db, source, "start again")).toEqual({ books: [{ ...hit("1"), here: null }, { ...hit("2"), here: { id, title: "Start" } }], error: null });
  expect(await findMatches(db, source, " https://hardcover.app/books/known?x=1 ")).toMatchObject({ books: [{ bookId: "77" }], error: null });
  expect(await findMatches(db, source, "https://hardcover.app/books/unknown")).toEqual({ books: [], error: "No Hardcover book found for that link." });
  expect(await findMatches(db, source, "https://example.com/books/known")).toEqual({ books: [], error: "Paste a hardcover.app book link, or search by title and author." });
  expect(await findMatches(db, source, "zzz")).toEqual({ books: [], error: "Hardcover has nothing for that." });
  down = true;
  expect((await findMatches(db, source, "start")).error).toMatch(/Hardcover/);
});

test("the state says when matching isn't available", async () => {
  link("1");
  expect(await matchState(db, null, id)).toEqual({ available: false, by: "link", bookId: "1", title: null });
  down = true;
  expect(await matchState(db, source, id)).toEqual({ available: true, by: "link", bookId: "1", title: null });
});
