import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { createTestDb, getDb } from "../app/db/client.server";
import { consumptionEvent, creator, edition, follow, libraryEntry, release, series, seriesWork, work } from "../app/db/schema";
import { deleteWork, ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { nextUpWidget, readingNow, recentlyChanged } from "../app/lib/dashboard.server";
import { setCreatorFollowStatus, setSeriesFollowStatus, suggestedFollows, suppressSeriesSuggestion } from "../app/lib/follows.server";
import { setSeriesKind } from "../app/lib/series.server";
import { matchKey } from "../app/lib/normalize";
import { latestNewReleases, newReleaseCount, newReleasesBySeries, runReleaseCheck } from "../app/lib/releases.server";
import type { GroupedMember, SeriesGrouping } from "../app/lib/series-groups";
import type { SeriesMember, SeriesSource, WorkCandidate } from "../app/providers/types";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

function seedSeries(db: ReturnType<typeof createTestDb>, name: string, titles: string[], readUpTo: number) {
  for (const [i, title] of titles.entries()) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `${name}-${i}`, title, authors: [], isbns: [],
      seriesName: name, seriesPosition: i + 1,
    });
    if (i < readUpTo) upsertLibraryEntry(db, workId, { status: "read" });
  }
  return db.select().from(series).all().find((s) => s.name === name)!.id;
}

test("nextUpWidget returns next unread per active follow only", async () => {
  const db = createTestDb();
  const a = seedSeries(db, "Alpha", ["A1", "A2"], 1);
  const b = seedSeries(db, "Beta", ["B1", "B2"], 2);
  const c = seedSeries(db, "Gamma", ["G1", "G2"], 1);
  setSeriesFollowStatus(db, a, "active");
  setSeriesFollowStatus(db, b, "active");
  setSeriesFollowStatus(db, c, "archived");
  const rows = await nextUpWidget(db, null);
  expect(rows).toEqual([{
    seriesId: a, seriesName: "Alpha", workId: expect.any(Number), title: "A2", kind: "main", groupName: null,
    bookId: null, status: null, read: 1, total: 2, coverUrl: null, mediaType: "book", band: "default", priority: null,
  }]);
});

const hcMember = (id: string, title: string, position: number | null): SeriesMember =>
  ({ externalId: id, title, authors: ["Dash Author"], position, releaseDate: null, releaseYear: 2001 });
const grouped = (m: SeriesMember, group: "main" | "stories"): GroupedMember =>
  ({ ...m, group, groupName: null, groupPosition: null, tags: [], compilation: false, anthology: false });

function groupingSource(byId: Record<string, SeriesGrouping>, seen: unknown[] = []): SeriesSource {
  return {
    name: "stub",
    async booksByIsbn() { return new Map(); },
    async listMembers() { return undefined; },
    async listGrouping(id, opts) { seen.push(opts); return byId[id]; },
    async findSeries() { return null; },
  };
}

function matchSeries(db: ReturnType<typeof createTestDb>, id: number, hcId: number) {
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: hcId, hardcoverName: "x", hardcoverSlug: "x" })
    .where(eq(series.id, id)).run();
}

