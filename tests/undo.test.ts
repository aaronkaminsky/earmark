import { eq, sql } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import { createTestDb, type Db } from "../app/db/client.server";
import {
  consumptionEvent, creator, edition, externalId, follow, followSuppression, importBatch, importItem, libraryEntry, release, series, seriesWork,
  undoAction, work, workCoverImage, workCreator,
} from "../app/db/schema";
import { deleteWork, ingestCandidate, mergeWorks, upsertLibraryEntry } from "../app/lib/catalog.server";
import { minutesAgo } from "../app/lib/ago";
import { deleteCreator, mergeCreators } from "../app/lib/creators.server";
import { noticeOf } from "../app/lib/save-notice";
import { deleteSeries, mergeDuplicateSeries, mergeSeries } from "../app/lib/series.server";
import { purgeUndo, recordUndo, undo, undoable } from "../app/lib/undo.server";

const T0 = Date.parse("2030-01-01T12:00:00Z");
const MINUTE = 60_000;

/** Every row of every table, apart from the undo records themselves. The search index is compared by its content. */
function dump(db: Db): Record<string, string[]> {
  const names = (db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .map((r) => r.name).filter((n) => !/^(sqlite_|search_index_|undo_action$|__drizzle)/.test(n));
  return Object.fromEntries(names.map((n) => [n, db.$client.prepare(`SELECT * FROM "${n}"`).all().map((r) => JSON.stringify(r)).sort()]));
}

/** The tables that can hold something about a book: by a foreign key to it or to its ISBNs, or by its plain number. */
function tablesAboutBooks(db: Db): string[] {
  const names = (db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
  const linked = names.filter((n) => (db.$client.pragma(`foreign_key_list("${n}")`) as { table: string }[]).some((f) => ["work", "edition"].includes(f.table)));
  return [...linked, "work", "external_id", "duplicate_dismissal", "library_entry_change"].sort();
}

let db: Db;
let n = 0;

/** A book with a row in every table that can say something about one. */
function fullBook(title: string, others: { seriesName?: string } = {}): number {
  n++;
  const { workId } = ingestCandidate(db, {
    provider: "openlibrary", externalId: `/works/OL${n}W`, title, authors: ["Shared Author", `Author ${n}`],
    isbns: [`97800000000${10 + n}`], seriesName: others.seriesName ?? "Shared Series", seriesPosition: n,
  });
  const run = (q: ReturnType<typeof sql>) => db.run(q);
  const [ed] = db.select().from(edition).where(eq(edition.workId, workId)).all();
  const [link] = db.select().from(seriesWork).where(eq(seriesWork.workId, workId)).all();
  db.update(work).set({
    description: `Plot ${n}`, descriptionSource: "user", subjects: `["tag ${n}"]`, pageCount: 100 + n,
    coverUrl: `/covers/${workId}?v=1`, coverSource: "upload", isCollection: true,
  }).where(eq(work.id, workId)).run();
  db.insert(workCoverImage).values({ workId, mime: "image/png", bytes: Buffer.from([0, 255, n]) }).run();
  db.insert(externalId).values({ entityType: "edition", entityId: ed.id, provider: "hardcover", value: `ED${n}` }).run();
  upsertLibraryEntry(db, workId, { status: "read", rating: 4, notes: `Notes ${n}` });
  db.insert(consumptionEvent).values({ workId, editionId: ed.id, source: "manual", occurredAt: "2021-04-03" }).run();
  const [batch] = db.insert(importBatch).values({ source: "sjpl" }).returning().all();
  db.insert(importItem).values({ batchId: batch.id, raw: "{}", workId, status: "auto" }).run();
  const other = ingestCandidate(db, { provider: "openlibrary", externalId: `/works/X${n}W`, title: `Other ${n}`, authors: ["Someone"], isbns: [] }).workId;
  run(sql`INSERT INTO duplicate_dismissal (work_a, work_b) VALUES (${workId}, ${other})`);
  run(sql`INSERT INTO pairing_rejection (work_id, hardcover_book_id) VALUES (${workId}, ${`HC${n}`})`);
  run(sql`INSERT INTO kept_position (series_id, work_id, hardcover_book_id, hardcover_position) VALUES (${link.seriesId}, ${workId}, ${`HC${n}`}, 9)`);
  run(sql`INSERT INTO unlisted_ok (series_id, work_id) VALUES (${link.seriesId}, ${workId})`);
  run(sql`INSERT INTO collection_content (collection_work_id, hardcover_book_id, created_at) VALUES (${workId}, ${`HC${n}`}, 'then')`);
  run(sql`INSERT INTO collection_story (collection_work_id, series_id, title, created_at) VALUES (${workId}, ${link.seriesId}, 'A story', 'then')`);
  run(sql`INSERT INTO collection_item (collection_work_id, title, work_id, created_at) VALUES (${workId}, 'Held', ${other}, 'then')`);
  run(sql`INSERT INTO collection_item (collection_work_id, title, work_id, created_at) VALUES (${other}, 'Holds it', ${workId}, 'then')`);
  return workId;
}

const remove = (id: number, now = T0) =>
  recordUndo(db, { label: `Removed ${id}`, path: `/works/${id}` }, () => deleteWork(db, id), now);
const merge = (keep: number, drop: number, now = T0) =>
  recordUndo(db, { label: `Merged ${drop}`, path: `/works/${drop}` }, () => mergeWorks(db, keep, drop), now);
const latest = (now = T0) => undoable(db, now)[0];
const entryOf = (id: number) => db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).get();

beforeEach(() => { db = createTestDb(); n = 0; });

test("a removed book comes back exactly as it was, whichever table held it", () => {
  const id = fullBook("Gone Soon");
  const before = dump(db);
  remove(id);
  const after = dump(db);
  expect(tablesAboutBooks(db).filter((t) => JSON.stringify(after[t]) === JSON.stringify(before[t]))).toEqual([]);
  expect(undo(db, latest().id, T0)).toEqual({ label: `Removed ${id}`, path: `/works/${id}` });
  expect(dump(db)).toEqual(before);
  expect(undoable(db, T0)).toEqual([]);
});

test("a merge is taken apart exactly, with both books full and with an empty one kept", () => {
  const a = fullBook("Kept"), b = fullBook("Dropped");
  const bare = ingestCandidate(db, { provider: "t", externalId: "BARE", title: "Bare", authors: [], isbns: [] }).workId;
  for (const keep of [a, bare]) {
    const before = dump(db);
    merge(keep, b);
    expect(dump(db)).not.toEqual(before);
    undo(db, latest().id, T0);
    expect(dump(db)).toEqual(before);
  }
});

test("several merges recorded together are one undo", () => {
  const a = fullBook("Kept"), b = fullBook("B"), c = fullBook("C");
  const before = dump(db);
  recordUndo(db, { label: "both", path: "/tidy" }, () => { mergeWorks(db, a, b); mergeWorks(db, a, c); }, T0);
  expect(undoable(db, T0)).toHaveLength(1);
  undo(db, latest().id, T0);
  expect(dump(db)).toEqual(before);
});

test("what changed after a merge stays, and the rest goes back", () => {
  const a = fullBook("Kept"), b = fullBook("Dropped");
  db.update(libraryEntry).set({ status: "want_to_read" }).where(eq(libraryEntry.workId, a)).run();
  merge(a, b);
  expect(entryOf(a)!.status).toBe("read");
  upsertLibraryEntry(db, a, { notes: "written since" });
  db.insert(consumptionEvent).values({ workId: a, source: "manual", occurredAt: "2029-12-31" }).run();
  undo(db, latest().id, T0);
  expect(entryOf(a)).toMatchObject({ notes: "written since", status: "want_to_read" });
  expect(entryOf(b)).toMatchObject({ notes: "Notes 2", status: "read" });
  expect(db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, a)).all().map((e) => e.occurredAt).sort()).toEqual(["2021-04-03", "2029-12-31"]);
});

