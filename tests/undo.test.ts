import { eq, sql } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import { createTestDb, type Db } from "../app/db/client.server";
import {
  consumptionEvent, edition, externalId, importBatch, importItem, libraryEntry, release, series, seriesWork, undoAction, work, workCoverImage,
} from "../app/db/schema";
import { deleteWork, ingestCandidate, mergeWorks, upsertLibraryEntry } from "../app/lib/catalog.server";
import { minutesAgo } from "../app/lib/ago";
import { noticeOf } from "../app/lib/save-notice";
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