test("nextUpWidget lists main-series books first, then also-unread, even when seeded also-first", async () => {
  const db = createTestDb();
  // Done is followed first, so it would sort first without the kind ordering.
  const done = seedSeries(db, "Done Saga", ["D1"], 1);
  const live = seedSeries(db, "Live Saga", ["L1", "L2"], 1);
  matchSeries(db, done, 501);
  matchSeries(db, live, 502);
  setSeriesFollowStatus(db, done, "active");
  setSeriesFollowStatus(db, live, "active");
  const d1 = hcMember("H-D1", "D1", 1);
  const story = { ...hcMember("H-DS", "Unread Story", null), coverUrl: "https://hc/story.jpg" };
  const l1 = hcMember("H-L1", "L1", 1);
  const l2 = hcMember("H-L2", "L2", 2);
  const seen: unknown[] = [];
  const source = groupingSource({
    "501": { groups: [{ kind: "main", name: null, members: [grouped(d1, "main")] },
      { kind: "stories", name: null, members: [grouped(story, "stories")] }], hidden: [], tagged: [] },
    "502": { groups: [{ kind: "main", name: null, members: [grouped(l1, "main"), grouped(l2, "main")] }], hidden: [], tagged: [] },
  }, seen);
  const rows = await nextUpWidget(db, source);
  expect(rows.map((r) => [r.kind, r.title, r.seriesName, r.groupName])).toEqual([
    ["main", "L2", "Live Saga", null],
    ["also", "Unread Story", "Done Saga", "Short stories & novellas"],
  ]);
  expect(rows[1].workId).toBeNull();
  // A Hardcover-only next book shows Hardcover's cover.
  expect(rows[1].coverUrl).toBe("https://hc/story.jpg");
  expect(rows[0].workId).toEqual(expect.any(Number));
  expect([rows[0].bookId, rows[0].read, rows[0].total]).toEqual(["H-L2", 1, 2]);
  expect([rows[1].bookId, rows[1].status, rows[1].read, rows[1].total]).toEqual(["H-DS", null, 0, 1]);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((o) => (o as { cacheOnly: boolean }).cacheOnly === true)).toBe(true);
});

test("positive control: an unmatched or uncached followed series falls back to library progress as main", async () => {
  const db = createTestDb();
  const unmatched = seedSeries(db, "Plain Saga", ["P1", "P2"], 1);
  const uncached = seedSeries(db, "Uncached Saga", ["U1", "U2"], 1);
  matchSeries(db, uncached, 503);
  setSeriesFollowStatus(db, unmatched, "active");
  setSeriesFollowStatus(db, uncached, "active");
  const rows = await nextUpWidget(db, groupingSource({}));
  expect(rows.map((r) => [r.kind, r.title])).toEqual([["main", "P2"], ["main", "U2"]]);
});

test("nextUpWidget orders each kind by last read, most recent first", async () => {
  const db = createTestDb();
  // Names sort opposite to recency, so a name order would fail.
  const readAt = (title: string, at: string) => {
    const workId = db.select().from(work).where(eq(work.title, title)).get()!.id;
    db.insert(consumptionEvent).values({ workId, source: "manual", occurredAt: at }).run();
  };
  const oldMain = seedSeries(db, "A Old Main", ["AM1", "AM2"], 1);
  const newMain = seedSeries(db, "B New Main", ["BM1", "BM2"], 1);
  const oldDone = seedSeries(db, "C Old Done", ["CD1"], 1);
  const newDone = seedSeries(db, "D New Done", ["DD1"], 1);
  readAt("AM1", "2020-01-01");
  readAt("BM1", "2024-01-01");
  readAt("CD1", "2019-01-01");
  readAt("DD1", "2023-01-01");
  matchSeries(db, oldDone, 601);
  matchSeries(db, newDone, 602);
  for (const id of [oldMain, newMain, oldDone, newDone]) setSeriesFollowStatus(db, id, "active");
  const doneGrouping = (main: string, story: string): SeriesGrouping => ({
    groups: [{ kind: "main", name: null, members: [grouped(hcMember(`H-${main}`, main, 1), "main")] },
      { kind: "stories", name: null, members: [grouped(hcMember(`H-${story}`, story, null), "stories")] }],
    hidden: [], tagged: [],
  });
  const source = groupingSource({ "601": doneGrouping("CD1", "C Story"), "602": doneGrouping("DD1", "D Story") });
  const rows = await nextUpWidget(db, source);
  expect(rows.map((r) => [r.kind, r.seriesName])).toEqual([
    ["main", "B New Main"], ["main", "A Old Main"], ["also", "D New Done"], ["also", "C Old Done"],
  ]);
});

