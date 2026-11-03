import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import { creator, follow, jobRun, series } from "../app/db/schema";
import { setCreatorFollowStatus, setSeriesFollowStatus } from "../app/lib/follows.server";
import {
  failureDetail, maybeStartBackgroundReleaseCheck, releaseCheckState, runReleaseCheck, startReleaseCheck,
} from "../app/lib/releases.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
import type { MetadataProvider } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;

function quiet(): MetadataProvider {
  return { name: "stub", async searchWorks() { return []; }, async lookupByIsbn() { return null; } };
}

/** A provider whose searches wait until `release()` is called, so a test can look mid-run. */
function gated() {
  let open!: () => void;
  let gate = new Promise<void>((r) => { open = r; });
  const calls: string[] = [];
  const provider: MetadataProvider = {
    name: "gated",
    async searchWorks({ author }) {
      calls.push(author ?? "");
      await gate;
      return [];
    },
    async lookupByIsbn() { return null; },
  };
  return {
    provider,
    calls,
    release() { open(); gate = new Promise<void>((r) => { open = r; }); },
  };
}

/** A followed series with one credited author, so author search runs once per check. */
function followSeries(db: Db, name: string, author: string) {
  const [c] = db.insert(creator).values({ name: author }).returning().all();
  const [s] = db.insert(series).values({ name }).returning().all();
  db.$client.prepare(`INSERT INTO work (title) VALUES (?)`).run(`${name} One`);
  const workId = (db.$client.prepare(`SELECT max(id) id FROM work`).get() as { id: number }).id;
  db.$client.prepare(`INSERT INTO work_creator (work_id, creator_id) VALUES (?, ?)`).run(workId, c.id);
  db.$client.prepare(`INSERT INTO series_work (series_id, work_id, position) VALUES (?, ?, 1)`).run(s.id, workId);
  setSeriesFollowStatus(db, s.id, "active");
  return s.id;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function untilIdle(db: Db) {
  for (let i = 0; i < 200 && releaseCheckState(db).kind === "running"; i++) await tick();
}

test("a running check reports how many follows it has done out of the total", async () => {
  const db = createTestDb();
  followSeries(db, "Alpha Saga", "Alpha Author");
  followSeries(db, "Beta Saga", "Beta Author");
  const g = gated();

  const run = runReleaseCheck(db, [g.provider]);
  await tick();
  expect(releaseCheckState(db)).toMatchObject({ kind: "running", done: 0, total: 2 });

  g.release();
  await tick(); await tick();
  expect(releaseCheckState(db)).toMatchObject({ kind: "running", done: 1, total: 2 });

  g.release();
  await run;
  expect(releaseCheckState(db)).toMatchObject({ kind: "idle", lastRun: { status: "done", total: 2, failureCount: 0, failed: [] } });
});

test("startReleaseCheck refuses to start a second check while one is running", async () => {
  const db = createTestDb();
  followSeries(db, "Gamma Saga", "Gamma Author");
  const g = gated();

  expect(startReleaseCheck(db, [g.provider])).toBe(true);
  await tick();
  expect(startReleaseCheck(db, [g.provider])).toBe(false);
  expect(db.select().from(jobRun).all()).toHaveLength(1);

  g.release();
  await untilIdle(db);
  // Positive control: once it has finished, a new one starts.
  expect(startReleaseCheck(db, [quiet()])).toBe(true);
  await untilIdle(db);
  expect(db.select().from(jobRun).all()).toHaveLength(2);
});

test("the background sweep also refuses to start while a manual check runs", async () => {
  const db = createTestDb();
  followSeries(db, "Delta Saga", "Delta Author");
  const g = gated();
  expect(startReleaseCheck(db, [g.provider])).toBe(true);
  await tick();
  expect(maybeStartBackgroundReleaseCheck(db, [quiet()])).toBe(false);
  g.release();
  await untilIdle(db);
});

test("a follow created mid-run is checked in that same run", async () => {
  const db = createTestDb();
  followSeries(db, "Early Saga", "Early Author");
  const g = gated();
  const run = runReleaseCheck(db, [g.provider]);
  await tick();
  followSeries(db, "Late Saga", "Late Author");
  g.release();
  await tick(); await tick();
  g.release();
  await run;
  expect(g.calls).toEqual(["Early Author", "Late Author"]);
  expect(releaseCheckState(db)).toMatchObject({ kind: "idle", lastRun: { status: "done", total: 2 } });
});

test("a run with no progress update for over ten minutes no longer counts as running", () => {
  const db = createTestDb();
  const old = new Date(Date.now() - 11 * 60_000).toISOString();
  const recent = new Date(Date.now() - 9 * 60_000).toISOString();
  const [stuck] = db.insert(jobRun).values({
    type: "release_check", status: "running", startedAt: old,
    summary: JSON.stringify({ done: 3, total: 9, heartbeatAt: old }),
  }).returning().all();
  expect(releaseCheckState(db).kind).toBe("idle");

  // Positive control: the same row with a recent heartbeat is running, even though it started
  // long ago -- the window is measured from the last progress update, not the start.
  db.update(jobRun).set({ summary: JSON.stringify({ done: 3, total: 9, heartbeatAt: recent }) })
    .where(eq(jobRun.id, stuck.id)).run();
  expect(releaseCheckState(db)).toMatchObject({ kind: "running", done: 3, total: 9 });
});

test("failed follows are recorded with their name, error and unavailable providers", async () => {
  const db = createTestDb();
  followSeries(db, "Broken Saga", "Broken Author");
  const [c] = db.insert(creator).values({ name: "Fine Author" }).returning().all();
  setCreatorFollowStatus(db, c.id, "active");
  const flaky: MetadataProvider = {
    name: "openlibrary",
    async searchWorks({ author }) {
      if (author === "Broken Author") throw new ProviderUnavailableError("openlibrary", 60_000, "openlibrary cooling down");
      return [];
    },
    async lookupByIsbn() { return null; },
  };

  await runReleaseCheck(db, [flaky]);

  const state = releaseCheckState(db);
  expect(state).toMatchObject({ kind: "idle", lastRun: { status: "done", total: 2, failureCount: 1 } });
  if (state.kind !== "idle" || state.lastRun?.status !== "done") throw new Error("unreachable");
  expect(state.lastRun.failed).toEqual([
    { follow: "Broken Saga", error: "all provider searches failed", unavailable: ["openlibrary"] },
  ]);
});

test("every search failing without an outage records the failure with no unavailable providers", async () => {
  const db = createTestDb();
  followSeries(db, "Plain Error Saga", "Plain Author");
  const loud: MetadataProvider = {
    name: "stub",
    async searchWorks() { throw new Error("boom"); },
    async lookupByIsbn() { return null; },
  };
  await runReleaseCheck(db, [loud]);
  const state = releaseCheckState(db);
  if (state.kind !== "idle" || state.lastRun?.status !== "done") throw new Error("expected a done run");
  expect(state.lastRun.failed).toEqual([{ follow: "Plain Error Saga", error: "all provider searches failed", unavailable: [] }]);
});

test("failureDetail keeps an error's own message, cut to 300 characters", () => {
  const long = failureDetail("Some Follow", new Error("x".repeat(500)));
  expect(long).toEqual({ follow: "Some Follow", error: "x".repeat(300), unavailable: [] });
  // Positive control: a short message is kept whole.
  expect(failureDetail("Some Follow", new Error("short")).error).toBe("short");
  expect(failureDetail("Some Follow", "a bare string").error).toBe("a bare string");
});

test("failure details are capped at 50 while the count stays exact", async () => {
  const db = createTestDb();
  for (let i = 0; i < 53; i++) {
    const [c] = db.insert(creator).values({ name: `Cap Author ${i}` }).returning().all();
    setCreatorFollowStatus(db, c.id, "active");
  }
  const failing: MetadataProvider = {
    name: "stub", async searchWorks() { throw new Error("down"); }, async lookupByIsbn() { return null; },
  };
  await runReleaseCheck(db, [failing]);
  const state = releaseCheckState(db);
  if (state.kind !== "idle" || state.lastRun?.status !== "done") throw new Error("expected a done run");
  expect(state.lastRun.failureCount).toBe(53);
  expect(state.lastRun.failed).toHaveLength(50);
});

test("a run that crashed reports as failed with its error", () => {
  const db = createTestDb();
  const at = new Date().toISOString();
  db.insert(jobRun).values({ type: "release_check", status: "failed", startedAt: at, finishedAt: at, summary: "Error: disk full" }).run();
  expect(releaseCheckState(db)).toMatchObject({ kind: "idle", lastRun: { status: "failed", error: "Error: disk full" } });
});

test("with no runs at all, the state is idle with no last run", () => {
  const db = createTestDb();
  expect(releaseCheckState(db)).toEqual({ kind: "idle", lastCheckedAt: null, lastRun: null });
});

test("a run that checked everything cleanly has no failures to show", async () => {
  const db = createTestDb();
  followSeries(db, "Clean Saga", "Clean Author");
  await runReleaseCheck(db, [quiet()]);
  const state = releaseCheckState(db);
  expect(state).toMatchObject({ kind: "idle", lastRun: { status: "done", total: 1, failureCount: 0, failed: [] } });
  if (state.kind !== "idle") throw new Error("unreachable");
  expect(state.lastCheckedAt).not.toBeNull();
});

test("an archived follow is not checked or counted", async () => {
  const db = createTestDb();
  followSeries(db, "Kept Saga", "Kept Author");
  const archivedId = followSeries(db, "Archived Saga", "Archived Author");
  setSeriesFollowStatus(db, archivedId, "archived");
  const g = gated();
  const run = runReleaseCheck(db, [g.provider]);
  await tick();
  expect(releaseCheckState(db)).toMatchObject({ kind: "running", total: 1 });
  g.release();
  await run;
  expect(g.calls).toEqual(["Kept Author"]);
  expect(db.select().from(follow).all()).toHaveLength(2);
});
