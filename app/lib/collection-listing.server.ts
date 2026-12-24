import type { Db } from "../db/client.server";
import type { SeriesSource } from "../providers/types";
import { collectionContents } from "./collection-contents.server";
import { collectionStories } from "./collection-stories.server";
import { loadComparison } from "./series-compare.server";
import { contentsWork } from "./series-contents";
import { allRows, rowNumber, rowTitle } from "./series-standing";

export type ListedBook = {
  key: string; title: string; number: number | null; workId: number | null;
  /** Hardcover's title and authors, for matching; a typed story has its own title and no authors. */
  listTitle: string; authors: string[];
};
export type CollectionListing = {
  seriesId: number; seriesName: string; books: ListedBook[];
  /** The series page offers its Contents dialog for this book. */
  editable: boolean;
};

/**
 * What a collection holds, per series it is in: the ticked books and the typed stories, by number then title. Reads
 * the cached Hardcover lists only; without one, just the typed stories. A series with nothing to list or edit is left out.
 */
export async function collectionListing(
  db: Db, source: SeriesSource | null, workId: number, inSeries: readonly { id: number; name: string }[],
): Promise<CollectionListing[]> {
  const ticked = new Set(collectionContents(db, [workId])[workId] ?? []);
  const out: CollectionListing[] = [];
  for (const s of inSeries) {
    const gc = source ? await loadComparison(db, source, s.id, { cacheOnly: true }) : null;
    const rows = gc ? allRows(gc) : [];
    const books = rows.filter((r) => ticked.has(r.member.externalId)).map((r): ListedBook => ({
      key: r.member.externalId, title: rowTitle(r), number: rowNumber(r),
      workId: r.kind === "owned" || r.kind === "assumed" ? r.work.workId : r.kind === "duplicate" ? r.works[0].workId : null,
      listTitle: r.member.title, authors: r.member.authors,
    }));
    for (const st of collectionStories(db, s.id, [workId])[workId] ?? []) {
      books.push({ key: `typed:${st.id}`, title: st.title, number: st.position, workId: null, listTitle: st.title, authors: [] });
    }
    books.sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || a.title.localeCompare(b.title));
    const editable = rows.some((r) => contentsWork(r)?.workId === workId);
    if (books.length || editable) out.push({ seriesId: s.id, seriesName: s.name, books, editable });
  }
  return out;
}
