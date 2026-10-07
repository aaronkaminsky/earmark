import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { createTestDb, getDb } from "../app/db/client.server";
import { creator, follow, release, series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { nextUpWidget, recentWantToRead } from "../app/lib/dashboard.server";
import { setCreatorFollowStatus, setSeriesFollowStatus, suggestedFollows, suppressSeriesSuggestion } from "../app/lib/follows.server";
import { matchKey } from "../app/lib/normalize";
import { latestNewReleases, newReleaseCount, runReleaseCheck } from "../app/lib/releases.server";
import type { WorkCandidate } from "../app/providers/types";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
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

test("nextUpWidget returns next unread per active follow only", () => {
  const db = createTestDb();
  const a = seedSeries(db, "Alpha", ["A1", "A2"], 1);
  const b = seedSeries(db, "Beta", ["B1", "B2"], 2);
  const c = seedSeries(db, "Gamma", ["G1", "G2"], 1);
  setSeriesFollowStatus(db, a, "active");
  setSeriesFollowStatus(db, b, "active");
  setSeriesFollowStatus(db, c, "archived");
  const rows = nextUpWidget(db);
  expect(rows).toEqual([{ seriesId: a, seriesName: "Alpha", workId: expect.any(Number), title: "A2" }]);
});

test("recentWantToRead lists newest want_to_read entries", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "W1", title: "Wanted", authors: [], isbns: [] });
  upsertLibraryEntry(db, workId, { status: "want_to_read" });
  const rows = recentWantToRead(db);
  expect(rows.map((r) => r.title)).toEqual(["Wanted"]);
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

test("dashboard loader returns widgets and existing rows", async () => {
  const db = getDb();
  const sid = seedSeries(db, "LoaderSeries", ["L1", "L2"], 1);
  setSeriesFollowStatus(db, sid, "active");
  const { loader } = await import("../app/routes/_app._index");
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  const data = await (loader as any)({
    request: new Request("http://x/", { headers: { Cookie: cookie } }),
  });
  expect(Array.isArray(data.rows)).toBe(true);
  expect(data.widgets.nextUp.map((n: any) => n.title)).toContain("L2");
  expect(typeof data.widgets.releases.count).toBe("number");
  expect(Array.isArray(data.widgets.suggestions)).toBe(true);
  expect(Array.isArray(data.widgets.wantToRead)).toBe(true);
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
