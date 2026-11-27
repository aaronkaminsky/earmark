import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { createTestDb, getDb } from "../app/db/client.server";
import { edition, series, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { clearUserCover, CoverError, displayCover, setLinkCover, setUploadCover } from "../app/lib/covers.server";
import { deleteWork, mergeWorks } from "../app/lib/catalog.server";
import { workCoverImage } from "../app/db/schema";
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
  source === "hardcover" ? hardcoverCover(db, workId, url)
    : db.update(work).set({ coverUrl: url, coverSource: source }).where(eq(work.id, workId)).run();
/** Hardcover's cover for a work, set the way adding from Hardcover and the backfill set it. */
const hardcoverCover = (db: Db, workId: number, url: string) =>
  db.$client.prepare("UPDATE work SET hardcover_cover_url = ? WHERE id = ?").run(url, workId);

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

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const imageOf = (db: Db, workId: number) =>
  db.select().from(workCoverImage).where(eq(workCoverImage.workId, workId)).get();

test("setLinkCover saves a link that beats an edition cover", () => {
  const db = createTestDb();
  const id = book(db, "Linked");
  editionCover(db, id, "https://e/1.jpg");
  setLinkCover(db, id, "https://mine/link.jpg");
  expect(displayCover(db, id)).toBe("https://mine/link.jpg");
});

test("set_cover_link refuses a non-http link", () => {
  const db = createTestDb();
  const id = book(db, "Refused");
  for (const bad of ["javascript:alert(1)", "data:image/png;base64,x", "not a url", "ftp://x/y.jpg"]) {
    expect(() => setLinkCover(db, id, bad)).toThrow(CoverError);
  }
  expect(displayCover(db, id)).toBeNull();
});

test("setUploadCover stores the bytes and points the cover at the route", () => {
  const db = createTestDb();
  const id = book(db, "Uploaded");
  setUploadCover(db, id, jpeg, "image/jpeg", 123);
  expect(displayCover(db, id)).toBe(`/covers/${id}?v=123`);
  expect(imageOf(db, id)).toMatchObject({ mime: "image/jpeg", bytes: jpeg });
});

test("an upload over 2 MB, empty, or of another type is refused", () => {
  const db = createTestDb();
  const id = book(db, "Too Big");
  expect(() => setUploadCover(db, id, Buffer.alloc(2 * 1024 * 1024 + 1), "image/jpeg")).toThrow(CoverError);
  expect(() => setUploadCover(db, id, Buffer.alloc(0), "image/jpeg")).toThrow(CoverError);
  expect(() => setUploadCover(db, id, jpeg, "image/svg+xml")).toThrow(CoverError);
  expect(imageOf(db, id)).toBeUndefined();
  expect(displayCover(db, id)).toBeNull();
});

test("clearUserCover falls back to the found cover and leaves a Hardcover cover alone", () => {
  const db = createTestDb();
  const mine = book(db, "Clear Mine");
  editionCover(db, mine, "https://e/found.jpg");
  setUploadCover(db, mine, jpeg, "image/jpeg", 1);
  clearUserCover(db, mine);
  expect(displayCover(db, mine)).toBe("https://e/found.jpg");
  expect(imageOf(db, mine)).toBeUndefined();
  const hc = book(db, "Clear Hardcover");
  ownCover(db, hc, "https://hc/1.jpg", "hardcover");
  clearUserCover(db, hc);
  expect(displayCover(db, hc)).toBe("https://hc/1.jpg");
});

test("merge keeps the kept book's user cover", () => {
  const db = createTestDb();
  const kept = book(db, "Kept Cover");
  const dropped = book(db, "Dropped Cover");
  setLinkCover(db, kept, "https://mine/kept.jpg");
  setUploadCover(db, dropped, jpeg, "image/jpeg", 5);
  mergeWorks(db, kept, dropped);
  expect(displayCover(db, kept)).toBe("https://mine/kept.jpg");
  expect(db.select().from(workCoverImage).all()).toEqual([]);
});

test("merge moves the dropped book's upload when the kept book has no user cover", () => {
  const db = createTestDb();
  const kept = book(db, "Kept Plain");
  const dropped = book(db, "Dropped Upload");
  ownCover(db, kept, "https://hc/kept.jpg", "hardcover");
  setUploadCover(db, dropped, jpeg, "image/jpeg", 7);
  mergeWorks(db, kept, dropped);
  expect(displayCover(db, kept)).toMatch(new RegExp(`^/covers/${kept}\\?v=\\d+$`));
  expect(imageOf(db, kept)).toMatchObject({ mime: "image/jpeg", bytes: jpeg });
  expect(imageOf(db, dropped)).toBeUndefined();
});

test("merge of two uploads keeps the kept book's bytes and drops the other", () => {
  const db = createTestDb();
  const kept = book(db, "Kept Upload");
  const dropped = book(db, "Dropped Upload Too");
  const keptBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01]);
  setUploadCover(db, kept, keptBytes, "image/jpeg", 11);
  setUploadCover(db, dropped, jpeg, "image/jpeg", 12);
  mergeWorks(db, kept, dropped);
  expect(displayCover(db, kept)).toBe(`/covers/${kept}?v=11`);
  expect(imageOf(db, kept)).toMatchObject({ mime: "image/jpeg", bytes: keptBytes });
  expect(db.select().from(workCoverImage).all()).toHaveLength(1);
});