test("a cover chosen since a merge keeps its own source", () => {
  const a = fullBook("Kept"), b = fullBook("Dropped");
  db.delete(workCoverImage).where(eq(workCoverImage.workId, a)).run();
  db.update(work).set({ coverUrl: null, coverSource: null }).where(eq(work.id, a)).run();
  merge(a, b);
  expect(db.select().from(work).where(eq(work.id, a)).get()!.coverSource).toBe("upload");
  db.update(work).set({ coverUrl: `/covers/${a}?v=99` }).where(eq(work.id, a)).run();
  undo(db, latest().id, T0);
  expect(db.select().from(work).where(eq(work.id, a)).get()).toMatchObject({ coverUrl: `/covers/${a}?v=99`, coverSource: "upload" });
});

test("overlapping actions are undone newest first; books that only share a series don't overlap", () => {
  const a = fullBook("A"), b = fullBook("B"), c = fullBook("C");
  const before = dump(db);
  merge(a, b);
  remove(a, T0 + 1);
  remove(c, T0 + 2);
  const [removedC, removedA, merged] = undoable(db, T0 + 3);
  expect([removedC.blockedBy, removedA.blockedBy, merged.blockedBy]).toEqual([null, null, `Removed ${a}`]);
  expect(() => undo(db, merged.id, T0 + 3)).toThrow(`Undo this first: Removed ${a}`);
  undo(db, removedA.id, T0 + 3);
  undo(db, merged.id, T0 + 3);
  undo(db, removedC.id, T0 + 3);
  expect(dump(db)).toEqual(before);
});

