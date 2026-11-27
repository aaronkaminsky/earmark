import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { createTestDb, getDb } from "../app/db/client.server";
import { edition, series, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { displayCover } from "../app/lib/covers.server";
import { nextUpWidget, readingNow } from "../app/lib/dashboard.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { searchLibrary } from "../app/lib/search.server";
import { seriesProgress } from "../app/lib/series.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

type Db = ReturnType<typeof createTestDb>;

const book = (db: Db, title: string, extra: Record<string, unknown> = {}) =>
  ingestCandidate(db, { provider: "t", externalId: title, title, authors: [], isbns: [], ...extra }).workId;
const editionCover = (db: Db, workId: number, url: string) =>
  db.insert(edition).values({ workId, coverUrl: url }).run();
const ownCover = (db: Db, workId: number, url: string, source: "upload" | "link" | "hardcover") =>
  db.update(work).set({ coverUrl: url, coverSource: source }).where(eq(work.id, workId)).run();

/** A work with an edition cover and a user link over it. */
function linked(db: Db, title: string, extra: Record<string, unknown> = {}) {
  const id = book(db, title, extra);
  editionCover(db, id, "https://e/found.jpg");
  ownCover(db, id, "https://mine/cover.jpg", "link");
  return id;
}

test("no cover anywhere is null", () => {
  const db = createTestDb();
  expect(displayCover(db, book(db, "Bare"))).toBeNull();
});

test("an edition cover shows", () => {
  const db = createTestDb();
  const id = book(db, "Found");
  editionCover(db, id, "https://e/1.jpg");
  expect(displayCover(db, id)).toBe("https://e/1.jpg");
});

test("a hardcover cover shows only without an edition cover", () => {
  const db = createTestDb();
  const id = book(db, "Hardcover Only");
  ownCover(db, id, "https://hc/1.jpg", "hardcover");
  expect(displayCover(db, id)).toBe("https://hc/1.jpg");
  editionCover(db, id, "https://e/1.jpg");
  expect(displayCover(db, id)).toBe("https://e/1.jpg");
});

test("a user link beats an edition cover", () => {
  const db = createTestDb();
  expect(displayCover(db, linked(db, "Mine"))).toBe("https://mine/cover.jpg");
});

test("readingNow uses the display rule", () => {
  const db = createTestDb();
  const id = linked(db, "Reading Mine");
  upsertLibraryEntry(db, id, { status: "in_progress" });
  expect(readingNow(db)[0].coverUrl).toBe("https://mine/cover.jpg");
});

test("nextUpWidget uses the display rule", async () => {
  const db = createTestDb();
  const first = book(db, "Saga One", { seriesName: "Cover Saga", seriesPosition: 1 });
  upsertLibraryEntry(db, first, { status: "read" });
  linked(db, "Saga Two", { seriesName: "Cover Saga", seriesPosition: 2 });
  const sid = db.select().from(series).all().find((s) => s.name === "Cover Saga")!.id;
  setSeriesFollowStatus(db, sid, "active");
  const [row] = await nextUpWidget(db, null);
  expect([row.title, row.coverUrl]).toEqual(["Saga Two", "https://mine/cover.jpg"]);
});

test("seriesProgress uses the display rule", () => {
  const db = createTestDb();
  linked(db, "In Series", { seriesName: "Progress Saga", seriesPosition: 1 });
  const sid = db.select().from(series).all().find((s) => s.name === "Progress Saga")!.id;
  expect(seriesProgress(db, sid).works[0].coverUrl).toBe("https://mine/cover.jpg");
});

test("searchLibrary uses the display rule", () => {
  const db = createTestDb();
  const id = linked(db, "Searched Mine");
  upsertLibraryEntry(db, id, { status: "read" });
  expect(searchLibrary(db, {}).find((r) => r.workId === id)!.coverUrl).toBe("https://mine/cover.jpg");
});

test("the book page loader uses the display rule", async () => {
  const db = getDb();
  const id = linked(db, "Page Mine");
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const { loader } = await import("../app/routes/_app.works.$id");
  const request = new Request(`http://x/works/${id}`, { headers: { Cookie: (await createSessionCookie("pw"))! } });
  const data = await (loader as any)({ request, params: { id: String(id) } });
  expect(data.cover).toBe("https://mine/cover.jpg");
});
