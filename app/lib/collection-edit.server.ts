import { and, eq, max } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { collectionContent, collectionItem, collectionStory, consumptionEvent, libraryEntry, series, work } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import { Refused, type EditResult, type Fields } from "./book-edits";
import { positionFrom } from "./book-edits.server";
import { addBookByHand, deleteWork, findWorkByMatchKey, upsertLibraryEntry } from "./catalog.server";
import { finishAdded, type StatusWas } from "./collection-finish.server";
import { authorsOf, collectionListing, type Story } from "./collection-listing.server";
import { hardcoverErrorMessage } from "./hardcover-link.server";
import { isLibraryStatus } from "./library-status";
import { READING_SQL, WATCHING_SQL } from "./media";
import { matchKey } from "./normalize";
import { undoStatuses } from "./read-dates.server";
import { familyOf } from "./series-type.server";
import { addSeriesMember, CompareError } from "./series-compare.server";

export const COLLECTION_INTENTS: ReadonlySet<string> = new Set([
  "add_story", "remove_story", "restore_stories", "add_story_to_library", "undo_story_book", "restore_statuses",
]);

type Work = typeof work.$inferSelect;
export type BookLabel = { id: number; title: string; label: string };
const lower = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** The library's other books of this one's kind (anything you read, for a book), each by a name no other has: its title, then with author, year or number. */
export function bookLabels(db: Db, workId: number): BookLabel[] {
  const rows = db.$client.prepare(
    `SELECT w.id, w.title, w.first_publication_year year,
       (SELECT c.name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id WHERE wc.work_id = w.id ORDER BY wc.role <> 'author', c.id LIMIT 1) author
     FROM work w WHERE w.id <> ? AND (CASE WHEN w.media_type IN ${READING_SQL} THEN 'reading' WHEN w.media_type IN ${WATCHING_SQL} THEN 'watching' ELSE w.media_type END) = ? ORDER BY w.title, w.id`,
  ).all(workId, familyOf(db.select({ t: work.mediaType }).from(work).where(eq(work.id, workId)).get()?.t ?? "book")) as { id: number; title: string; year: number | null; author: string | null }[];
  const names = rows.map((r) => {
    const by = [r.author, r.year].filter(Boolean).join(", ");
    return [r.title, r.author ? `${r.title} (${r.author})` : r.title, by ? `${r.title} (${by})` : r.title, `${r.title} (book ${r.id})`];
  });
  const uses = [0, 1, 2].map((i) => {
    const n = new Map<string, number>();
    for (const x of names) n.set(lower(x[i]), (n.get(lower(x[i])) ?? 0) + 1);
    return n;
  });
  return rows.map((r, k) => ({ id: r.id, title: r.title, label: names[k].find((x, i) => i === 3 || uses[i].get(lower(x)) === 1)! }));
}

const wasFrom = (form: FormData): StatusWas[] => {
  const was: unknown = JSON.parse(String(form.get("was") ?? "[]"));
  if (!Array.isArray(was) || !was.every((w) => Number.isInteger(w?.workId) && (w.status === null || isLibraryStatus(w.status)))) throw new Refused("That can't be undone.");
  return was as StatusWas[];
};
const withWas = (undo: Fields, was: StatusWas[]): Fields => (was.length ? { ...undo, was: JSON.stringify(was) } : undo);

