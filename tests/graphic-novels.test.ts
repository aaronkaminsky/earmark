import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, externalId, series, seriesWork, work, workCreator } from "../app/db/schema";
import { dueForDetails, fillDetails } from "../app/lib/book-details.server";
import { editBook } from "../app/lib/book-edits.server";
import { hasComicLabel } from "../app/lib/book-text";
import { addBookByHand, findOwnedByScan, ingestCandidate, mergeWorks, upsertLibraryEntry } from "../app/lib/catalog.server";
import { graphicNovelQuestions, makeGraphicNovels, settleBooks, sortNewBook, undoSorting } from "../app/lib/graphic-novels.server";
import { addWorkToSeries, seriesNotContainingWork, worksNotInSeries } from "../app/lib/series.server";
import { setSeriesType } from "../app/lib/series-type.server";
import { bookLabels } from "../app/lib/collection-edit.server";
import { worksWithoutSeries } from "../app/lib/series-suggestions.server";
import { tidyCount } from "../app/lib/tidy.server";
import type { SeriesSource, SourceDetails } from "../app/providers/types";

type TestDb = ReturnType<typeof createTestDb>;
type Row = Partial<typeof work.$inferInsert>;
const OLD = "2026-01-01 00:00:00";

function book(db: TestDb, title: string, o: Row & { by?: string[] } = {}) {
  const { by, ...row } = o;
  const { id } = db.insert(work).values({ title, ...row }).returning().get();
  for (const name of by ?? [`Author of ${title}`]) {
    db.insert(creator).values({ name }).onConflictDoNothing().run();
    const c = db.select().from(creator).where(eq(creator.name, name)).get()!;
    db.insert(workCreator).values({ workId: id, creatorId: c.id }).run();
  }
  return id;
}
function inSeries(db: TestDb, name: string, ids: number[]) {
  const { id } = db.insert(series).values({ name }).returning().get();
  for (const workId of ids) db.insert(seriesWork).values({ seriesId: id, workId }).run();
  return id;
}
const get = (db: TestDb, id: number) => db.select().from(work).where(eq(work.id, id)).get()!;
const typeOf = (db: TestDb, id: number) => get(db, id).mediaType;
const comic = { comicLabel: true } as const;
const form = (fields: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };

test("comic labels are recognised in the shapes the sources use", () => {
  for (const l of ["Comics", "Graphic Novels", "graphic novel", "Comics & graphic novels, science fiction", "COMICS & GRAPHIC NOVELS / Fantasy",
    "Comic books, strips", "Villains -- Comic books, strips, etc", "Anime & Manga", "Graphic Novel; Published 1998"]) expect(hasComicLabel([l]), l).toBe(true);
  for (const l of ["smbc-comics.com", "Comedy", "Cartoonists", "Presentation graphics software", "Comical"]) expect(hasComicLabel(["Fantasy", l]), l).toBe(false);
});

const details = (tags: string[]): SourceDetails => ({ bookId: "7", description: null, headline: null, pages: 100, tags, rating: null, ratingsCount: 0, coverUrl: null });
async function lookUp(db: TestDb, id: number, tags: string[]) {
  db.insert(externalId).values({ entityType: "work", entityId: id, provider: "hardcover", value: "7" }).run();
  const source = { detailsById: async () => new Map([["7", details(tags)]]), detailsByIsbn: async () => new Map() } as unknown as SeriesSource;
  const now = new Date();
  await fillDetails(db, { providers: [], seriesSource: source }, dueForDetails(db, { now }).filter((b) => b.id === id), { now });
}

test("a new book the lookup calls a comic becomes a graphic novel, and the label is no tag", async () => {
  const db = createTestDb();
  const id = book(db, "Panels");
  await lookUp(db, id, ["Comics", "Fantasy"]);
  expect(get(db, id)).toMatchObject({ mediaType: "graphic_novel", comicLabel: true, typeOwn: false, subjects: '["Fantasy"]' });
});

test("an old book looked up again keeps its type and is asked about; so does one the user typed", async () => {
  const db = createTestDb();
  const old = book(db, "Old", { createdAt: OLD });
  await lookUp(db, old, ["Comics"]);
  expect(get(db, old)).toMatchObject({ mediaType: "book", comicLabel: true });
  expect(graphicNovelQuestions(db).flatMap((q) => q.books.map((b) => b.title))).toEqual(["Old"]);

  const db2 = createTestDb();
  const own = book(db2, "Mine", { typeOwn: true });
  await lookUp(db2, own, ["Comics"]);
  expect(typeOf(db2, own)).toBe("book");
  expect(graphicNovelQuestions(db2)).toEqual([]);
});

