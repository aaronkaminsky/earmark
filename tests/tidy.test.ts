import { beforeAll, expect, test } from "vitest";
import { createTestDb, getDb } from "../app/db/client.server";
import { creator, follow, importBatch, importItem, libraryEntry, release, series, seriesWork, work, workCreator } from "../app/db/schema";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { dismissDuplicate, findDuplicateWorkGroups } from "../app/lib/catalog.server";
import { ignoreGap, ignoreMissingNumbers, ignoreSameNumber, listDataGaps, tidyCount } from "../app/lib/tidy.server";

type TestDb = ReturnType<typeof createTestDb>;

beforeAll(() => {
  process.env.DATABASE_PATH = ":memory:";
});

function addWork(db: TestDb, title: string, o: { year?: number | null; creator?: boolean; mediaType?: "book" | "movie" | "tv" | "podcast" } = {}) {
  const [w] = db.insert(work).values({
    title, firstPublicationYear: o.year === undefined ? 2000 : o.year, mediaType: o.mediaType ?? "book",
  }).returning().all();
  if (o.creator !== false) {
    const name = `Author of ${title}`;
    const [c] = db.insert(creator).values({ name }).returning().all();
    db.insert(workCreator).values({ workId: w.id, creatorId: c.id }).run();
  }
  return w.id;
}

function addSeries(db: TestDb, name: string) {
  return db.insert(series).values({ name }).returning().all()[0].id;
}

function place(db: TestDb, seriesId: number, workId: number, position: number | null) {
  db.insert(seriesWork).values({ seriesId, workId, position }).run();
}

test("listDataGaps lists the three kinds and nothing else", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const a = addWork(db, "A");
  place(db, s, a, null);
  const b = addWork(db, "B", { creator: false });
  const c = addWork(db, "C", { year: null });
  const d = addWork(db, "D");
  place(db, s, d, 2);
  addWork(db, "E");

  const gaps = listDataGaps(db);
  expect(gaps.seriesPosition).toEqual([{ seriesId: s, seriesName: "S", workId: a, title: "A" }]);
  expect(gaps.noCreators).toEqual([{ workId: b, title: "B" }]);
  expect(gaps.noYear).toEqual([{ workId: c, title: "C", mediaType: "book" }]);
  expect(gaps.sameNumber).toEqual([]);
  expect(gaps.missingNumber).toEqual([]);
});

test("a movie or show with no creators is not a creator gap, but a missing year still is", () => {
  const db = createTestDb();
  const baseline = tidyCount(db);
  const book = addWork(db, "Plain Book", { creator: false });
  const movie = addWork(db, "Film", { creator: false, year: null, mediaType: "movie" });
  const show = addWork(db, "Show", { creator: false, year: null, mediaType: "tv" });
  const gaps = listDataGaps(db);
  expect(gaps.noCreators.map((g) => g.workId)).toEqual([book]);
  expect(gaps.noYear).toEqual([
    { workId: movie, title: "Film", mediaType: "movie" },
    { workId: show, title: "Show", mediaType: "tv" },
  ]);
  expect(tidyCount(db) - baseline).toBe(3);
});

test("listDataGaps orders by name then title, ignoring case", () => {
  const db = createTestDb();
  const sb = addSeries(db, "bravo");
  const sa = addSeries(db, "Alpha");
  place(db, sb, addWork(db, "x"), null);
  place(db, sa, addWork(db, "Zed"), null);
  place(db, sa, addWork(db, "apple"), null);
  addWork(db, "zeta", { year: null });
  addWork(db, "Alef", { year: null });

  const gaps = listDataGaps(db);
  expect(gaps.seriesPosition.map((g) => `${g.seriesName}/${g.title}`)).toEqual(["Alpha/apple", "Alpha/Zed", "bravo/x"]);
  expect(gaps.noYear.map((g) => g.title)).toEqual(["Alef", "zeta"]);
});

