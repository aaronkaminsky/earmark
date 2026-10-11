import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import { follow, jobRun, series } from "../app/db/schema";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { maybeStartBackgroundReleaseCheck } from "../app/lib/releases.server";
import type { MetadataProvider } from "../app/providers/types";

function silentProvider(): MetadataProvider {
  return { name: "stub", async searchWorks() { return []; }, async lookupByIsbn() { return null; } };
}

/** An active follow that has never been checked, so it is permanently stale. */
function seedStaleFollow(db: ReturnType<typeof createTestDb>) {
  const [s] = db.insert(series).values({ name: "Never Checked" }).returning().all();
  setSeriesFollowStatus(db, s.id, "active");
  return db.select().from(follow).all()[0];
}

/** A finished release_check run, `minutesAgo` in the past. */
function seedFinishedRun(
  db: ReturnType<typeof createTestDb>,
  minutesAgo: number,
  status: "done" | "failed" = "done",
) {
  const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  db.insert(jobRun).values({
    type: "release_check", status, startedAt: at, finishedAt: at,
  }).run();
}

test("a background sweep starts when nothing has run recently", () => {
  const db = createTestDb();
  seedStaleFollow(db);

  expect(maybeStartBackgroundReleaseCheck(db, [silentProvider()])).toBe(true);
});

test("a background sweep does not start again right after one finished", () => {
  const db = createTestDb();
  seedStaleFollow(db);
  // The follow is still stale -- it always will be, because every check of it fails or its
  // target is gone. Before the cooldown this re-fired on every dashboard load more than ten
  // minutes apart, hammering the one broken follow and burning provider quota.
  seedFinishedRun(db, 5);

  expect(maybeStartBackgroundReleaseCheck(db, [silentProvider()])).toBe(false);
});

test("a background sweep starts again once the cooldown has elapsed", () => {
  const db = createTestDb();
  seedStaleFollow(db);
  seedFinishedRun(db, 90);

  expect(maybeStartBackgroundReleaseCheck(db, [silentProvider()])).toBe(true);
});

test("a failed run counts for the cooldown as much as a successful one", () => {
  const db = createTestDb();
  seedStaleFollow(db);
  // The whole point: a run that failed must not be free to retry immediately, or a provider
  // outage reproduces the thrash the cooldown exists to stop.
  seedFinishedRun(db, 5, "failed");

  expect(maybeStartBackgroundReleaseCheck(db, [silentProvider()])).toBe(false);
});

test("the cooldown does not override staleness: nothing stale means nothing starts", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Fresh" }).returning().all();
  setSeriesFollowStatus(db, s.id, "active");
  const [f] = db.select().from(follow).all();
  db.update(follow).set({ lastCheckedAt: new Date().toISOString() }).where(eq(follow.id, f.id)).run();

  expect(maybeStartBackgroundReleaseCheck(db, [silentProvider()])).toBe(false);
});