test("graphic novels are looked up like books", () => {
  const db = createTestDb();
  const id = book(db, "Panels", { mediaType: "graphic_novel" });
  db.insert(externalId).values({ entityType: "work", entityId: id, provider: "openlibrary", value: "OL1W" }).run();
  expect(dueForDetails(db, { now: new Date() }).map((b) => b.id)).toEqual([id]);
});

test("a new book takes the type of a graphic novel series, by its books or by the user's word", () => {
  const db = createTestDb();
  const gn = () => book(db, `G${Math.random()}`, { mediaType: "graphic_novel" });
  const half = inSeries(db, "Half", [gn(), book(db, "Prose")]);
  const few = inSeries(db, "Few", [gn(), book(db, "P1"), book(db, "P2")]);
  const set = inSeries(db, "Set", []);
  setSeriesType(db, set, "graphic_novel");
  const setBook = inSeries(db, "Set to book", [gn(), gn()]);
  setSeriesType(db, setBook, "book");
  const join = (seriesId: number, o: Row = {}) => { const id = book(db, `N${Math.random()}`, o); addWorkToSeries(db, seriesId, id); sortNewBook(db, id); return typeOf(db, id); };
  expect(join(half)).toBe("graphic_novel");
  expect(join(few)).toBe("book");
  expect(join(set)).toBe("graphic_novel");
  expect(join(setBook)).toBe("book");
  expect(join(half, { createdAt: OLD })).toBe("book");
  expect(join(half, { typeOwn: true })).toBe("book");
  expect(join(half, { mediaType: "movie" })).toBe("movie");
});

test("a new volume added into a graphic novel series becomes one; a book the user moves there is asked about", () => {
  const db = createTestDb();
  const s = inSeries(db, "Panels", [book(db, "Panels 1", { mediaType: "graphic_novel" })]);
  const byHand = addBookByHand(db, { title: "Panels 2", authors: [], year: null, isbn: null, status: "read", seriesId: s, position: 2 }).workId;
  const found = ingestCandidate(db, { provider: "openlibrary", externalId: "OL3W", title: "Panels 3", authors: ["A"], isbns: [], seriesName: "Panels" }).workId;
  expect([byHand, found].map((id) => typeOf(db, id))).toEqual(["graphic_novel", "graphic_novel"]);
  const moved = book(db, "The Making of Panels");
  addWorkToSeries(db, s, moved);
  expect(typeOf(db, moved)).toBe("book");
  expect(graphicNovelQuestions(db).flatMap((q) => q.books.map((b) => b.id))).toEqual([moved]);
});

test("a labelled new book in a prose series stays a book and is asked about", async () => {
  const db = createTestDb();
  const s = inSeries(db, "Crawler", [book(db, "One"), book(db, "Two"), book(db, "Three")]);
  setSeriesType(db, s, "book");
  const id = book(db, "Crocodile");
  addWorkToSeries(db, s, id);
  await lookUp(db, id, ["Comics"]);
  expect(typeOf(db, id)).toBe("book");
  expect(graphicNovelQuestions(db)).toEqual([{ seriesId: s, name: "Crawler", suggested: false, books: [{ id, title: "Crocodile", authors: ["Author of Crocodile"] }] }]);
});

test("a book added by hand takes the chosen type, and is then the user's", () => {
  const db = createTestDb();
  const base = { authors: [], year: null, isbn: null, status: "read" as const, seriesId: null, position: null };
  const a = addBookByHand(db, { ...base, title: "Drawn", mediaType: "graphic_novel" }).workId;
  const b = addBookByHand(db, { ...base, title: "Plain" }).workId;
  expect(get(db, a)).toMatchObject({ mediaType: "graphic_novel", typeOwn: true });
  expect(get(db, b)).toMatchObject({ mediaType: "book", typeOwn: false });
});

