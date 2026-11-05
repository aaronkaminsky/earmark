import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { jobRun } from "../app/db/schema";
import { backupHealth, BACKUP_STALE_HOURS, runNightlyBackup } from "../app/lib/backup.server";

const NOW = new Date("2026-11-05T12:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function seed(db: ReturnType<typeof createTestDb>, rows: { status: "done" | "failed"; at: string; summary?: string }[]) {
  for (const r of rows) {
    db.insert(jobRun).values({ type: "backup", status: r.status, startedAt: r.at, finishedAt: r.at, summary: r.summary ?? null }).run();
  }
}

test("the stale threshold is 36 hours", () => {
  expect(BACKUP_STALE_HOURS).toBe(36);
});

test("no backup ever recorded is stale with no last good backup", () => {
  const db = createTestDb();
  expect(backupHealth(db, NOW)).toEqual({ kind: "stale", lastOkAt: null });
});

test("a good backup under 36 hours old is ok, and one over is stale", () => {
  const fresh = createTestDb();
  seed(fresh, [{ status: "done", at: hoursAgo(30) }]);
  expect(backupHealth(fresh, NOW)).toEqual({ kind: "ok", lastOkAt: hoursAgo(30) });

  const old = createTestDb();
  seed(old, [{ status: "done", at: hoursAgo(40) }]);
  expect(backupHealth(old, NOW)).toEqual({ kind: "stale", lastOkAt: hoursAgo(40) });
});

test("the 36-hour boundary: exactly 36 hours is still ok, a millisecond more is stale", () => {
  const at36 = createTestDb();
  seed(at36, [{ status: "done", at: hoursAgo(36) }]);
  expect(backupHealth(at36, NOW).kind).toBe("ok");

  const past = createTestDb();
  seed(past, [{ status: "done", at: new Date(NOW.getTime() - 36 * 3_600_000 - 1).toISOString() }]);
  expect(backupHealth(past, NOW).kind).toBe("stale");
});

test("a failed run whose summary isn't JSON shows the stored text, and one with no summary says so", () => {
  const text = createTestDb();
  seed(text, [{ status: "failed", at: hoursAgo(1), summary: "Error: legacy text" }]);
  expect(backupHealth(text, NOW)).toMatchObject({ kind: "failed", error: "Error: legacy text" });

  const empty = createTestDb();
  empty.insert(jobRun).values({ type: "backup", status: "failed", startedAt: hoursAgo(1), finishedAt: hoursAgo(1) }).run();
  expect(backupHealth(empty, NOW)).toMatchObject({ kind: "failed", error: "unknown error" });
});

test("other job types don't count as backups", () => {
  const db = createTestDb();
  db.insert(jobRun).values({ type: "release_check", status: "done", startedAt: hoursAgo(1), finishedAt: hoursAgo(1) }).run();
  expect(backupHealth(db, NOW)).toEqual({ kind: "stale", lastOkAt: null });
});

test("the latest run failing wins, even when an older good backup is still fresh", () => {
  const db = createTestDb();
  // Inserted newest-first, so "latest" must come from the timestamps, not insertion order.
  seed(db, [
    { status: "failed", at: hoursAgo(2), summary: JSON.stringify({ error: "disk full" }) },
    { status: "done", at: hoursAgo(26) },
  ]);
  expect(backupHealth(db, NOW)).toEqual({ kind: "failed", at: hoursAgo(2), error: "disk full", lastOkAt: hoursAgo(26) });
});

test("a failure followed by a good backup is ok, whatever the insertion order", () => {
  const db = createTestDb();
  seed(db, [
    { status: "done", at: hoursAgo(3) },
    { status: "failed", at: hoursAgo(27), summary: JSON.stringify({ error: "disk full" }) },
  ]);
  expect(backupHealth(db, NOW)).toEqual({ kind: "ok", lastOkAt: hoursAgo(3) });
});

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "backup-health-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** A source with the tables a backup counts plus job_run, where the run gets recorded. */
function sourceDb(): string {
  const path = join(dir, "src.db");
  const db = new Database(path);
  db.exec(`CREATE TABLE work (id INTEGER PRIMARY KEY);
    CREATE TABLE library_entry (id INTEGER PRIMARY KEY);
    CREATE TABLE job_run (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running',
      summary TEXT, started_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT);
    INSERT INTO work DEFAULT VALUES;`);
  db.close();
  return path;
}

function backupRows(path: string) {
  const db = new Database(path, { readonly: true });
  try {
    return db.prepare("SELECT type, status, summary, started_at, finished_at FROM job_run").all() as
      { type: string; status: string; summary: string; started_at: string; finished_at: string }[];
  } finally {
    db.close();
  }
}

test("a nightly backup that succeeds records a done row and logs ok", async () => {
  const src = sourceDb();
  const { ok, recorded, line } = await runNightlyBackup({ dbPath: src, destDir: join(dir, "backups"), retention: { daily: 14, monthly: 12 }, now: NOW });

  expect(ok).toBe(true);
  expect(recorded).toBe(true);
  expect(line).toMatch(/^2026-11-05T12:00:00\.000Z backup ok .*app-\d{8}-\d{6}\.db work=1 library_entry=0 pruned=0$/);
  const rows = backupRows(src);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ type: "backup", status: "done", started_at: NOW.toISOString() });
  expect(JSON.parse(rows[0].summary)).toMatchObject({ work: 1, library_entry: 0 });
});

test("a nightly backup that fails records a failed row with the error and logs FAILED", async () => {
  const src = sourceDb();
  // daily and monthly both 0 is rejected before anything is copied.
  const { ok, line } = await runNightlyBackup({ dbPath: src, destDir: join(dir, "backups"), retention: { daily: 0, monthly: 0 }, now: NOW });

  expect(ok).toBe(false);
  expect(line).toMatch(/^2026-11-05T12:00:00\.000Z backup FAILED .*cannot both be 0/);
  const rows = backupRows(src);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ type: "backup", status: "failed" });
  expect(JSON.parse(rows[0].summary).error).toMatch(/cannot both be 0/);
});

test("a good backup whose run can't be recorded is ok but not recorded, and says why", async () => {
  // A source with no job_run table: the snapshot works, the record write does not.
  const path = join(dir, "old.db");
  const db = new Database(path);
  db.exec("CREATE TABLE work (id INTEGER PRIMARY KEY); CREATE TABLE library_entry (id INTEGER PRIMARY KEY)");
  db.close();

  const result = await runNightlyBackup({ dbPath: path, destDir: join(dir, "backups"), retention: { daily: 14, monthly: 12 }, now: NOW });

  expect(result).toMatchObject({ ok: true, recorded: false });
  expect(result.line).toMatch(/backup ok .* \(could not record the run: no such table: job_run\)$/);
});

test("when the database itself is missing, the failure is still logged and nothing throws", async () => {
  const { ok, line } = await runNightlyBackup({ dbPath: join(dir, "missing.db"), destDir: join(dir, "backups"), retention: { daily: 14, monthly: 12 }, now: NOW });
  expect(ok).toBe(false);
  expect(line).toMatch(/backup FAILED/);
  expect(line).toMatch(/could not record the run/);
});