test("merge moves the dropped book's link onto a kept book with no cover", () => {
  const db = createTestDb();
  const kept = book(db, "Kept Nothing");
  const dropped = book(db, "Dropped Link Only");
  setLinkCover(db, dropped, "https://mine/only.jpg");
  mergeWorks(db, kept, dropped);
  expect(displayCover(db, kept)).toBe("https://mine/only.jpg");
  clearUserCover(db, kept);
  expect(displayCover(db, kept)).toBeNull();
});

test("merge fills a kept book with no cover from the dropped book's Hardcover cover", () => {
  const db = createTestDb();
  const kept = book(db, "Kept Bare");
  const dropped = book(db, "Dropped Hardcover");
  ownCover(db, dropped, "https://hc/dropped.jpg", "hardcover");
  mergeWorks(db, kept, dropped);
  expect(displayCover(db, kept)).toBe("https://hc/dropped.jpg");
});

test("removing your cover brings back the Hardcover cover it replaced", () => {
  const db = createTestDb();
  const id = book(db, "Hardcover Then Mine");
  hardcoverCover(db, id, "https://hc/orig.jpg");
  setLinkCover(db, id, "https://mine/try.jpg");
  expect(displayCover(db, id)).toBe("https://mine/try.jpg");
  clearUserCover(db, id);
  expect(displayCover(db, id)).toBe("https://hc/orig.jpg");
  setUploadCover(db, id, jpeg, "image/jpeg", 3);
  clearUserCover(db, id);
  expect(displayCover(db, id)).toBe("https://hc/orig.jpg");
});

test("merge keeps the kept book's Hardcover cover under a moved user cover", () => {
  const db = createTestDb();
  const kept = book(db, "Kept Hardcover");
  const dropped = book(db, "Dropped Link");
  hardcoverCover(db, kept, "https://hc/kept.jpg");
  setLinkCover(db, dropped, "https://mine/dropped.jpg");
  mergeWorks(db, kept, dropped);
  expect(displayCover(db, kept)).toBe("https://mine/dropped.jpg");
  clearUserCover(db, kept);
  expect(displayCover(db, kept)).toBe("https://hc/kept.jpg");
});

test("deleting a work deletes its uploaded cover", () => {
  const db = createTestDb();
  const id = book(db, "Deleted Upload");
  setUploadCover(db, id, jpeg, "image/jpeg", 9);
  deleteWork(db, id);
  expect(imageOf(db, id)).toBeUndefined();
});