test("latestNewReleases returns new-state releases with series names", async () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Dresden", ["Storm Front", "Fool Moon"], 2);
  setSeriesFollowStatus(db, sid, "active");
  const candidate: WorkCandidate = {
    provider: "stub", externalId: "N1", title: "Dresden Twelve Months", authors: [], isbns: [], seriesName: "Dresden",
  };
  await runReleaseCheck(db, [{
    name: "stub",
    async searchWorks() { return [candidate]; },
    async lookupByIsbn() { return null; },
  }]);
  const rows = latestNewReleases(db);
  expect(rows).toEqual([]);
});

test("library loader returns rows", async () => {
  const db = getDb();
  seedSeries(db, "LoaderSeries", ["L1", "L2"], 1);
  const { loader } = await import("../app/routes/_app.library");
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  const data = await (loader as any)({
    request: new Request("http://x/library", { headers: { Cookie: cookie } }),
  });
  expect(data.rows.map((r: any) => r.title)).toContain("L1");
});

test("latestNewReleases surfaces directly inserted new releases", () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Direct", ["D1", "D2"], 2);
  setSeriesFollowStatus(db, sid, "active");
  const [f] = db.select().from(follow).all();
  db.insert(release).values({ followId: f.id, title: "D3", provider: "s", providerRef: "d3" }).run();
  expect(latestNewReleases(db).map((r) => r.title)).toEqual(["D3"]);
});

test("non-English releases are excluded from the dashboard count and list", () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Dune", ["D1", "D2"], 2);
  setSeriesFollowStatus(db, sid, "active");
  const [f] = db.select().from(follow).all();
  const base = { followId: f.id, provider: "stub", state: "new" as const };
  db.insert(release).values([
    { ...base, title: "English One", providerRef: "R-EN", language: "en", matchKey: matchKey("English One") },
    { ...base, title: "Unknown Language", providerRef: "R-NULL", language: null, matchKey: matchKey("Unknown Language") },
    { ...base, title: "Der Wüstenplanet", providerRef: "R-DE", language: "de", matchKey: matchKey("Der Wüstenplanet") },
  ]).run();

  // "en" and NULL both count; only the German one is excluded
  expect(newReleaseCount(db)).toBe(2);
  expect(latestNewReleases(db).map((r) => r.title).sort())
    .toEqual(["English One", "Unknown Language"]);
});

test("dashboard dismiss suppresses a suggestion without creating a follow", async () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Dismissable", ["D1", "D2"], 2);
  suppressSeriesSuggestion(db, sid);

  expect(suggestedFollows(db).map((s) => s.seriesId)).not.toContain(sid);
  expect(db.select().from(follow).all()).toHaveLength(0);
});

test("a creator-follow release counts and appears in the dashboard's new-releases list", () => {
  const db = createTestDb();
  const [c] = db.insert(creator).values({ name: "Dashboard Author" }).returning().all();
  setCreatorFollowStatus(db, c.id, "active");
  const [f] = db.select().from(follow).all();
  db.insert(release).values({
    followId: f.id, title: "Authored Thing", provider: "stub", providerRef: "DA-1",
    matchKey: matchKey("Authored Thing", "Dashboard Author"), state: "new",
  }).run();

  expect(newReleaseCount(db)).toBe(1);
  const rows = latestNewReleases(db);
  expect(rows.map((r) => r.title)).toContain("Authored Thing");
  expect(rows.find((r) => r.title === "Authored Thing")?.targetName).toBe("Dashboard Author");
});