test("a link to something removed some other way is left out, and the rest comes back", () => {
  const id = fullBook("Gone Soon", { seriesName: "Doomed Series" });
  remove(id);
  const s = db.select().from(series).where(eq(series.name, "Doomed Series")).get()!;
  db.delete(series).where(eq(series.id, s.id)).run();
  undo(db, latest().id, T0);
  expect(entryOf(id)).toMatchObject({ status: "read", notes: "Notes 1" });
  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, id)).all()).toEqual([]);
  expect(db.$client.pragma("foreign_key_check")).toEqual([]);
});

test("undo refuses when the book has been added again, names it, and changes nothing", () => {
  const id = fullBook("Gone Soon");
  remove(id);
  ingestCandidate(db, { provider: "openlibrary", externalId: "/works/OL1W", title: "Gone Soon Again", authors: [], isbns: [] });
  const before = dump(db);
  expect(() => undo(db, latest().id, T0)).toThrow('"Gone Soon Again" is in the way');
  expect(dump(db)).toEqual(before);
  expect(undoable(db, T0)).toHaveLength(1);
});

test("an hour after the action it can't be undone, and the record is cleared away", () => {
  const a = fullBook("A"), b = fullBook("B");
  remove(a);
  const { id } = latest();
  expect(undoable(db, T0 + 59 * MINUTE)).toHaveLength(1);
  expect(undoable(db, T0 + 60 * MINUTE)).toEqual([]);
  expect(() => undo(db, id, T0 + 60 * MINUTE)).toThrow("can no longer be undone");
  remove(b, T0 + 61 * MINUTE);
  expect(db.select().from(undoAction).all().map((r) => r.label)).toEqual([`Removed ${b}`]);
  purgeUndo(db, T0 + 122 * MINUTE);
  expect(db.select().from(undoAction).all()).toEqual([]);
});

test("an action that fails or changes nothing records nothing", () => {
  const id = fullBook("A");
  const before = dump(db);
  expect(() => recordUndo(db, { label: "x", path: "/" }, () => { deleteWork(db, id); throw new Error("half way"); }, T0)).toThrow("half way");
  expect(dump(db)).toEqual(before);
  expect(recordUndo(db, { label: "x", path: "/" }, () => "answer", T0)).toBe("answer");
  expect(undoable(db, T0)).toEqual([]);
});

