import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, follow, followSuppression, series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import {
  getCreatorFollow, getSeriesFollow, listCreatorFollows, setCreatorFollowStatus, setSeriesFollowStatus,
  suggestedFollows, suppressSeriesSuggestion,
} from "../app/lib/follows.server";

function seed(db: ReturnType<typeof createTestDb>, seriesName: string, readCount: number) {
  for (let i = 1; i <= readCount; i++) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `${seriesName}-${i}`, title: `${seriesName} ${i}`,
      authors: [], isbns: [], seriesName, seriesPosition: i,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  return db.select().from(series).all().find((s) => s.name === seriesName)!.id;
}

test("setSeriesFollowStatus upserts and getSeriesFollow reads back", () => {
  const db = createTestDb();
  const sid = seed(db, "Dresden", 2);
  expect(getSeriesFollow(db, sid)).toBeNull();
  setSeriesFollowStatus(db, sid, "active");
  expect(getSeriesFollow(db, sid)?.status).toBe("active");
  setSeriesFollowStatus(db, sid, "archived");
  expect(getSeriesFollow(db, sid)?.status).toBe("archived");
  expect(db.select().from(follow).all()).toHaveLength(1);
});

test("suggestedFollows needs 2+ read works and no follow row", () => {
  const db = createTestDb();
  seed(db, "OneRead", 1);
  const big = seed(db, "BigSeries", 3);
  const dismissed = seed(db, "Dismissed", 2);
  setSeriesFollowStatus(db, dismissed, "active");
  const s = suggestedFollows(db);
  expect(s.map((x) => x.name)).toEqual(["BigSeries"]);
  expect(s[0].seriesId).toBe(big);
  expect(s[0].readCount).toBe(3);
});

test("suggestedFollows' readCount does not count excluded works as read", () => {
  const db = createTestDb();
  const sid = seed(db, "MostlyExcluded", 2);
  const { workId: extra } = ingestCandidate(db, {
    provider: "t", externalId: "MostlyExcluded-3", title: "MostlyExcluded 3",
    authors: [], isbns: [], seriesName: "MostlyExcluded", seriesPosition: 3,
  });
  // Checked out under the SJPL account but never actually read.
  upsertLibraryEntry(db, extra, { status: "excluded" });

  const s = suggestedFollows(db);
  const entry = s.find((x) => x.seriesId === sid);
  expect(entry?.readCount).toBe(2);
});

test("suggestedFollows skips a suppressed series and suppression is idempotent", () => {
  const db = createTestDb();
  const big = seed(db, "BigSeries", 3);
  const dismissed = seed(db, "Dismissed", 2);
  suppressSeriesSuggestion(db, dismissed);
  suppressSeriesSuggestion(db, dismissed);

  expect(suggestedFollows(db).map((x) => x.name)).toEqual(["BigSeries"]);
  expect(db.select().from(followSuppression).all()).toHaveLength(1);
  expect(db.select().from(follow).all()).toHaveLength(0);
  expect(big).toBeGreaterThan(0);
});

test("setCreatorFollowStatus creates then updates one row", () => {
  const db = createTestDb();
  const [c] = db.insert(creator).values({ name: "Followed Author" }).returning().all();

  setCreatorFollowStatus(db, c.id, "active");
  expect(getCreatorFollow(db, c.id)?.status).toBe("active");

  setCreatorFollowStatus(db, c.id, "archived");
  expect(getCreatorFollow(db, c.id)?.status).toBe("archived");
  expect(db.select().from(follow).all().filter((f) => f.targetType === "creator")).toHaveLength(1);
});

test("a creator follow and a series follow with the same numeric id are distinct", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Shared Id Series" }).returning().all();
  const [c] = db.insert(creator).values({ name: "Shared Id Creator" }).returning().all();
  // Both tables autoincrement from 1, so a creator and a series routinely share an id.
  // follow is keyed (target_type, target_id), and this proves the type half is load-bearing.
  expect(s.id).toBe(c.id);
  setSeriesFollowStatus(db, s.id, "active");
  setCreatorFollowStatus(db, c.id, "archived");

  expect(getSeriesFollow(db, s.id)?.status).toBe("active");
  expect(getCreatorFollow(db, c.id)?.status).toBe("archived");
});

test("listCreatorFollows returns active creator follows only, by name", () => {
  const db = createTestDb();
  const [zoe] = db.insert(creator).values({ name: "Zoe Author" }).returning().all();
  const [amy] = db.insert(creator).values({ name: "Amy Author" }).returning().all();
  const [gone] = db.insert(creator).values({ name: "Archived Author" }).returning().all();
  setCreatorFollowStatus(db, zoe.id, "active");
  setCreatorFollowStatus(db, amy.id, "active");
  setCreatorFollowStatus(db, gone.id, "archived");

  expect(listCreatorFollows(db).map((r) => r.creatorName)).toEqual(["Amy Author", "Zoe Author"]);
});

test("listCreatorFollows does not return series follows", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "A Series" }).returning().all();
  const [c] = db.insert(creator).values({ name: "A Creator" }).returning().all();
  // Both tables autoincrement from 1, so these ids collide -- which is exactly what makes
  // the target_type filter load-bearing. Without it, JOIN creator ON c.id = f.target_id
  // matches this SERIES follow and lists it as an author. Asserting the collision keeps the
  // test honest: if the ids ever stopped colliding it would fail here rather than silently
  // going back to proving nothing.
  expect(s.id).toBe(c.id);
  setSeriesFollowStatus(db, s.id, "active");

  expect(listCreatorFollows(db)).toHaveLength(0);
});