test("a source that throws for one series falls back to library progress for it; others still group", async () => {
  const db = createTestDb();
  const bad = seedSeries(db, "Bad Saga", ["B1", "B2"], 1);
  const good = seedSeries(db, "Good Saga", ["G1", "G2"], 2);
  matchSeries(db, bad, 601);
  matchSeries(db, good, 602);
  setSeriesFollowStatus(db, bad, "active");
  setSeriesFollowStatus(db, good, "active");
  const source = groupingSource({
    "602": { groups: [{ kind: "main", name: null, members: [grouped(hcMember("H-G1", "G1", 1), "main"), grouped(hcMember("H-G2", "G2", 2), "main")] },
      { kind: "stories", name: null, members: [grouped(hcMember("H-GS", "Good Story", null), "stories")] }], hidden: [], tagged: [] },
  });
  const inner = source.listGrouping!;
  source.listGrouping = async (id, opts) => { if (id === "601") throw new Error("corrupt cache"); return inner(id, opts); };
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const rows = await nextUpWidget(db, source);
    expect(rows.map((r) => [r.kind, r.title, r.seriesName])).toEqual([
      ["main", "B2", "Bad Saga"], ["also", "Good Story", "Good Saga"],
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test("nextUpWidget reports the next work's status", async () => {
  const db = createTestDb();
  const s = seedSeries(db, "Wanted Saga", ["W1", "W2"], 1);
  const w2 = db.select().from(work).where(eq(work.title, "W2")).get()!.id;
  upsertLibraryEntry(db, w2, { status: "want_to_read" });
  setSeriesFollowStatus(db, s, "active");
  const [row] = await nextUpWidget(db, null);
  expect([row.title, row.status, row.read, row.total]).toEqual(["W2", "want_to_read", 1, 2]);
});

const plainWork = (db: ReturnType<typeof createTestDb>, title: string, extra: Partial<WorkCandidate> = {}) =>
  ingestCandidate(db, { provider: "t", externalId: title, title, authors: [], isbns: [], ...extra }).workId;
const setStamps = (db: ReturnType<typeof createTestDb>, workId: number, createdAt: string, updatedAt: string) =>
  db.update(libraryEntry).set({ createdAt, updatedAt }).where(eq(libraryEntry.workId, workId)).run();

test("readingNow lists in-progress books with series, newest change first", () => {
  const db = createTestDb();
  const solo = plainWork(db, "Solo Read");
  const inSeries = plainWork(db, "Series Read", { seriesName: "Reading Saga", seriesPosition: 2 });
  const done = plainWork(db, "Done Read");
  upsertLibraryEntry(db, solo, { status: "in_progress" });
  upsertLibraryEntry(db, inSeries, { status: "in_progress" });
  upsertLibraryEntry(db, done, { status: "read" });
  setStamps(db, solo, "2026-11-01 08:00:00", "2026-11-01 08:00:00");
  setStamps(db, inSeries, "2026-11-01 08:00:00", "2026-11-02T08:00:00.000Z");
  const rows = readingNow(db);
  expect(rows.map((r) => r.title)).toEqual(["Series Read", "Solo Read"]);
  expect(rows[0]).toMatchObject({ workId: inSeries, seriesName: "Reading Saga", position: 2, notes: null });
  expect(rows[1]).toMatchObject({ seriesId: null, seriesName: null, position: null });
});

test("recentlyChanged orders mixed timestamp formats by real time", () => {
  const db = createTestDb();
  const a = plainWork(db, "Added Late");
  const b = plainWork(db, "Updated Early");
  upsertLibraryEntry(db, a, { status: "want_to_read" });
  upsertLibraryEntry(db, b, { status: "read" });
  // An insert's SQLite stamp, later in real time than an update's ISO stamp from the same day:
  // as text, "2026-11-22 23:00:00" < "2026-11-22T10:00:00.000Z", so a plain ORDER BY puts b first.
  setStamps(db, a, "2026-11-22 23:00:00", "2026-11-22 23:00:00");
  setStamps(db, b, "2026-11-22 08:00:00", "2026-11-22T10:00:00.000Z");
  db.$client.prepare("DELETE FROM library_entry_change").run();
  const rows = recentlyChanged(db);
  expect(rows.map((r) => [r.title, r.kind, r.status])).toEqual([
    ["Added Late", "added", "want_to_read"], ["Updated Early", "changed", "read"],
  ]);
  expect(rows[0].at).toBe("2026-11-22 23:00:00");
});

const stampChanges = (db: ReturnType<typeof createTestDb>, workId: number, at: string) =>
  db.$client.prepare("UPDATE library_entry_change SET at = ? WHERE work_id = ?").run(at, workId);

test("recentlyChanged shows each book's latest change", () => {
  const db = createTestDb();
  const started = plainWork(db, "Started");
  const rated = plainWork(db, "Rated");
  upsertLibraryEntry(db, started, { status: "want_to_read" });
  upsertLibraryEntry(db, started, { status: "in_progress" });
  upsertLibraryEntry(db, rated, { status: "read" });
  upsertLibraryEntry(db, rated, { rating: 4 });
  stampChanges(db, started, "2026-11-20 09:00:00");
  stampChanges(db, rated, "2026-11-21 09:00:00");
  const rows = recentlyChanged(db);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ title: "Rated", kind: "rating", rating: 4, status: "read", at: "2026-11-21 09:00:00" });
  expect(rows[1]).toMatchObject({ title: "Started", kind: "status", fromStatus: "want_to_read", status: "in_progress" });
});

test("latest change is the last written within the same second", () => {
  const db = createTestDb();
  const w = plainWork(db, "Busy");
  upsertLibraryEntry(db, w, { status: "want_to_read" });
  upsertLibraryEntry(db, w, { status: "in_progress" });
  upsertLibraryEntry(db, w, { notes: "started it" });
  stampChanges(db, w, "2026-11-22 12:00:00");
  expect(recentlyChanged(db).map((r) => r.kind)).toEqual(["note"]);
});

test("books with no change rows fall back to the entry timestamps", () => {
  const db = createTestDb();
  const logged = plainWork(db, "Logged");
  const legacy = plainWork(db, "Legacy");
  upsertLibraryEntry(db, logged, { status: "read" });
  stampChanges(db, logged, "2026-11-20 10:00:00");
  upsertLibraryEntry(db, legacy, { status: "read" });
  db.$client.prepare("DELETE FROM library_entry_change WHERE work_id = ?").run(legacy);
  setStamps(db, legacy, "2026-11-01 08:00:00", "2026-11-21T10:00:00.000Z");
  const rows = recentlyChanged(db);
  expect(rows.map((r) => [r.title, r.kind])).toEqual([["Legacy", "changed"], ["Logged", "added"]]);
  expect(rows[0].at).toBe("2026-11-21 10:00:00");
});

test("a removed work never shows", () => {
  const db = createTestDb();
  const kept = plainWork(db, "Stays");
  const gone = plainWork(db, "Goes");
  upsertLibraryEntry(db, kept, { status: "read" });
  upsertLibraryEntry(db, gone, { status: "read" });
  deleteWork(db, gone);
  expect(recentlyChanged(db).map((r) => r.title)).toEqual(["Stays"]);
});

test("nextUpWidget gives a library next book its cover", async () => {
  const db = createTestDb();
  const s = seedSeries(db, "Covered Saga", ["C1", "C2"], 1);
  const c2 = db.select().from(work).where(eq(work.title, "C2")).get()!.id;
  db.insert(edition).values({ workId: c2, coverUrl: "https://img.example/c2.jpg" }).run();
  setSeriesFollowStatus(db, s, "active");
  const [row] = await nextUpWidget(db, null);
  expect([row.title, row.coverUrl]).toEqual(["C2", "https://img.example/c2.jpg"]);
});
test("newReleasesBySeries counts only new English-or-unknown releases per followed series", () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Counted", ["C1"], 1);
  setSeriesFollowStatus(db, sid, "active");
  const [f] = db.select().from(follow).all();
  const r = (ref: string, state: "new" | "seen", language: string | null) =>
    ({ followId: f.id, provider: "stub", title: ref, providerRef: ref, matchKey: matchKey(ref), state, language });
  db.insert(release).values([r("N-EN", "new", "en"), r("N-NULL", "new", null), r("S-EN", "seen", "en"), r("N-FR", "new", "fr")]).run();
  const counts = newReleasesBySeries(db);
  expect(counts.get(sid)).toBe(2);
  expect(counts.size).toBe(1);
});

test("nextUpWidget shows an unmatched series' unread story as an also row once the main books are read", async () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Kinded", ["M1", "M2", "S1", "O1"], 2);
  const links = db.select().from(seriesWork).where(eq(seriesWork.seriesId, sid)).orderBy(seriesWork.position).all();
  setSeriesKind(db, sid, links[2].workId, "stories");
  setSeriesKind(db, sid, links[3].workId, "other");
  setSeriesFollowStatus(db, sid, "active");
  const rows = await nextUpWidget(db, null);
  expect(rows).toEqual([{
    seriesId: sid, seriesName: "Kinded", workId: links[2].workId, title: "S1", kind: "also",
    groupName: "Short stories & novellas", bookId: null, status: null, read: 0, total: 1, coverUrl: null, mediaType: "book", band: "default", priority: null,
  }]);
});