test("a restored book is found by search, and nothing else about releases moves", () => {
  const id = fullBook("Findable");
  const count = () => (db.$client.prepare("SELECT count(*) c FROM search_index WHERE search_index MATCH 'findable'").get() as { c: number }).c;
  expect(count()).toBe(1);
  remove(id);
  expect(count()).toBe(0);
  undo(db, latest().id, T0);
  expect(count()).toBe(1);
  expect(db.select().from(release).all()).toEqual([]);
});

test("the message shows once for something new, and never for one made a while ago", () => {
  const latest = { id: 7, label: 'Removed "X"', ageMs: 100 };
  expect(noticeOf({ count: 1, latest }, 6)).toEqual({ workId: "", text: 'Removed "X"', undoId: 7 });
  expect(noticeOf({ count: 1, latest }, 7)).toBeNull();
  expect(noticeOf({ count: 1, latest: { ...latest, ageMs: 60_000 } }, 6)).toBeNull();
  expect(noticeOf({ count: 0, latest: null }, 0)).toBeNull();
});

test("minutesAgo reads naturally", () => {
  expect([0, 59_999, MINUTE, 12.9 * MINUTE].map(minutesAgo)).toEqual(["just now", "just now", "1 minute ago", "12 minutes ago"]);
});

test("a number given to the kept book since a merge stays, and the other book gets its own back", () => {
  const b = fullBook("Dropped");
  const a = ingestCandidate(db, { provider: "t", externalId: "BARE", title: "Bare", authors: [], isbns: [] }).workId;
  const position = (id: number) => db.select().from(seriesWork).where(eq(seriesWork.workId, id)).get()?.position;
  merge(a, b);
  expect(position(a)).toBe(1);
  db.update(seriesWork).set({ position: 7 }).where(eq(seriesWork.workId, a)).run();
  undo(db, latest().id, T0);
  expect([position(a), position(b)]).toEqual([7, 1]);
});

test("a removed collection waits for a removed book it holds, and does without one gone for good", () => {
  const holder = ingestCandidate(db, { provider: "t", externalId: "HOLD", title: "Holder", authors: [], isbns: [] }).workId;
  const held = ingestCandidate(db, { provider: "t", externalId: "HELD", title: "Held", authors: [], isbns: [] }).workId;
  db.run(sql`INSERT INTO collection_item (collection_work_id, title, work_id, created_at) VALUES (${holder}, 'A story', ${held}, 'then')`);
  const items = () => db.$client.prepare("SELECT title, work_id FROM collection_item").all();
  remove(holder);
  remove(held, T0 + 1);
  expect(undoable(db, T0 + 1).map((u) => u.blockedBy)).toEqual([null, `Removed ${held}`]);
  undo(db, latest(T0 + 1).id, T0 + 1);
  deleteWork(db, held);
  undo(db, latest(T0 + 1).id, T0 + 1);
  expect(items()).toEqual([{ title: "A story", work_id: null }]);
});

test("a row that is there again already is left as it is", () => {
  db.run(sql`INSERT INTO duplicate_dismissal (work_a, work_b, created_at) VALUES (1, 2, 'then')`);
  recordUndo(db, { label: "x", path: "/" }, () => db.run(sql`DELETE FROM duplicate_dismissal`), T0);
  db.run(sql`INSERT INTO duplicate_dismissal (work_a, work_b, created_at) VALUES (1, 2, 'since')`);
  undo(db, latest().id, T0);
  expect(db.$client.prepare("SELECT created_at FROM duplicate_dismissal").pluck().all()).toEqual(["since"]);
});

/** Tables with a foreign key to `target`, directly or through what follows it, and those that name it by plain number. */
function tablesAbout(target: "series" | "creator", also: string[]): string[] {
  const names = db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[];
  const linked = names.filter((t) => (db.$client.pragma(`foreign_key_list("${t}")`) as { table: string }[]).some((f) => f.table === target));
  return [...linked, target, "follow", "follow_suppression", "release", ...also].sort();
}
const unchanged = (tables: string[], before: Record<string, string[]>, after: Record<string, string[]>) =>
  tables.filter((t) => JSON.stringify(before[t]) === JSON.stringify(after[t]));