async function addStory(db: Db, source: SeriesSource | null, w: Work, form: FormData): Promise<EditResult> {
  const name = String(form.get("name") ?? "").trim().replace(/\s+/g, " ");
  if (!name) throw new Refused("Enter a title.");
  const position = positionFrom(form.get("position"));
  const labels = bookLabels(db, w.id);
  const found = labels.find((l) => lower(l.label) === lower(name));
  if (!found && labels.some((l) => lower(l.title) === lower(name))) {
    throw new Refused(`Several of your books are called “${name}”. Choose one of the suggestions.`);
  }
  const { stories, lists } = await collectionListing(db, source, w.id);
  const title = found?.title ?? name;
  if (stories.some((s) => (found ? s.workId === found.id : lower(s.title) === lower(title)))) throw new Refused(`“${title}” is already on the list.`);
  return db.transaction((): EditResult => {
    if (!w.isCollection) db.update(work).set({ isCollection: true }).where(eq(work.id, w.id)).run();
    const row = { collectionWorkId: w.id, title, position, createdAt: new Date().toISOString() };
    // A story that is no book of its own joins the ones typed on the series page, when that page lists this collection's.
    const key = !found && lists.length
      ? `typed:${db.insert(collectionStory).values({ ...row, seriesId: lists[0].seriesId }).returning().get().id}`
      : `item:${db.insert(collectionItem).values({ ...row, workId: found?.id ?? null }).returning().get().id}`;
    const was = found ? finishAdded(db, w.id, [found.id]) : [];
    return { ok: true, saved: `${title} added${was.length ? " and marked Read" : ""}`, undo: withWas({ intent: "remove_story", key }, was) };
  });
}

async function storyBy(db: Db, source: SeriesSource | null, w: Work, form: FormData): Promise<Story> {
  const key = String(form.get("key"));
  const story = (await collectionListing(db, source, w.id)).stories.find((s) => s.sources.includes(key));
  if (!story) throw new Refused("That story is no longer on the list. Reload the page.");
  return story;
}

type Removed = {
  books: string[]; typed: { seriesId: number; title: string; position: number | null }[];
  items: { title: string; position: number | null; workId: number | null }[];
};

/** Takes the story off the list, wherever it is recorded. The book itself, if it is one, stays. */
async function removeStory(db: Db, source: SeriesSource | null, w: Work, form: FormData): Promise<EditResult> {
  const story = await storyBy(db, source, w, form);
  const removed: Removed = { books: [], typed: [], items: [] };
  return db.transaction((): EditResult => {
    for (const s of story.sources) {
      const [kind, id] = [s.slice(0, s.indexOf(":")), s.slice(s.indexOf(":") + 1)];
      if (kind === "book") {
        db.delete(collectionContent).where(and(eq(collectionContent.collectionWorkId, w.id), eq(collectionContent.hardcoverBookId, id))).run();
        removed.books.push(id);
      } else if (kind === "typed") {
        const { seriesId, title, position } = db.delete(collectionStory).where(eq(collectionStory.id, Number(id))).returning().get()!;
        removed.typed.push({ seriesId, title, position });
      } else {
        const { title, position, workId } = db.delete(collectionItem).where(eq(collectionItem.id, Number(id))).returning().get()!;
        removed.items.push({ title, position, workId });
      }
    }
    undoStatuses(db, w.id, wasFrom(form));
    return { ok: true, saved: `${story.title} taken off the list`, undo: { intent: "restore_stories", rows: JSON.stringify(removed) } };
  });
}

function restoreStories(db: Db, w: Work, form: FormData): EditResult {
  const rows = JSON.parse(String(form.get("rows"))) as Removed;
  const row = { collectionWorkId: w.id, createdAt: new Date().toISOString() };
  const exists = (table: typeof work | typeof series, id: number) => !!db.select({ id: table.id }).from(table).where(eq(table.id, id)).get();
  db.transaction(() => {
    for (const hardcoverBookId of rows.books) db.insert(collectionContent).values({ ...row, hardcoverBookId }).onConflictDoNothing().run();
    for (const { seriesId, title, position } of rows.typed) if (exists(series, seriesId)) db.insert(collectionStory).values({ ...row, seriesId, title, position }).run();
    for (const { title, position, workId } of rows.items) {
      db.insert(collectionItem).values({ ...row, title, position, workId: workId !== null && exists(work, workId) ? workId : null }).run();
    }
  });
  return { ok: true, saved: "Story put back" };
}