test("ignoring a gap hides only that gap", () => {
  const db = createTestDb();
  const s1 = addSeries(db, "S1");
  const s2 = addSeries(db, "S2");
  const f = addWork(db, "F", { creator: false, year: null });
  place(db, s1, f, null);
  place(db, s2, f, null);
  expect(listDataGaps(db).noCreators.map((g) => g.workId)).toEqual([f]);
  expect(listDataGaps(db).seriesPosition).toHaveLength(2);

  ignoreGap(db, "no_creators", f);
  let gaps = listDataGaps(db);
  expect(gaps.noCreators).toEqual([]);
  expect(gaps.noYear.map((g) => g.workId)).toEqual([f]);

  ignoreGap(db, "series_position", f, s1);
  gaps = listDataGaps(db);
  expect(gaps.seriesPosition.map((g) => [g.seriesId, g.workId])).toEqual([[s2, f]]);
});

test("ignoreGap is idempotent", () => {
  const db = createTestDb();
  const f = addWork(db, "F", { creator: false });
  ignoreGap(db, "no_creators", f);
  expect(() => ignoreGap(db, "no_creators", f)).not.toThrow();
  const rows = db.$client.prepare("SELECT kind, work_id, series_id FROM gap_ignore").all();
  expect(rows).toEqual([{ kind: "no_creators", work_id: f, series_id: 0 }]);
});

test("tidyCount sums duplicates, new releases, all suggestions and gaps", () => {
  const db = createTestDb();
  // one duplicate pair: same title and author
  const [dupAuthor] = db.insert(creator).values({ name: "Dup Author" }).returning().all();
  for (let i = 0; i < 2; i++) {
    const [w] = db.insert(work).values({ title: "Twin Book", firstPublicationYear: 2001 }).returning().all();
    db.insert(workCreator).values({ workId: w.id, creatorId: dupAuthor.id }).run();
  }
  // two new English releases on a followed series
  const followed = addSeries(db, "Followed");
  setSeriesFollowStatus(db, followed, "active");
  const [f] = db.select().from(follow).all();
  db.insert(release).values([
    { followId: f.id, title: "R1", provider: "s", providerRef: "r1", matchKey: "r1", language: "en" },
    { followId: f.id, title: "R2", provider: "s", providerRef: "r2", matchKey: "r2", language: null },
  ]).run();
  // six suggestable series: two read works each, unfollowed
  for (let i = 0; i < 6; i++) {
    const sid = addSeries(db, `Suggest ${i}`);
    for (let j = 0; j < 2; j++) {
      const w = addWork(db, `Sg ${i}-${j}`);
      place(db, sid, w, j + 1);
      db.insert(libraryEntry).values({ workId: w, status: "read" }).run();
    }
  }
  // two gaps
  addWork(db, "No creator", { creator: false });
  addWork(db, "No year", { year: null });

  const gaps = listDataGaps(db);
  const gapTotal = gaps.seriesPosition.length + gaps.noCreators.length + gaps.noYear.length;
  expect(gapTotal).toBeGreaterThanOrEqual(2);
  expect(tidyCount(db)).toBe(1 + 2 + 6 + gapTotal);
});

test("migration 0018 creates gap_ignore", () => {
  const cols = getDb().$client.prepare("PRAGMA table_info(gap_ignore)").all() as { name: string }[];
  expect(cols.map((c) => c.name)).toEqual(["kind", "work_id", "series_id", "created_at"]);
});

test("a membership with kind stories is not a position gap; main and unset still are", () => {
  const db = createTestDb();
  const sid = addSeries(db, "Kinded");
  const a = addWork(db, "Stories A");
  const b = addWork(db, "Main B");
  const c = addWork(db, "Unset C");
  db.insert(seriesWork).values([
    { seriesId: sid, workId: a, position: null, kind: "stories" },
    { seriesId: sid, workId: b, position: null, kind: "main" },
    { seriesId: sid, workId: c, position: null },
  ]).run();
  expect(listDataGaps(db).seriesPosition.map((g) => g.workId).sort()).toEqual([b, c].sort());
});

function twins(db: TestDb, n: number) {
  const [au] = db.insert(creator).values({ name: "Twin Author" }).returning().all();
  return Array.from({ length: n }, () => {
    const [w] = db.insert(work).values({ title: "Twin Book", firstPublicationYear: 2001 }).returning().all();
    db.insert(workCreator).values({ workId: w.id, creatorId: au.id }).run();
    return w.id;
  });
}