/** Followed, turned down once as a suggestion, and with two finds: one of its own and one every followed thing here has. */
function followed(targetType: "series" | "creator", targetId: number): number {
  const [f] = db.insert(follow).values({ targetType, targetId, status: "archived", lastCheckedAt: `then ${targetId}` }).returning().all();
  db.insert(followSuppression).values({ targetType, targetId }).run();
  db.insert(release).values([
    { followId: f.id, title: "Shared find", provider: "t", providerRef: `S${f.id}`, matchKey: "shared", state: "dismissed" },
    { followId: f.id, title: "Own find", provider: "t", providerRef: `O${f.id}`, matchKey: `own ${f.id}` },
  ]).run();
  return f.id;
}

/** A series with a row in every table that can say something about one. `shared` is a book it has in common with others. */
function fullSeries(name: string, shared: number): number {
  const id = db.select().from(seriesWork).where(eq(seriesWork.workId, fullBook(`${name} 1`, { seriesName: name }))).get()!.seriesId;
  db.update(series).set({ hardcoverSeriesId: 900 + id, hardcoverName: name, hardcoverStatus: "manual", typeOwn: true }).where(eq(series.id, id)).run();
  db.insert(seriesWork).values({ seriesId: id, workId: shared, position: id, kind: "stories" }).run();
  db.run(sql`INSERT INTO series_member_shown (series_id, hardcover_book_id, created_at) VALUES (${id}, 'SHARED', ${`then ${id}`}), (${id}, ${`OWN${id}`}, 'then')`);
  followed("series", id);
  return id;
}

/** A creator with a row in every table that can say something about one, credited on `shared` too. */
function fullCreator(name: string, shared: number | null): number {
  const [c] = db.insert(creator).values({ name }).returning().all();
  db.insert(externalId).values({ entityType: "creator", entityId: c.id, provider: "openlibrary", value: `/authors/${c.id}` }).run();
  if (shared !== null) {
    const { workId } = ingestCandidate(db, { provider: "t", externalId: `C${c.id}`, title: `By ${name}`, authors: [], isbns: [] });
    db.insert(workCreator).values([{ workId, creatorId: c.id }, { workId: shared, creatorId: c.id }]).run();
  }
  followed("creator", c.id);
  return c.id;
}

test("a deleted series comes back exactly as it was, whichever table held it", () => {
  const id = fullSeries("Gone Soon", fullBook("Shared"));
  const before = dump(db);
  recordUndo(db, { label: "Deleted", path: `/series/${id}` }, () => deleteSeries(db, id), T0);
  expect(unchanged(tablesAbout("series", []), before, dump(db))).toEqual([]);
  undo(db, latest().id, T0);
  expect(dump(db)).toEqual(before);
});

test("a series merge is taken apart exactly, into a full series and into a bare one", () => {
  const shared = fullBook("Shared");
  const source = fullSeries("Dropped", shared), full = fullSeries("Kept", shared);
  const [bare] = db.insert(series).values({ name: "Bare" }).returning().all();
  for (const target of [full, bare.id]) {
    const before = dump(db);
    recordUndo(db, { label: "Merged", path: `/series/${source}` }, () => mergeSeries(db, target, source), T0);
    // Moving a follow to a series without one leaves its finds alone.
    expect(unchanged(tablesAbout("series", []), before, dump(db)).filter((t) => t !== "release" || target === full)).toEqual([]);
    undo(db, latest().id, T0);
    expect(dump(db)).toEqual(before);
  }
});

test("a deleted creator comes back exactly as it was", () => {
  const id = fullCreator("Gone Soon", null);
  const before = dump(db);
  recordUndo(db, { label: "Deleted", path: `/creators/${id}` }, () => deleteCreator(db, id), T0);
  // Only a creator with no books can be deleted.
  expect(unchanged(tablesAbout("creator", ["external_id"]), before, dump(db))).toEqual(["work_creator"]);
  undo(db, latest().id, T0);
  expect(dump(db)).toEqual(before);
});

