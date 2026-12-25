import Database from "better-sqlite3";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, expect, test } from "vitest";
import { backupDatabase, selectKeep, snapshotName, verifySnapshot } from "../app/lib/backup.server";

const n = (ymd: string) => `app-${ymd}-030000.db`;

test("snapshotName formats local time, zero-padded", () => {
  expect(snapshotName(new Date(2026, 0, 5, 4, 7, 9))).toBe("app-20260105-040709.db");
});

test("daily keeps the newest N regardless of input order", () => {
  const names = [n("20261001"), n("20261003"), n("20261002")];
  expect(selectKeep(names, { daily: 2, monthly: 0 })).toEqual(new Set([n("20261002"), n("20261003")]));
});

test("several snapshots in a day count as one day: older days keep their last, the newest two keep all", () => {
  const at = (day: string, time: string) => `app-202610${day}-${time}.db`;
  const names = [
    at("01", "030000"), at("02", "030000"), at("02", "140000"), at("02", "180000"),
    at("03", "030000"), at("03", "150000"), at("04", "030000"), at("04", "160000"),
  ];
  expect([...selectKeep(names, { daily: 3, monthly: 0 })].sort()).toEqual([
    at("02", "180000"), at("03", "030000"), at("03", "150000"), at("04", "030000"), at("04", "160000"),
  ]);
  expect([...selectKeep(names, { daily: 1, monthly: 0 })].sort()).toEqual([at("04", "030000"), at("04", "160000")]);
});

test("monthly keeps each month's earliest snapshot, across a year boundary", () => {
  const names = [n("20261215"), n("20261203"), n("20270102"), n("20270120"), n("20261130")];
  expect(selectKeep(names, { daily: 0, monthly: 2 })).toEqual(new Set([n("20261203"), n("20270102")]));
});

test("a month with no snapshot is skipped, not counted against the monthly limit", () => {
  // Nothing in 2026-08: if the gap consumed a slot, 20260705 would be dropped.
  const names = [n("20260705"), n("20260910"), n("20261001"), n("20261002")];
  expect(selectKeep(names, { daily: 1, monthly: 3 })).toEqual(
    new Set([n("20260705"), n("20260910"), n("20261001"), n("20261002")]),
  );
});

test("the tiers are a union: a snapshot both daily and monthly is kept once", () => {
  const names = [n("20260930"), n("20261001"), n("20261002")];
  expect(selectKeep(names, { daily: 2, monthly: 1 })).toEqual(new Set([n("20261001"), n("20261002")]));
});

test("fewer snapshots than the limits keeps them all, and non-snapshot names are never selected", () => {
  const names = [n("20261001"), "notes.bak", "app-20261002-030000.db.partial", "backup.log"];
  expect(selectKeep(names, { daily: 14, monthly: 12 })).toEqual(new Set([n("20261001")]));
});

test.each([
  { daily: 0, monthly: 0 },
  { daily: -1, monthly: 12 },
  { daily: 14, monthly: 1.5 },
])("selectKeep rejects retention %o", (retention) => {
  expect(() => selectKeep([n("20261001")], retention)).toThrow(/retention/);
});

let dir: string;
let handles: Database.Database[] = [];
const retention = { daily: 14, monthly: 12 };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "backup-test-"));
});

afterEach(() => {
  for (const h of handles) h.close();
  handles = [];
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A WAL-mode source whose rows are still in the -wal file. The writer stays open (closed in
 * afterEach) because closing the last connection checkpoints the WAL into the main file, which
 * would let a naive copy pass too.
 */
function walSource(works: number): string {
  const path = join(dir, "src.db");
  const db = new Database(path);
  handles.push(db);
  db.pragma("journal_mode = WAL");
  db.pragma("wal_autocheckpoint = 0");
  db.exec("CREATE TABLE work (id INTEGER PRIMARY KEY); CREATE TABLE library_entry (id INTEGER PRIMARY KEY)");
  const insert = db.prepare("INSERT INTO work DEFAULT VALUES");
  for (let i = 0; i < works; i++) insert.run();
  db.prepare("INSERT INTO library_entry DEFAULT VALUES").run();
  return path;
}

test("the snapshot includes writes still in the WAL and is one self-contained file", async () => {
  const src = walSource(50);
  expect(statSync(`${src}-wal`).size).toBeGreaterThan(0);
  const dest = join(dir, "backups");

  const result = await backupDatabase({ dbPath: src, destDir: dest, retention, now: new Date(2026, 9, 19, 3, 0, 0) });

  expect(result.path).toBe(join(dest, "app-20261019-030000.db"));
  expect(result.counts).toEqual({ work: 50, library_entry: 1 });
  expect(result.pruned).toEqual([]);
  expect(readdirSync(dest)).toEqual(["app-20261019-030000.db"]);
  const snap = new Database(result.path, { readonly: true });
  handles.push(snap);
  expect(snap.pragma("journal_mode", { simple: true })).toBe("delete");
  expect((snap.prepare("SELECT COUNT(*) AS n FROM work").get() as { n: number }).n).toBe(50);
});

test("the snapshot leaves out space the library has freed", async () => {
  const src = walSource(1);
  const db = handles[0];
  db.exec("CREATE TABLE junk (x)");
  db.prepare("INSERT INTO junk VALUES (zeroblob(1000000))").run();
  db.exec("DELETE FROM junk");
  const { path } = await backupDatabase({ dbPath: src, destDir: join(dir, "backups"), retention, now: new Date(2026, 9, 19, 3, 0, 0) });
  expect(statSync(path).size).toBeLessThan(100_000);
});

/**
 * Inserts into `work` from a second thread, as fast as it can, until stopped. A thread rather
 * than a timer: backupDatabase's backup-then-count runs without yielding to this event loop, so
 * only a writer outside it can land a commit between the two.
 */
async function startWriter(path: string): Promise<() => Promise<void>> {
  const stop = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(
    `const { workerData, parentPort } = require("node:worker_threads");
     const Database = require(workerData.driver);
     const db = new Database(workerData.path);
     db.pragma("busy_timeout = 5000");
     const insert = db.prepare("INSERT INTO work DEFAULT VALUES");
     insert.run();
     parentPort.postMessage("ready");
     while (Atomics.load(workerData.stop, 0) === 0) insert.run();
     db.close();`,
    { eval: true, workerData: { path, stop, driver: createRequire(import.meta.url).resolve("better-sqlite3") } },
  );
  await new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
  });
  return async () => {
    Atomics.store(stop, 0, 1);
    await new Promise((resolve) => worker.once("exit", resolve));
  };
}

