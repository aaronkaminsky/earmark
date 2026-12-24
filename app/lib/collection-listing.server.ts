import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { collectionContent, collectionItem, collectionStory, libraryEntry, series, seriesWork, work } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import { workIdOfBook } from "./collection-contents.server";
import type { LibraryStatus } from "./import.server";
import type { CompareRow } from "./series-compare";
import { loadComparison } from "./series-compare.server";
import { contentsWork } from "./series-contents";
import { allRows, rowNumber, rowTitle } from "./series-standing";

export type Story = {
  /** Where it is recorded: "book:<Hardcover id>", "typed:<id>" on a series page, "item:<id>". The first names it in forms. */
  key: string; sources: string[];
  title: string; number: number | null; workId: number | null; status: LibraryStatus | null;
  /** Its authors, when they aren't the collection's. */
  byline: string | null;
  /** Hardcover's title and authors, for matching; without authors it goes by the collection's. */
  listTitle: string; authors: string[];
  /** The series whose Hardcover list has it. */
  seriesId: number | null;
};
export type CollectionListing = {
  stories: Story[];
  /** Ticked books on a Hardcover list that isn't loaded, so only their ids are known. */
  unlisted: number;
  /** The series whose page offers its Contents dialog for this book. */
  lists: { seriesId: number; seriesName: string }[];
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The people a book is by: its authors, or everyone credited when it has none. */
export function authorsOf(db: Db, workId: number): string[] {
  const credits = db.$client.prepare("SELECT c.name, wc.role FROM work_creator wc JOIN creator c ON c.id = wc.creator_id WHERE wc.work_id = ?")
    .all(workId) as { name: string; role: string }[];
  const authors = credits.filter((c) => c.role === "author");
  return [...new Set((authors.length ? authors : credits).map((c) => c.name))];
}

/**
 * Everything a collection holds, by number then title: the books ticked from a series' Hardcover list, the stories typed
 * there, and the items added on its own page. One recorded twice is listed once. Reads cached Hardcover lists only.
 */
export async function collectionListing(db: Db, source: SeriesSource | null, workId: number): Promise<CollectionListing> {
  const inSeries = db.select({ id: series.id, name: series.name }).from(seriesWork)
    .innerJoin(series, eq(series.id, seriesWork.seriesId)).where(eq(seriesWork.workId, workId)).all();
  const listed = new Map<string, { row: CompareRow; seriesId: number }>();
  const lists: CollectionListing["lists"] = [];
  for (const s of source ? inSeries : []) {
    const gc = await loadComparison(db, source!, s.id, { cacheOnly: true });
    const rows = gc ? allRows(gc) : [];
    for (const row of rows) if (!listed.has(row.member.externalId)) listed.set(row.member.externalId, { row, seriesId: s.id });
    if (rows.some((r) => contentsWork(r)?.workId === workId)) lists.push({ seriesId: s.id, seriesName: s.name });
  }

  const own = authorsOf(db, workId);
  const stories: Story[] = [];
  const add = (key: string, s: { title: string; number: number | null; workId: number | null; listTitle?: string; authors?: string[]; seriesId?: number }) => {
    const there = stories.find((x) => (s.workId !== null && x.workId === s.workId)
      || ((s.workId === null || x.workId === null) && same(x.listTitle, s.title)));
    const held = s.workId === null ? undefined : db.select({ title: work.title, status: libraryEntry.status }).from(work)
      .leftJoin(libraryEntry, eq(libraryEntry.workId, work.id)).where(eq(work.id, s.workId)).get();
    const authors = s.authors?.length ? s.authors : s.workId === null ? [] : authorsOf(db, s.workId);
    const byline = authors.some((a) => !own.some((o) => same(a, o))) ? authors.join(", ") : null;
    if (there) {
      there.sources.push(key);
      there.number ??= s.number;
      there.seriesId ??= s.seriesId ?? null;
      // Typed as a plain story, and a library book by now.
      if (held && there.workId === null) Object.assign(there, { workId: s.workId, title: held.title, status: held.status, authors, byline });
      return;
    }
    stories.push({
      key, sources: [key], title: held?.title ?? s.title, number: s.number, workId: s.workId, status: held?.status ?? null,
      byline, listTitle: s.listTitle ?? s.title, authors, seriesId: s.seriesId ?? null,
    });
  };

  const numberInSeries = (id: number | null) => (id === null ? null : inSeries.map((s) =>
    db.select().from(seriesWork).where(eq(seriesWork.workId, id)).all().find((x) => x.seriesId === s.id)?.position).find((p) => p != null) ?? null);
  // Items first: a number typed for this list wins, and an item may give a typed story its library book.
  for (const i of db.select().from(collectionItem).where(eq(collectionItem.collectionWorkId, workId)).orderBy(collectionItem.id).all()) {
    if (i.workId !== workId) add(`item:${i.id}`, { title: i.title, number: i.position, workId: i.workId });
  }
  let unlisted = 0;
  for (const { hardcoverBookId: id } of db.select().from(collectionContent).where(eq(collectionContent.collectionWorkId, workId))
    .orderBy(collectionContent.hardcoverBookId).all()) {
    const on = listed.get(id);
    const held = workIdOfBook(db, id);
    if (held === workId) continue;
    if (!on && held === null) { unlisted++; continue; }
    add(`book:${id}`, {
      title: on ? rowTitle(on.row) : "", number: on ? rowNumber(on.row) : null, workId: held,
      ...(on ? { listTitle: on.row.member.title, authors: on.row.member.authors, seriesId: on.seriesId } : {}),
    });
  }
  for (const t of db.select().from(collectionStory).where(eq(collectionStory.collectionWorkId, workId)).orderBy(collectionStory.id).all()) {
    add(`typed:${t.id}`, { title: t.title, number: t.position, workId: null });
  }
  for (const s of stories) {
    s.number ??= numberInSeries(s.workId);
    s.listTitle ||= s.title;
  }
  stories.sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || a.title.localeCompare(b.title));
  return { stories, unlisted, lists };
}