test("a creator merge is taken apart exactly, into a full creator and into a bare one", () => {
  const shared = fullBook("Shared");
  const source = fullCreator("Dropped", shared), full = fullCreator("Kept", shared);
  const [bare] = db.insert(creator).values({ name: "Bare" }).returning().all();
  for (const target of [full, bare.id]) {
    const before = dump(db);
    recordUndo(db, { label: "Merged", path: `/creators/${source}` }, () => mergeCreators(db, target, source), T0);
    expect(unchanged(tablesAbout("creator", ["external_id"]), before, dump(db)).filter((t) => t !== "release" || target === full)).toEqual([]);
    undo(db, latest().id, T0);
    expect(dump(db)).toEqual(before);
  }
});

test("undoing a series merge keeps what was done to the kept series since, and does without a book removed since", () => {
  const books = [1, 2, 3].map((i) => ingestCandidate(db, {
    provider: "t", externalId: `M${i}`, title: `M${i}`, authors: [], isbns: [], seriesName: i < 3 ? "Dropped" : "Kept", seriesPosition: i,
  }).workId);
  const id = (name: string) => db.select().from(series).where(eq(series.name, name)).get()!.id;
  const [dropped, kept] = [id("Dropped"), id("Kept")];
  recordUndo(db, { label: "Merged", path: "/" }, () => mergeSeries(db, kept, dropped), T0);
  db.update(series).set({ name: "Kept, renamed" }).where(eq(series.id, kept)).run();
  db.update(seriesWork).set({ position: 30 }).where(eq(seriesWork.workId, books[2])).run();
  deleteWork(db, books[0]);
  undo(db, latest().id, T0);
  const links = (s: number) => db.select().from(seriesWork).where(eq(seriesWork.seriesId, s)).all().map((l) => [l.workId, l.position]);
  expect(links(dropped)).toEqual([[books[1], 2]]);
  expect(links(kept)).toEqual([[books[2], 30]]);
  expect(db.select().from(series).where(eq(series.id, kept)).get()!.name).toBe("Kept, renamed");
});

test("a book merged away after its series was waits its turn, and undoing both leaves nothing behind", () => {
  const a = fullBook("A", { seriesName: "Dropped" }), b = fullBook("B", { seriesName: "Elsewhere" }), c = fullBook("C", { seriesName: "Kept" });
  const of = (w: number) => db.select().from(seriesWork).where(eq(seriesWork.workId, w)).get()!.seriesId;
  const before = dump(db);
  recordUndo(db, { label: "Series", path: "/" }, () => mergeSeries(db, of(c), of(a)), T0);
  merge(b, a, T0 + 1);
  const [book, seriesMerge] = undoable(db, T0 + 1);
  expect(seriesMerge.blockedBy).toBe(book.label);
  undo(db, book.id, T0 + 1);
  undo(db, seriesMerge.id, T0 + 1);
  expect(dump(db)).toEqual(before);
});

test("undo refuses when a creator or series of that name has been added again, and names it", () => {
  const [c] = db.insert(creator).values({ name: "Back Again" }).returning().all();
  recordUndo(db, { label: "Creator", path: "/" }, () => deleteCreator(db, c.id), T0);
  db.insert(creator).values({ name: "Back Again" }).run();
  expect(() => undo(db, latest().id, T0)).toThrow('"Back Again" is in the way');
  const [s] = db.insert(series).values({ name: "Series Again" }).returning().all();
  recordUndo(db, { label: "Series", path: "/" }, () => deleteSeries(db, s.id), T0);
  db.insert(series).values({ name: "Series Again" }).run();
  const before = dump(db);
  expect(() => undo(db, latest().id, T0)).toThrow('"Series Again" is in the way');
  expect(dump(db)).toEqual(before);
});

test("the merging of duplicate series the app does by itself records nothing", () => {
  db.insert(series).values([{ name: "Twice" }, { name: "The Twice" }]).run();
  expect(mergeDuplicateSeries(db)).toBe(1);
  expect(undoable(db)).toEqual([]);
});