/** Makes a story a library book of its own, Want to read unless the collection is Read. A book already there is used. */
async function addStoryToLibrary(db: Db, source: SeriesSource | null, w: Work, form: FormData): Promise<EditResult> {
  const story = await storyBy(db, source, w, form);
  if (story.workId !== null) throw new Refused("That story is already in your library.");
  const newest = db.select({ id: max(work.id) }).from(work).get()?.id ?? 0;
  const bookId = story.sources.find((s) => s.startsWith("book:"))?.slice("book:".length);
  let workId: number;
  if (bookId && story.seriesId !== null && source) {
    workId = await addSeriesMember(db, source, story.seriesId, bookId, "want_to_read");
  } else {
    const authors = authorsOf(db, w.id);
    const there = findWorkByMatchKey(db, matchKey(story.title, authors[0]), (id) => id === w.id);
    workId = db.transaction(() => {
      const id = there ?? addBookByHand(db, { title: story.title, authors, year: null, isbn: null, status: "want_to_read", seriesId: null, position: null }).workId;
      if (!db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).get()) upsertLibraryEntry(db, id, { status: "want_to_read" });
      const item = story.sources.find((s) => s.startsWith("item:"));
      if (item) db.update(collectionItem).set({ workId: id }).where(eq(collectionItem.id, Number(item.slice("item:".length)))).run();
      // The same title as the typed story, so the list shows the two as one.
      else db.insert(collectionItem).values({ collectionWorkId: w.id, title: story.title, position: story.number, workId: id, createdAt: new Date().toISOString() }).run();
      return id;
    });
  }
  const created = workId > newest;
  const was = db.transaction(() => finishAdded(db, w.id, [workId]));
  // A book that was there already is now linked to its Hardcover match, which is right whatever happens to the list.
  const undo = created || !bookId ? withWas({ intent: "undo_story_book", workId: String(workId), ...(created ? { created: "1" } : {}) }, was) : undefined;
  return { ok: true, saved: created ? `${story.title} added to your library${was.length ? " as Read" : ""}` : `${story.title} was in your library already, and is now linked`, undo };
}

function undoStoryBook(db: Db, w: Work, form: FormData): EditResult {
  const workId = Number(form.get("workId"));
  const mine = and(eq(collectionItem.collectionWorkId, w.id), eq(collectionItem.workId, workId));
  db.transaction(() => {
    undoStatuses(db, w.id, wasFrom(form));
    for (const i of db.select().from(collectionItem).where(mine).all()) {
      const typed = db.select().from(collectionStory).where(eq(collectionStory.collectionWorkId, w.id)).all().some((t) => lower(t.title) === lower(i.title));
      if (typed) db.delete(collectionItem).where(eq(collectionItem.id, i.id)).run();
      else db.update(collectionItem).set({ workId: null }).where(eq(collectionItem.id, i.id)).run();
    }
    const e = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get();
    const used = e?.rating != null || !!e?.notes || !!db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).get();
    if (form.get("created") === "1" && e && !used) deleteWork(db, workId);
  });
  return { ok: true, saved: "Undone" };
}

/** Saves a change to what a collection holds, from its own page (see COLLECTION_INTENTS). */
export async function saveStoryEdit(db: Db, source: SeriesSource | null, workId: number, form: FormData): Promise<EditResult> {
  try {
    const w = db.select().from(work).where(eq(work.id, workId)).get();
    if (!w) throw new Refused("This book is no longer in your library.");
    switch (form.get("intent")) {
      case "add_story": return await addStory(db, source, w, form);
      case "remove_story": return await removeStory(db, source, w, form);
      case "restore_stories": return restoreStories(db, w, form);
      case "add_story_to_library": return await addStoryToLibrary(db, source, w, form);
      case "undo_story_book": return undoStoryBook(db, w, form);
      default:
        undoStatuses(db, w.id, wasFrom(form));
        return { ok: true, saved: "Undone" };
    }
  } catch (e) {
    if (e instanceof Refused || (e instanceof CompareError && e.userFacing)) return { error: e.message };
    if (form.get("intent") !== "add_story_to_library") throw e;
    console.error("adding a story to the library failed:", e);
    return { error: hardcoverErrorMessage(e) };
  }
}