test("nextUpWidget's main row counts only main books", async () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Kinded2", ["M1", "M2", "S1"], 1);
  const links = db.select().from(seriesWork).where(eq(seriesWork.seriesId, sid)).orderBy(seriesWork.position).all();
  setSeriesKind(db, sid, links[2].workId, "stories");
  setSeriesFollowStatus(db, sid, "active");
  const [row] = await nextUpWidget(db, null);
  expect(row).toMatchObject({ title: "M2", kind: "main", groupName: null, read: 1, total: 2 });
});

describe("reading priority", () => {
  type Db = ReturnType<typeof createTestDb>;
  const workOf = (db: Db, title: string) => db.select().from(work).all().find((w) => w.title === title)!.id;
  function standalone(db: Db, title: string, status: "want_to_read" | "read" = "want_to_read") {
    const { workId } = ingestCandidate(db, { provider: "t", externalId: title, title, authors: ["Solo Author"], isbns: [] });
    upsertLibraryEntry(db, workId, { status });
    return workId;
  }
  const view = (rows: Awaited<ReturnType<typeof nextUpWidget>>) => rows.map((r) => [r.title, r.band]);

  test("a High book with no series leads Up next, with band high and no series", async () => {
    const db = createTestDb();
    setSeriesFollowStatus(db, seedSeries(db, "Alpha", ["A1", "A2"], 1), "active");
    const solo = standalone(db, "Solo Pick");
    upsertLibraryEntry(db, solo, { priority: "high" });
    const rows = await nextUpWidget(db, null);
    expect(view(rows)).toEqual([["Solo Pick", "high"], ["A2", "default"]]);
    expect(rows[0]).toMatchObject({ seriesId: null, seriesName: null, priority: "high", read: 0, total: 0 });
  });

  test("a High book that is its series' next book appears once, in high", async () => {
    const db = createTestDb();
    setSeriesFollowStatus(db, seedSeries(db, "Alpha", ["A1", "A2"], 1), "active");
    upsertLibraryEntry(db, workOf(db, "A2"), { status: "want_to_read", priority: "high" });
    expect(view(await nextUpWidget(db, null))).toEqual([["A2", "high"]]);
  });

  test("High books are ordered by when High was set, not by later edits", async () => {
    const db = createTestDb();
    const first = standalone(db, "Set First");
    const second = standalone(db, "Set Second");
    db.update(libraryEntry).set({ priority: "high", prioritySetAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-18 09:00:00" })
      .where(eq(libraryEntry.workId, first)).run();
    db.update(libraryEntry).set({ priority: "high", prioritySetAt: "2026-12-02T10:00:00.000Z", updatedAt: "2026-12-02T10:00:00.000Z" })
      .where(eq(libraryEntry.workId, second)).run();
    expect(view(await nextUpWidget(db, null))).toEqual([["Set Second", "high"], ["Set First", "high"]]);
  });

  test("setting a priority records when it was set", () => {
    const db = createTestDb();
    const w = standalone(db, "Timed Pick");
    upsertLibraryEntry(db, w, { priority: "low" });
    expect(db.select().from(libraryEntry).where(eq(libraryEntry.workId, w)).all()[0].prioritySetAt).toEqual(expect.any(String));
  });

  test("a High book that is already read does not appear", async () => {
    const db = createTestDb();
    const done = standalone(db, "Finished Pick", "read");
    upsertLibraryEntry(db, done, { priority: "high" });
    expect(await nextUpWidget(db, null)).toEqual([]);
  });

  test("a Low series next-book moves after the default rows", async () => {
    const db = createTestDb();
    const a = seedSeries(db, "Alpha", ["A1", "A2"], 1);
    const b = seedSeries(db, "Beta", ["B1", "B2"], 1);
    setSeriesFollowStatus(db, a, "active");
    setSeriesFollowStatus(db, b, "active");
    const before = view(await nextUpWidget(db, null)).map(([t]) => t);
    const first = before[0] === "A2" ? "A2" : "B2";
    upsertLibraryEntry(db, workOf(db, first), { status: "want_to_read", priority: "low" });
    const after = view(await nextUpWidget(db, null));
    expect(after[after.length - 1]).toEqual([first, "low"]);
  });

  test("a snoozed next-book hides its series row; later volumes are not shown", async () => {
    const db = createTestDb();
    setSeriesFollowStatus(db, seedSeries(db, "Alpha", ["A1", "A2", "A3"], 1), "active");
    upsertLibraryEntry(db, workOf(db, "A2"), { status: "want_to_read", priority: "snoozed" });
    expect(await nextUpWidget(db, null)).toEqual([]);
  });

  test("a just-released standalone book sits after High and before default", async () => {
    const db = createTestDb();
    setSeriesFollowStatus(db, seedSeries(db, "Alpha", ["A1", "A2"], 1), "active");
    const fresh = standalone(db, "Fresh Release");
    db.update(work).set({ publishedNoticeAt: new Date().toISOString() }).where(eq(work.id, fresh)).run();
    const pick = standalone(db, "Chosen One");
    upsertLibraryEntry(db, pick, { priority: "high" });
    expect(view(await nextUpWidget(db, null))).toEqual([["Chosen One", "high"], ["Fresh Release", "new"], ["A2", "default"]]);
  });

  test("a just-released series book that isn't the series' next book does not move up", async () => {
    const db = createTestDb();
    setSeriesFollowStatus(db, seedSeries(db, "Alpha", ["A1", "A2", "A3"], 1), "active");
    const a3 = workOf(db, "A3");
    upsertLibraryEntry(db, a3, { status: "want_to_read" });
    db.update(work).set({ publishedNoticeAt: new Date().toISOString() }).where(eq(work.id, a3)).run();
    expect(view(await nextUpWidget(db, null))).toEqual([["A2", "default"]]);
  });

  test("a just-released series next-book moves to band new", async () => {
    const db = createTestDb();
    setSeriesFollowStatus(db, seedSeries(db, "Alpha", ["A1", "A2"], 1), "active");
    const a2 = workOf(db, "A2");
    upsertLibraryEntry(db, a2, { status: "want_to_read" });
    db.update(work).set({ publishedNoticeAt: new Date().toISOString() }).where(eq(work.id, a2)).run();
    expect(view(await nextUpWidget(db, null))).toEqual([["A2", "new"]]);
  });
});

test("nextUpWidget drops a series with nothing out to read, until its next book is published", async () => {
  const db = createTestDb();
  const id = seedSeries(db, "Waiting", ["W1", "W2"], 1);
  setSeriesFollowStatus(db, id, "active");
  db.update(work).set({ unpublished: true }).where(eq(work.title, "W2")).run();
  expect(await nextUpWidget(db, null)).toEqual([]);
  db.update(work).set({ unpublished: false }).where(eq(work.title, "W2")).run();
  expect((await nextUpWidget(db, null)).map((r) => r.title)).toEqual(["W2"]);
});
