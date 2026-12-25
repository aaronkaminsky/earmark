import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { seriesWork, work } from "../db/schema";
import { READING_SQL, type SeriesType } from "./media";
import { seriesTypeOf, seriesTypeSql } from "./series-type.server";

/** A series of graphic novels: the user says so or, left automatic, at least half of its other works are. */
function takesGraphicNovels(db: Db, seriesId: number, exceptWorkId: number): boolean {
  const { type, own } = seriesTypeOf(db, seriesId);
  if (own) return type === "graphic_novel";
  const others = db.select({ type: work.mediaType }).from(seriesWork).innerJoin(work, eq(work.id, seriesWork.workId))
    .where(and(eq(seriesWork.seriesId, seriesId), sql`${work.id} <> ${exceptWorkId}`)).all();
  return others.length > 0 && others.filter((o) => o.type === "graphic_novel").length * 2 >= others.length;
}

/**
 * Makes a newly added book a graphic novel when its series is one of those or, in no series, when a source calls it a
 * comic. For when a book is added or gets its label, not when the user moves one between series. New is the last week:
 * an older book keeps its type and is asked about in Tidy up instead.
 */
export function sortNewBook(db: Db, workId: number): void {
  const w = db.select({ label: work.comicLabel }).from(work).where(and(
    eq(work.id, workId), eq(work.mediaType, "book"), eq(work.typeOwn, false), sql`${work.createdAt} > datetime('now', '-7 days')`)).get();
  if (!w) return;
  const inSeries = db.select({ id: seriesWork.seriesId }).from(seriesWork).where(eq(seriesWork.workId, workId)).all();
  if (inSeries.length ? inSeries.some((s) => takesGraphicNovels(db, s.id, workId)) : w.label) {
    db.update(work).set({ mediaType: "graphic_novel" }).where(eq(work.id, workId)).run();
  }
}

export type AskedBook = { id: number; title: string; authors: string[] };
/** One row of "Are these graphic novels?": a series with the books to settle, or (no series) one book. */
export type GraphicNovelQuestion = { seriesId: number | null; name: string | null; suggested: boolean; books: AskedBook[] };

type Row = { id: number; title: string; type: string; own: number; label: number; authors: string };

/**
 * The books that may be graphic novels and whose type the user hasn't settled. Suggested: every book of a series at
 * least half comics, and a labelled book in no series. Not suggested: other series holding a labelled book, and
 * unlabelled books by people who have only comics here. Nothing in the labels tells a wrong one from a right one.
 */
export function graphicNovelQuestions(db: Db): GraphicNovelQuestion[] {
  const rows = db.$client.prepare(
    `SELECT w.id, w.title, w.media_type type, w.type_own own, w.comic_label label,
       (SELECT json_group_array(name) FROM (SELECT DISTINCT c.name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id WHERE wc.work_id = w.id ORDER BY c.name)) authors
     FROM work w WHERE w.media_type IN ${READING_SQL} ORDER BY w.title COLLATE NOCASE, w.id`,
  ).all() as Row[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const open = (r: Row) => r.type === "book" && !r.own;
  const comics = new Set(rows.filter((r) => r.type === "graphic_novel" || (open(r) && r.label)).map((r) => r.id));
  const asked = (r: Row): AskedBook => ({ id: r.id, title: r.title, authors: JSON.parse(r.authors) as string[] });

  const allSeries = db.$client.prepare(`SELECT s.id, s.name, s.type_own own, ${seriesTypeSql("s")} type FROM series s ORDER BY s.name COLLATE NOCASE, s.id`)
    .all() as { id: number; name: string; own: number; type: SeriesType }[];
  const members = new Map<number, Row[]>();
  const placed = new Set<number>();
  for (const l of db.$client.prepare("SELECT series_id s, work_id w FROM series_work ORDER BY position IS NULL, position, work_id").all() as { s: number; w: number }[]) {
    placed.add(l.w);
    const r = byId.get(l.w);
    if (r) members.set(l.s, [...(members.get(l.s) ?? []), r]);
  }
  const judged = allSeries.map((s) => {
    const works = members.get(s.id) ?? [];
    const suggested = s.own ? s.type === "graphic_novel" : works.length > 0 && works.filter((w) => comics.has(w.id)).length * 2 >= works.length;
    const doubtful = !suggested && works.some((w) => open(w) && w.label);
    // In a series the user gave another type, only the labelled book is in question.
    const books = works.filter((w) => open(w) && (suggested || (doubtful && (!s.own || w.label))));
    return { ...s, suggested, books };
  });

  const used = new Set<number>();
  const ofSeries = (suggested: boolean): GraphicNovelQuestion[] => judged.filter((s) => s.suggested === suggested).flatMap((s) => {
    const books = s.books.filter((b) => !used.has(b.id));
    books.forEach((b) => used.add(b.id));
    return books.length ? [{ seriesId: s.id, name: s.name, suggested, books: books.map(asked) }] : [];
  });
  const alone = (r: Row, suggested: boolean): GraphicNovelQuestion => ({ seriesId: null, name: null, suggested, books: [asked(r)] });

  const clear = ofSeries(true);
  used.forEach((id) => comics.add(id));
  const loose = rows.filter((r) => open(r) && !placed.has(r.id));
  const byAuthor = new Map<string, number[]>();
  for (const r of rows) for (const a of asked(r).authors) byAuthor.set(a, [...(byAuthor.get(a) ?? []), r.id]);
  const onlyComicsBy = (r: Row) => {
    const others = asked(r).authors.flatMap((a) => byAuthor.get(a)!).filter((id) => id !== r.id);
    return others.length > 0 && others.every((id) => comics.has(id));
  };
  return [
    ...clear, ...loose.filter((r) => r.label).map((r) => alone(r, true)),
    ...ofSeries(false), ...loose.filter((r) => !r.label && onlyComicsBy(r)).map((r) => alone(r, false)),
  ];
}

/** Both answers return the books they changed, which is what `undoSorting` takes back. */
export function makeGraphicNovels(db: Db, ids: number[]): number[] {
  return db.update(work).set({ mediaType: "graphic_novel", typeOwn: true })
    .where(and(inArray(work.id, ids), eq(work.mediaType, "book"))).returning({ id: work.id }).all().map((r) => r.id);
}

export function settleBooks(db: Db, ids: number[]): number[] {
  return db.update(work).set({ typeOwn: true })
    .where(and(inArray(work.id, ids), eq(work.mediaType, "book"), eq(work.typeOwn, false))).returning({ id: work.id }).all().map((r) => r.id);
}

export type SortedAs = "graphic_novel" | "book";

/** Leaves alone any book whose type has changed since. */
export function undoSorting(db: Db, as: SortedAs, ids: number[]): void {
  db.update(work).set({ mediaType: "book", typeOwn: false })
    .where(and(inArray(work.id, ids), eq(work.mediaType, as), eq(work.typeOwn, true))).run();
}
