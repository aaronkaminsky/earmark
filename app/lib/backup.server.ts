import Database from "better-sqlite3";
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

export type Retention = { daily: number; monthly: number };

export const SNAPSHOT_RE = /^app-(\d{6})\d{2}-\d{6}\.db$/;

export function snapshotName(now: Date): string {
  const p = (v: number) => String(v).padStart(2, "0");
  return `app-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.db`;
}

export function validateRetention(r: Retention): void {
  for (const [tier, count] of Object.entries(r)) {
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(`retention.${tier} must be a non-negative integer, got ${count}`);
    }
  }
  if (r.daily === 0 && r.monthly === 0) {
    throw new Error("retention.daily and retention.monthly cannot both be 0: that would delete every snapshot");
  }
}

/**
 * The snapshots to keep: the newest `daily`, plus the earliest snapshot of each of the newest
 * `monthly` calendar months that have one. Earliest, not latest, so a month's representative
 * never moves forward onto data that was damaged later in that month.
 */
export function selectKeep(names: string[], r: Retention): Set<string> {
  validateRetention(r);
  // The timestamp format sorts lexically, so ascending name order is chronological.
  const snapshots = names.filter((name) => SNAPSHOT_RE.test(name)).sort();
  const keep = new Set(r.daily > 0 ? snapshots.slice(-r.daily) : []);
  const earliestByMonth = new Map<string, string>();
  for (const name of snapshots) {
    const month = SNAPSHOT_RE.exec(name)![1];
    if (!earliestByMonth.has(month)) earliestByMonth.set(month, name);
  }
  const months = [...earliestByMonth.keys()].sort();
  for (const month of r.monthly > 0 ? months.slice(-r.monthly) : []) keep.add(earliestByMonth.get(month)!);
  return keep;
}

export type BackupCounts = { work: number; library_entry: number };
export type BackupResult = { path: string; counts: BackupCounts; pruned: string[] };

function countRows(db: Database.Database): BackupCounts {
  const count = (table: keyof BackupCounts) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { work: count("work"), library_entry: count("library_entry") };
}

/**
 * Throws unless the snapshot at `path` passes integrity_check and holds the source's row counts.
 * Also switches it out of WAL mode: a backup of a WAL database is itself in WAL mode, and a
 * snapshot should be one self-contained file.
 */
export function verifySnapshot(path: string, expected: BackupCounts): void {
  const db = new Database(path, { fileMustExist: true });
  try {
    db.pragma("journal_mode = DELETE");
    const integrity = db.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") throw new Error(`integrity_check returned ${String(integrity)}`);
    const actual = countRows(db);
    for (const table of Object.keys(expected) as (keyof BackupCounts)[]) {
      if (actual[table] !== expected[table]) {
        throw new Error(`${table} count mismatch: snapshot has ${actual[table]}, source has ${expected[table]}`);
      }
    }
  } finally {
    db.close();
  }
}

/**
 * Snapshots `dbPath` into `destDir` with SQLite's online backup API (safe while the app is
 * writing, and it includes the WAL), verifies the copy, and prunes old snapshots per `retention`.
 * Opens its own read-only connection: getDb() would run migrations against the real library.
 */
export async function backupDatabase(opts: {
  dbPath: string;
  destDir: string;
  retention: Retention;
  now: Date;
  verify?: (path: string, expected: BackupCounts) => void;
}): Promise<BackupResult> {
  validateRetention(opts.retention);
  const source = new Database(opts.dbPath, { readonly: true, fileMustExist: true });
  const path = join(opts.destDir, snapshotName(opts.now));
  // A crash mid-write leaves only a .partial, which pruning never treats as a snapshot.
  const partial = `${path}.partial`;
  let counts: BackupCounts;
  try {
    try {
      mkdirSync(opts.destDir, { recursive: true });
      await source.backup(partial);
      counts = countRows(source);
    } finally {
      source.close();
    }
    (opts.verify ?? verifySnapshot)(partial, counts);
  } catch (error) {
    for (const leftover of [partial, `${partial}-wal`, `${partial}-shm`]) rmSync(leftover, { force: true });
    throw error;
  }
  renameSync(partial, path);

  const names = readdirSync(opts.destDir);
  const keep = selectKeep(names, opts.retention);
  const pruned = names.filter((name) => SNAPSHOT_RE.test(name) && !keep.has(name)).sort();
  for (const name of pruned) rmSync(join(opts.destDir, name));
  return { path, counts, pruned };
}