test("a write landing during the backup does not fail verification", async () => {
  const src = walSource(50);
  // About 500 pages, so each backup takes several of better-sqlite3's 100-page steps with the
  // writer committing between them, as it would against the real library.
  const pad = handles[0];
  pad.exec("CREATE TABLE padding (b BLOB)");
  const insertPad = pad.prepare("INSERT INTO padding VALUES (zeroblob(4000))");
  for (let i = 0; i < 500; i++) insertPad.run();
  const dest = join(dir, "backups");
  const stopWriter = await startWriter(src);
  const failures: string[] = [];
  try {
    for (let i = 0; i < 20; i++) {
      await backupDatabase({ dbPath: src, destDir: dest, retention, now: new Date(2026, 9, 19, 3, 0, i) }).catch(
        (error: Error) => failures.push(error.message),
      );
    }
  } finally {
    await stopWriter();
  }

  expect(failures).toEqual([]);
});

test("pruning deletes exactly what selectKeep excludes and leaves other files alone", async () => {
  const src = walSource(1);
  const dest = join(dir, "backups");
  mkdirSync(dest);
  writeFileSync(join(dest, "notes.bak"), "x");
  writeFileSync(join(dest, "app-old.db.partial"), "x");
  const runs = [
    new Date(2026, 8, 30, 3, 0, 0),
    new Date(2026, 9, 1, 3, 0, 0),
    new Date(2026, 9, 2, 3, 0, 0),
    new Date(2026, 9, 3, 3, 0, 0),
  ];

  const pruned: string[] = [];
  for (const now of runs) {
    pruned.push(...(await backupDatabase({ dbPath: src, destDir: dest, retention: { daily: 2, monthly: 1 }, now })).pruned);
  }

  // daily 2 -> 1002, 1003; monthly 1 -> October's earliest, 1001. September's only one goes on the third run.
  expect(pruned).toEqual(["app-20260930-030000.db"]);
  expect(readdirSync(dest).sort()).toEqual([
    "app-20261001-030000.db",
    "app-20261002-030000.db",
    "app-20261003-030000.db",
    "app-old.db.partial",
    "notes.bak",
  ]);
});

test("a failed verification keeps no file and rethrows", async () => {
  const src = walSource(1);
  const dest = join(dir, "backups");
  const verify = () => {
    throw new Error("verification boom");
  };

  await expect(backupDatabase({ dbPath: src, destDir: dest, retention, now: new Date(2026, 9, 19), verify })).rejects.toThrow(
    "verification boom",
  );
  expect(readdirSync(dest)).toEqual([]);
});

test("verifySnapshot rejects a count that does not match the source", async () => {
  const src = walSource(3);
  const { path } = await backupDatabase({ dbPath: src, destDir: join(dir, "backups"), retention, now: new Date(2026, 9, 19) });

  expect(() => verifySnapshot(path, { work: 4, library_entry: 1 })).toThrow(/work count mismatch: snapshot has 3, source has 4/);
  expect(() => verifySnapshot(path, { work: 3, library_entry: 1 })).not.toThrow();
});

test.each([
  { daily: 0, monthly: 0 },
  { daily: -1, monthly: 12 },
])("rejects retention %o before creating anything", async (bad) => {
  const src = walSource(1);
  const dest = join(dir, "backups");

  await expect(backupDatabase({ dbPath: src, destDir: dest, retention: bad, now: new Date() })).rejects.toThrow(/retention/);
  expect(existsSync(dest)).toBe(false);
});

test("a missing source database throws and creates nothing", async () => {
  const dest = join(dir, "backups");
  const missing = join(dir, "nope.db");

  await expect(backupDatabase({ dbPath: missing, destDir: dest, retention, now: new Date() })).rejects.toThrow();
  expect(existsSync(dest)).toBe(false);
  expect(existsSync(missing)).toBe(false);
});