test("dismissing a 2-book duplicate group removes it", () => {
  const db = createTestDb();
  const [a, b] = twins(db, 2);
  expect(findDuplicateWorkGroups(db)).toHaveLength(1);
  dismissDuplicate(db, b, [a]);
  dismissDuplicate(db, a, [b]);
  expect(findDuplicateWorkGroups(db)).toHaveLength(0);
  expect(db.$client.prepare("SELECT work_a, work_b FROM duplicate_dismissal").all()).toEqual([{ work_a: a, work_b: b }]);
});

test("in a 3-book group, dismissing c from a and b keeps a and b", () => {
  const db = createTestDb();
  const [a, b, c] = twins(db, 3);
  dismissDuplicate(db, c, [a, b]);
  const groups = findDuplicateWorkGroups(db);
  expect(groups).toHaveLength(1);
  expect(groups[0].works.map((w) => w.id).sort()).toEqual([a, b].sort());
});

test("a group stays when one pair is dismissed but both still pair with a third", () => {
  const db = createTestDb();
  const [a, b, c] = twins(db, 3);
  dismissDuplicate(db, a, [b]);
  expect(findDuplicateWorkGroups(db)[0].works.map((w) => w.id).sort()).toEqual([a, b, c].sort());
});

function placeKind(db: TestDb, seriesId: number, workId: number, position: number | null, kind: "main" | "spinoff" | "stories" | "other" | null) {
  db.insert(seriesWork).values({ seriesId, workId, position, kind }).run();
}

test("two books at one number in a series are listed, with no kind counting as main", () => {
  const db = createTestDb();
  const s = addSeries(db, "Hellblazer");
  const a = addWork(db, "Rake");
  const b = addWork(db, "Last Man Standing");
  placeKind(db, s, a, 11, null);
  placeKind(db, s, b, 11, "main");
  expect(listDataGaps(db).sameNumber).toEqual([{ seriesId: s, seriesName: "Hellblazer", position: 11,
    books: [{ workId: b, title: "Last Man Standing" }, { workId: a, title: "Rake" }] }]);
});

test("a side story sharing a main book's number is not listed", () => {
  const db = createTestDb();
  const s = addSeries(db, "Saga");
  placeKind(db, s, addWork(db, "Main Two"), 2, null);
  placeKind(db, s, addWork(db, "Side Two"), 2, "spinoff");
  expect(listDataGaps(db).sameNumber).toEqual([]);
});

test("a book in two series at different numbers is not listed, and a decimal number clash is", () => {
  const db = createTestDb();
  const s1 = addSeries(db, "One");
  const s2 = addSeries(db, "Two");
  const shared = addWork(db, "Shared");
  placeKind(db, s1, shared, 1, null);
  placeKind(db, s2, shared, 3, null);
  placeKind(db, s2, addWork(db, "Half A"), 11.5, null);
  placeKind(db, s2, addWork(db, "Half B"), 11.5, null);
  expect(listDataGaps(db).sameNumber.map((g) => [g.seriesName, g.position])).toEqual([["Two", 11.5]]);
});

test("ignoring a clash hides it until another book joins that number", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const a = addWork(db, "A");
  const b = addWork(db, "B");
  placeKind(db, s, a, 4, null);
  placeKind(db, s, b, 4, null);
  ignoreSameNumber(db, s, 4);
  expect(listDataGaps(db).sameNumber).toEqual([]);
  placeKind(db, s, addWork(db, "C"), 4, null);
  expect(listDataGaps(db).sameNumber.map((g) => g.books.length)).toEqual([3]);
});

test("tidyCount includes same-number clashes", () => {
  const db = createTestDb();
  const s = addSeries(db, "S");
  const before = tidyCount(db);
  placeKind(db, s, addWork(db, "A"), 4, null);
  placeKind(db, s, addWork(db, "B"), 4, null);
  expect(tidyCount(db)).toBe(before + 1);
});

function followSeries(db: TestDb, id: number) {
  setSeriesFollowStatus(db, id, "active");
}

function numbered(db: TestDb, name: string, positions: number[], o: { follow?: boolean } = {}) {
  const s = addSeries(db, name);
  if (o.follow !== false) followSeries(db, s);
  positions.forEach((p, i) => placeKind(db, s, addWork(db, `${name} ${i}`), p, null));
  return s;
}

test("a followed series with 1, 2, 4 is missing 3", () => {
  const db = createTestDb();
  const s = numbered(db, "Gappy", [1, 2, 4]);
  expect(listDataGaps(db).missingNumber).toEqual([{ seriesId: s, seriesName: "Gappy", numbers: [3] }]);
});