test("the questions: mostly labelled series and loose labelled books ticked, the doubtful not", () => {
  const db = createTestDb();
  const [a1, a2] = [book(db, "Alpha 1", comic), book(db, "Alpha 2")];
  inSeries(db, "Alpha", [a1, a2]);
  const beta = [book(db, "Beta 1", comic), book(db, "Beta 2"), book(db, "Beta 3")];
  inSeries(db, "Beta", beta);
  inSeries(db, "Prose", [book(db, "Prose 1")]);
  const loose = book(db, "Loose", { ...comic, by: ["Comics Person"] });
  const sameHand = book(db, "Unlabelled", { by: ["Comics Person"] });
  book(db, "Novel", { by: ["Both Ways"] });
  book(db, "Novel 2", { by: ["Both Ways"] });
  book(db, "Their comic", { ...comic, by: ["Both Ways"], typeOwn: true, mediaType: "graphic_novel" });
  book(db, "Film", { mediaType: "movie", by: ["Comics Person"] });
  const shape = graphicNovelQuestions(db).map((q) => [q.name, q.suggested, q.books.map((b) => b.id)]);
  expect(shape).toEqual([
    ["Alpha", true, [a1, a2]], [null, true, [loose]], ["Beta", false, beta], [null, false, [sameHand]],
  ]);
});

test("a book in two series is asked about once, with the series that is clearest", () => {
  const db = createTestDb();
  const both = book(db, "Both", comic);
  inSeries(db, "A big prose line", [both, book(db, "P1"), book(db, "P2")]);
  inSeries(db, "Z comics", [both]);
  const q = graphicNovelQuestions(db);
  expect(q.filter((x) => x.books.some((b) => b.id === both)).map((x) => x.name)).toEqual(["Z comics"]);
});

test("answers settle the questions and count in Tidy up; undo puts back only what is still as it was left", () => {
  const db = createTestDb();
  const base = tidyCount(db);
  const [a, b, c] = ["A", "B", "C"].map((t) => book(db, t, { ...comic, firstPublicationYear: 2000 }));
  expect(tidyCount(db) - base).toBe(3);
  const film = book(db, "Film", { mediaType: "movie" });
  expect(makeGraphicNovels(db, [a, b, film])).toEqual([a, b]);
  expect(settleBooks(db, [a, c])).toEqual([c]);
  expect(graphicNovelQuestions(db)).toEqual([]);
  expect(get(db, a)).toMatchObject({ mediaType: "graphic_novel", typeOwn: true });
  expect(typeOf(db, film)).toBe("movie");
  db.update(work).set({ mediaType: "movie" }).where(eq(work.id, b)).run();
  undoSorting(db, "graphic_novel", [a, b]);
  undoSorting(db, "book", [c]);
  expect([a, b, c].map((id) => [typeOf(db, id), get(db, id).typeOwn])).toEqual([["book", false], ["movie", true], ["book", false]]);
});

test("choosing a type on the book page makes it the user's, and undo gives it back", () => {
  const db = createTestDb();
  const id = book(db, "Panels", comic);
  const r = editBook(db, id, form({ intent: "set_type", mediaType: "graphic_novel" }));
  expect(get(db, id)).toMatchObject({ mediaType: "graphic_novel", typeOwn: true });
  editBook(db, id, form((r as { undo: Record<string, string> }).undo));
  expect(get(db, id)).toMatchObject({ mediaType: "book", typeOwn: false });
});

test("a merge keeps the kept type unless only the dropped one was the user's", () => {
  const db = createTestDb();
  const [k1, d1] = [book(db, "K1"), book(db, "D1", { mediaType: "graphic_novel", typeOwn: true, comicLabel: true })];
  mergeWorks(db, k1, d1);
  expect(get(db, k1)).toMatchObject({ mediaType: "graphic_novel", typeOwn: true, comicLabel: true });
  const [k2, d2] = [book(db, "K2"), book(db, "D2", { mediaType: "graphic_novel" })];
  mergeWorks(db, k2, d2);
  expect(typeOf(db, k2)).toBe("book");
});

test("a graphic novel is found where a book is: scans, series suggestions, story names, series pickers", () => {
  const db = createTestDb();
  const id = book(db, "Panels", { mediaType: "graphic_novel", by: ["Ann Artist"] });
  upsertLibraryEntry(db, id, { status: "read" });
  expect(findOwnedByScan(db, { title: "Panels", authors: ["Ann Artist"] })?.externalId).toBe(String(id));
  const prose = book(db, "Prose");
  expect(bookLabels(db, prose).map((b) => b.id)).toEqual([id]);
  const films = db.insert(series).values({ name: "Films", mediaType: "movie" }).returning().get().id;
  expect(worksNotInSeries(db, films, "Panels").map((w) => w.id)).toEqual([id]);
  expect(seriesNotContainingWork(db, id).map((s) => s.id)).toEqual([films]);
  expect(editBook(db, id, form({ intent: "add_to_series", name: "films" }))).toMatchObject({ ok: true, saved: "Added to Films" });
  expect(worksWithoutSeries(db, 1)).toEqual([]);
});
