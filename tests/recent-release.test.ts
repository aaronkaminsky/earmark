import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { follow, release, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { matchKey } from "../app/lib/normalize";
import { recentReleases } from "../app/lib/recent-release.server";

type Db = ReturnType<typeof createTestDb>;
const june = new Date("2026-06-15T12:00:00Z");

let n = 0;
function book(db: Db, o: { status?: "want_to_read" | "read"; notice?: string; unpublished?: boolean; year?: number } = {}) {
  const title = `Recent Book ${++n}`;
  const { workId } = ingestCandidate(db, { provider: "t", externalId: title, title, authors: ["Rec Author"], isbns: [] });
  upsertLibraryEntry(db, workId, { status: o.status ?? "want_to_read" });
  db.update(work).set({ publishedNoticeAt: o.notice ?? null, unpublished: o.unpublished ?? false, firstPublicationYear: o.year ?? null })
    .where(eq(work.id, workId)).run();
  return { workId, title };
}
function released(db: Db, title: string, date: string) {
  const [f] = db.insert(follow).values({ targetType: "creator", targetId: 1 }).onConflictDoNothing().returning().all();
  const followId = f?.id ?? db.select().from(follow).all()[0].id;
  db.insert(release).values({ followId, title, provider: "t", providerRef: title, publicationDate: date, state: "added", matchKey: matchKey(title, "Rec Author") }).run();
}

test("the date the app saw a book come out counts when it's within 90 days", () => {
  const db = createTestDb();
  const fresh = book(db, { notice: "2026-05-01T00:00:00Z" });
  const old = book(db, { notice: "2026-01-01T00:00:00Z" });
  expect(new Set(recentReleases(db, [fresh.workId, old.workId], june).keys())).toEqual(new Set([fresh.workId]));
});

test("an added release's date counts when its key matches the book", () => {
  const db = createTestDb();
  const b = book(db);
  released(db, b.title, "2026-04-20");
  expect(new Set(recentReleases(db, [b.workId], june).keys())).toEqual(new Set([b.workId]));
});

test("a year-only date counts only from January to March of that year", () => {
  const db = createTestDb();
  const b = book(db);
  released(db, b.title, "2026");
  expect(new Set(recentReleases(db, [b.workId], june).keys())).toEqual(new Set());
  expect(new Set(recentReleases(db, [b.workId], new Date("2026-02-10T12:00:00Z")).keys())).toEqual(new Set([b.workId]));
});

test("a future date does not count", () => {
  const db = createTestDb();
  const b = book(db);
  released(db, b.title, "2026-07-01");
  expect(new Set(recentReleases(db, [b.workId], june).keys())).toEqual(new Set());
});

test("an Unpublished book or one not want-to-read never counts", () => {
  const db = createTestDb();
  const waiting = book(db, { notice: "2026-06-01T00:00:00Z", unpublished: true });
  const read = book(db, { notice: "2026-06-01T00:00:00Z", status: "read" });
  expect(new Set(recentReleases(db, [waiting.workId, read.workId], june).keys())).toEqual(new Set());
});