test("an unfollowed or archived series is not checked", () => {
  const db = createTestDb();
  numbered(db, "Never", [1, 3], { follow: false });
  const b = numbered(db, "Archived", [1, 3]);
  setSeriesFollowStatus(db, b, "archived");
  expect(listDataGaps(db).missingNumber).toEqual([]);
});

test("a series starting at 2 is missing 1", () => {
  const db = createTestDb();
  numbered(db, "Late", [2, 3]);
  expect(listDataGaps(db).missingNumber.map((g) => g.numbers)).toEqual([[1]]);
});

test("a fractional number neither fills nor raises the top", () => {
  const db = createTestDb();
  const a = numbered(db, "A", [1, 2.5, 4]);
  numbered(db, "B", [1, 2, 3.5]);
  numbered(db, "C", [1, 2.5]);
  expect(listDataGaps(db).missingNumber).toEqual([
    { seriesId: a, seriesName: "A", numbers: [2, 3] },
  ]);
});

test("a side story doesn't fill a gap or raise the top; no kind counts as main", () => {
  const db = createTestDb();
  const s = addSeries(db, "Mixed");
  followSeries(db, s);
  placeKind(db, s, addWork(db, "One"), 1, null);
  placeKind(db, s, addWork(db, "Two"), 2, "spinoff");
  placeKind(db, s, addWork(db, "Three"), 3, "main");
  placeKind(db, s, addWork(db, "Five"), 5, "spinoff");
  expect(listDataGaps(db).missingNumber).toEqual([{ seriesId: s, seriesName: "Mixed", numbers: [2] }]);
});

test("a series with no numbers has no gap", () => {
  const db = createTestDb();
  numbered(db, "Bare", [null as unknown as number, null as unknown as number]);
  expect(listDataGaps(db).missingNumber).toEqual([]);
});

test("rows are ordered by series name, ignoring case", () => {
  const db = createTestDb();
  numbered(db, "Banana", [1, 3]);
  numbered(db, "apple", [1, 3]);
  expect(listDataGaps(db).missingNumber.map((g) => g.seriesName)).toEqual(["apple", "Banana"]);
});

test("ignoring hides the row until a further number goes missing, then lists them all", () => {
  const db = createTestDb();
  const s = numbered(db, "S", [1, 3]);
  ignoreMissingNumbers(db, s);
  expect(listDataGaps(db).missingNumber).toEqual([]);
  placeKind(db, s, addWork(db, "Five"), 5, null);
  expect(listDataGaps(db).missingNumber).toEqual([{ seriesId: s, seriesName: "S", numbers: [2, 4] }]);
});

test("filling an ignored number doesn't bring the row back", () => {
  const db = createTestDb();
  const s = numbered(db, "S", [1, 4]);
  ignoreMissingNumbers(db, s);
  placeKind(db, s, addWork(db, "Two"), 2, null);
  expect(listDataGaps(db).missingNumber).toEqual([]);
});

test("tidyCount counts one per series with missing numbers", () => {
  const db = createTestDb();
  const before = tidyCount(db);
  numbered(db, "S", [1, 4]);
  expect(tidyCount(db)).toBe(before + 1);
});

test("tidyCount rises by one per scan waiting for review, and ignores a fully added scan", () => {
  const db = createTestDb();
  const baseline = tidyCount(db);
  const scan = (statuses: string[]) => {
    const [b] = db.insert(importBatch).values({ source: "photo" }).returning().all();
    statuses.forEach((status, i) => {
      db.insert(importItem).values({ batchId: b.id, raw: JSON.stringify({ title: `T${i}`, authors: [] }), status: status as never }).run();
    });
  };
  scan(["resolved", "auto"]);
  expect(tidyCount(db)).toBe(baseline);
  scan(["resolved", "needs_review", "unresolved"]);
  expect(tidyCount(db)).toBe(baseline + 1);
});

test("a book waiting to be published carries its release date", () => {
  const db = createTestDb();
  db.insert(work).values({ title: "Due", unpublished: true, firstPublicationYear: 2099, releaseDate: "2099-05-04" }).run();
  expect(listDataGaps(db).waiting).toEqual([expect.objectContaining({ title: "Due", year: 2099, releaseDate: "2099-05-04" })]);
});
