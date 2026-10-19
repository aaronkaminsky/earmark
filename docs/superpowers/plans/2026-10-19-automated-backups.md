# Automated Backups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A nightly, verified, self-pruning snapshot of the SQLite library, run by a macOS launchd agent.

**Architecture:** `app/lib/backup.server.ts` holds the logic: a pure `selectKeep` retention function and an async `backupDatabase` that uses SQLite's online backup API, verifies the copy, renames it into place and prunes. `scripts/backup-db.ts` is a thin CLI over it (`npm run backup`); `scripts/install-backup-agent.sh` installs a launchd agent that runs the CLI daily at 03:00 from the main checkout.

**Tech Stack:** better-sqlite3 (`Database#backup`, `pragma`), Node fs, vitest, bash + launchctl.

**Spec:** `docs/superpowers/specs/2026-10-19-automated-backups-design.md`

## Global Constraints

- The backup must **never** call `getDb()` or `createTestDb()` — those run migrations and series merges. Open the source with `new Database(path, { readonly: true, fileMustExist: true })`.
- Snapshot names are exactly `app-YYYYMMDD-HHMMSS.db` (local time); pruning only ever considers names matching `^app-\d{8}-\d{6}\.db$`. Nothing else in the backup directory is ever deleted.
- Retention is `{ daily, monthly }`: integers ≥ 0, not both 0. Defaults 14 / 12. Monthly keeps each month's **earliest** snapshot.
- Env vars: `BACKUP_DIR` (default `data/backups`), `BACKUP_KEEP_DAILY` (default 14), `BACKUP_KEEP_MONTHLY` (default 12). An unparseable count falls back to its default.
- Probe result (verified 2026-10-19): a `db.backup()` copy of a WAL database is itself in WAL mode. Verification switches it to `journal_mode = DELETE` so the snapshot is one self-contained file.
- Baseline: `npm test` = 47 files / 601 tests passing. Run tests with `npx vitest run <file>`; typecheck with `npm run typecheck`.

---

### Task 1: Retention selection (`selectKeep`, `snapshotName`)

**Files:**
- Create: `app/lib/backup.server.ts`
- Test: `tests/backup.test.ts`

**Interfaces:**
- Produces: `type Retention = { daily: number; monthly: number }`; `validateRetention(r: Retention): void` (throws an `Error` whose message contains `retention`); `snapshotName(now: Date): string`; `selectKeep(names: string[], r: Retention): Set<string>`; `SNAPSHOT_RE: RegExp`.

- [ ] **Step 1: Write the failing tests** — create `tests/backup.test.ts`:

```ts
import { expect, test } from "vitest";
import { selectKeep, snapshotName } from "../app/lib/backup.server";

const n = (ymd: string) => `app-${ymd}-030000.db`;

test("snapshotName formats local time, zero-padded", () => {
  expect(snapshotName(new Date(2026, 0, 5, 4, 7, 9))).toBe("app-20260105-040709.db");
});

test("daily keeps the newest N regardless of input order", () => {
  const names = [n("20261001"), n("20261003"), n("20261002")];
  expect(selectKeep(names, { daily: 2, monthly: 0 })).toEqual(new Set([n("20261002"), n("20261003")]));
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
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/backup.test.ts`
Expected: FAIL — cannot resolve `../app/lib/backup.server`.

- [ ] **Step 3: Implement** — create `app/lib/backup.server.ts`:

```ts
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
```

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run tests/backup.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 5: Commit**

```bash
git add app/lib/backup.server.ts tests/backup.test.ts
git commit -m "feat: daily + monthly backup retention selection"
```

---

### Task 2: `backupDatabase` — snapshot, verify, rename, prune

**Files:**
- Modify: `app/lib/backup.server.ts`
- Test: `tests/backup.test.ts`

**Interfaces:**
- Consumes: `Retention`, `validateRetention`, `snapshotName`, `selectKeep`, `SNAPSHOT_RE` from Task 1.
- Produces: `type BackupCounts = { work: number; library_entry: number }`; `type BackupResult = { path: string; counts: BackupCounts; pruned: string[] }` (`pruned` holds file **names**, not paths); `verifySnapshot(path: string, expected: BackupCounts): void`; `backupDatabase(opts: { dbPath: string; destDir: string; retention: Retention; now: Date; verify?: (path: string, expected: BackupCounts) => void }): Promise<BackupResult>`.

- [ ] **Step 1: Write the failing tests** — in `tests/backup.test.ts`, replace the two import lines at the top with:

```ts
import Database from "better-sqlite3";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { backupDatabase, selectKeep, snapshotName, verifySnapshot } from "../app/lib/backup.server";
```

and append:

```ts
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
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/backup.test.ts`
Expected: FAIL — `backupDatabase` / `verifySnapshot` are not exported. (The Task 1 tests still pass.)

- [ ] **Step 3: Implement** — in `app/lib/backup.server.ts`, add at the top:

```ts
import Database from "better-sqlite3";
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
```

and append:

```ts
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
```

- [ ] **Step 4: Run to verify pass, then typecheck**

Run: `npx vitest run tests/backup.test.ts && npm run typecheck`
Expected: PASS, 16 tests; typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add app/lib/backup.server.ts tests/backup.test.ts
git commit -m "feat: verified online database snapshot with pruning"
```

---

### Task 3: Config getters and the `npm run backup` CLI

**Files:**
- Modify: `app/lib/config.server.ts` (append)
- Modify: `tests/config.test.ts` (afterEach list + new tests)
- Create: `scripts/backup-db.ts`
- Modify: `package.json` (`scripts`)
- Modify: `.env.example` (append)

**Interfaces:**
- Consumes: `backupDatabase` from Task 2; existing `databasePath()`.
- Produces: `backupDir(): string`; `backupRetention(): { daily: number; monthly: number }`; `npm run backup`, which runs `scripts/backup-db.ts` with `.env` loaded and exits 1 on failure. Task 4's launchd agent invokes exactly `node --env-file-if-exists=.env --import tsx scripts/backup-db.ts` from the repo root.

- [ ] **Step 1: Write the failing tests** — in `tests/config.test.ts`, add to the `afterEach` body:

```ts
  delete process.env.BACKUP_DIR;
  delete process.env.BACKUP_KEEP_DAILY;
  delete process.env.BACKUP_KEEP_MONTHLY;
```

and append:

```ts
test("backupDir defaults to data/backups and honors env", async () => {
  const { backupDir } = await import("../app/lib/config.server");
  expect(backupDir()).toBe("data/backups");
  process.env.BACKUP_DIR = "/Volumes/x/backups";
  expect(backupDir()).toBe("/Volumes/x/backups");
});

test("backupRetention defaults to 14 daily and 12 monthly", async () => {
  const { backupRetention } = await import("../app/lib/config.server");
  expect(backupRetention()).toEqual({ daily: 14, monthly: 12 });
});

test("backupRetention honors env, including 0 to turn a tier off", async () => {
  process.env.BACKUP_KEEP_DAILY = "7";
  process.env.BACKUP_KEEP_MONTHLY = "0";
  const { backupRetention } = await import("../app/lib/config.server");
  expect(backupRetention()).toEqual({ daily: 7, monthly: 0 });
});

test("backupRetention falls back per tier on a value that is not a non-negative integer", async () => {
  const { backupRetention } = await import("../app/lib/config.server");
  process.env.BACKUP_KEEP_DAILY = "abc";
  process.env.BACKUP_KEEP_MONTHLY = "-3";
  expect(backupRetention()).toEqual({ daily: 14, monthly: 12 });
  process.env.BACKUP_KEEP_DAILY = "2.5";
  process.env.BACKUP_KEEP_MONTHLY = "";
  expect(backupRetention()).toEqual({ daily: 14, monthly: 12 });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/config.test.ts`
Expected: FAIL — `backupDir` / `backupRetention` are not functions.

- [ ] **Step 3: Implement the getters** — append to `app/lib/config.server.ts`:

```ts
export function backupDir(): string {
  return process.env.BACKUP_DIR || "data/backups";
}

/** Like defaultVisionModel(), a typo here falls back rather than stopping the backup. */
function retentionCount(name: string, fallback: number): number {
  const v = process.env[name]?.trim();
  return v && /^\d+$/.test(v) ? Number(v) : fallback;
}

export function backupRetention(): { daily: number; monthly: number } {
  return { daily: retentionCount("BACKUP_KEEP_DAILY", 14), monthly: retentionCount("BACKUP_KEEP_MONTHLY", 12) };
}
```

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run tests/config.test.ts`
Expected: PASS.

- [ ] **Step 5: Create the CLI** — `scripts/backup-db.ts`:

```ts
import { backupDatabase } from "../app/lib/backup.server";
import { backupDir, backupRetention, databasePath } from "../app/lib/config.server";

// One line per run either way: this is what lands in the launchd agent's backup.log.
const started = new Date();
try {
  const r = await backupDatabase({ dbPath: databasePath(), destDir: backupDir(), retention: backupRetention(), now: started });
  console.log(
    `${started.toISOString()} backup ok ${r.path} work=${r.counts.work} library_entry=${r.counts.library_entry} pruned=${r.pruned.length}`,
  );
} catch (error) {
  console.error(`${started.toISOString()} backup FAILED ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
```

In `package.json` `scripts`, add after `"e2e:server"` (add the trailing comma to the previous line):

```json
    "backup": "node --env-file-if-exists=.env --import tsx scripts/backup-db.ts"
```

Append to `.env.example`:

```
BACKUP_DIR=data/backups   # optional; where `npm run backup` writes snapshots. Point at a synced folder for an off-machine copy
BACKUP_KEEP_DAILY=14   # optional; newest N snapshots kept
BACKUP_KEEP_MONTHLY=12   # optional; earliest snapshot of each of the newest N months kept
```

- [ ] **Step 6: Smoke-test the CLI against the real library, read-only, into the scratchpad**

The worktree has no `data/`. Point at the main checkout's library (opened read-only by the script) and write into a throwaway directory (`$SCRATCH` = this session's scratchpad dir):

```bash
DATABASE_PATH=/Users/aaronkaminsky/code/did-I-read-that-already/data/app.db BACKUP_DIR="$SCRATCH/backup-smoke" npm run backup
```

Expected: one line `... backup ok .../app-YYYYMMDD-HHMMSS.db work=<~860> library_entry=<~860> pruned=0`, exit 0. Then the failure path:

```bash
DATABASE_PATH="$SCRATCH/nope.db" BACKUP_DIR="$SCRATCH/backup-smoke" npm run backup; echo "exit=$?"
```

Expected: one `... backup FAILED <better-sqlite3's open error>` line on stderr, `exit=1`, and no `nope.db` created.

- [ ] **Step 7: Full suite + typecheck, then commit**

Run: `npm test && npm run typecheck` — expected 48 files, all passing.

```bash
git add app/lib/config.server.ts tests/config.test.ts scripts/backup-db.ts package.json .env.example
git commit -m "feat: npm run backup, configured by BACKUP_DIR and retention env vars"
```

---

### Task 4: launchd installer and docs

**Files:**
- Create: `scripts/install-backup-agent.sh` (executable)
- Modify: `README.md` (`## Backups` section, line 93 to end)
- Modify: `ROADMAP.md:79`

**Interfaces:**
- Consumes: the exact CLI command from Task 3.
- Produces: `scripts/install-backup-agent.sh [--print | --uninstall]`.

- [ ] **Step 1: Create the installer** — `scripts/install-backup-agent.sh`:

```bash
#!/usr/bin/env bash
# Installs a launchd agent that runs `npm run backup`'s script daily at 03:00.
#   --print      write the plist to stdout and change nothing
#   --uninstall  unload the agent and remove its plist
set -euo pipefail

LABEL=com.didireadthat.backup
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "removed $LABEL"
  exit 0
fi

# The main checkout even when run from a worktree: --git-common-dir is the main .git directory.
REPO="$(cd "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)/.." && pwd -P)"
# launchd has no user PATH, so pin the node that is current now. better-sqlite3's native module
# is built for this node, so re-run this script after switching node versions.
NODE="$(command -v node)" || { echo "node not found on PATH" >&2; exit 1; }

# The log goes beside the snapshots. Read BACKUP_DIR the way the script will: env, then .env.
BACKUP_DIR="${BACKUP_DIR:-}"
if [[ -z "$BACKUP_DIR" && -f "$REPO/.env" ]]; then
  BACKUP_DIR="$(sed -n 's/^BACKUP_DIR=\([^#[:space:]]*\).*/\1/p' "$REPO/.env" | tail -1)"
fi
BACKUP_DIR="${BACKUP_DIR:-data/backups}"
[[ "$BACKUP_DIR" == /* ]] || BACKUP_DIR="$REPO/$BACKUP_DIR"
LOG="$BACKUP_DIR/backup.log"

plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>--env-file-if-exists=.env</string>
    <string>--import</string>
    <string>tsx</string>
    <string>scripts/backup-db.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>3</integer>
    <key>Minute</key><integer>0</integer>
  </dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
}

if [[ "${1:-}" == "--print" ]]; then
  plist
  exit 0
fi

mkdir -p "$BACKUP_DIR" "$(dirname "$PLIST")"
plist > "$PLIST"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "installed $LABEL: daily at 03:00, repo $REPO, log $LOG"
echo "run one now with: launchctl kickstart $DOMAIN/$LABEL"
```

Then: `chmod +x scripts/install-backup-agent.sh`

- [ ] **Step 2: Verify without installing**

Run: `bash -n scripts/install-backup-agent.sh && scripts/install-backup-agent.sh --print > "$SCRATCH/agent.plist" && plutil -lint "$SCRATCH/agent.plist" && cat "$SCRATCH/agent.plist"`
Expected: `OK` from plutil; `WorkingDirectory` is `/Users/aaronkaminsky/code/did-I-read-that-already` (the main checkout, **not** the worktree path); first `ProgramArguments` entry is an absolute node path; log path ends `data/backups/backup.log` under the main checkout. Do **not** run the installer without `--print` — installing is the user's step.

- [ ] **Step 3: Rewrite the README `## Backups` section** — replace from `## Backups` to end of file with:

````markdown
## Backups

The database is a single SQLite file (`DATABASE_PATH`, default `data/app.db`) running in WAL
mode: recent writes live in a sibling `app.db-wal` file until they are checkpointed. Copying
`app.db` on its own can therefore silently lose them.

### Automatic nightly backups

```bash
npm run backup                          # take one now
scripts/install-backup-agent.sh         # run it daily at 03:00 via launchd
scripts/install-backup-agent.sh --uninstall
```

Each run uses SQLite's online backup API (safe while the app is running), checks the copy with
`PRAGMA integrity_check` and matching `work` / `library_entry` row counts, and only then gives it
its final name, `app-YYYYMMDD-HHMMSS.db`. A copy that fails the check is deleted and the run exits
non-zero. Every run appends one line to `backup.log` in the backup directory.

| Variable | Default | Meaning |
|---|---|---|
| `BACKUP_DIR` | `data/backups` | Where snapshots go. Point it at a synced folder (Dropbox, etc.) for an off-machine copy. |
| `BACKUP_KEEP_DAILY` | `14` | The newest N snapshots are kept. |
| `BACKUP_KEEP_MONTHLY` | `12` | The earliest snapshot of each of the newest N months is also kept, so damage you notice late can still be undone. |

Pruning only ever deletes files named like `app-YYYYMMDD-HHMMSS.db`; anything else in the
directory is left alone. launchd runs a missed 03:00 job when the Mac next wakes.

Notes on the launchd agent:

- It always runs from the main checkout, even if you install it from a worktree.
- It pins the `node` that is on your PATH at install time. Re-run the installer after switching
  node versions.
- If `BACKUP_DIR` is under `~/Documents`, `~/Desktop` or `~/Downloads`, macOS privacy controls will
  block it until that `node` binary is granted access in System Settings → Privacy & Security.

### Restoring

1. Stop the app.
2. Copy the snapshot over the database: `cp data/backups/app-20261019-030000.db data/app.db`
3. Delete the stale WAL files: `rm -f data/app.db-wal data/app.db-shm`
4. Start the app.

### Manual alternative

`sqlite3 data/app.db ".backup 'app-backup.db'"` takes a one-off backup that is just as safe.

`/export` in the app downloads your library as JSON or CSV. That is useful for reading your data
elsewhere, but it is not a restore path: `/import` only accepts SJPL-shaped JSONL, so an export
cannot be loaded back in.
````

- [ ] **Step 4: Strike the ROADMAP item** — replace the whole line `ROADMAP.md:79` (starts `- **Backups are still entirely manual.**`) with:

```markdown
- **(Resolved 2026-10-19) Backups are automated.** `npm run backup` (`scripts/backup-db.ts` over `app/lib/backup.server.ts`) takes a snapshot with SQLite's online backup API, verifies it with `integrity_check` plus `work`/`library_entry` row counts before giving it a final name, and prunes to the newest 14 daily plus each of the last 12 months' earliest snapshot — the monthly tier exists so damage noticed weeks later still has a good copy to restore. `scripts/install-backup-agent.sh` runs it daily at 03:00 via launchd. Off-machine storage is deliberately just `BACKUP_DIR` pointed at a synced folder; `/export` is still not a restore path, since `/import` only accepts SJPL-shaped JSONL.
```

- [ ] **Step 5: Commit**

```bash
git add scripts/install-backup-agent.sh README.md ROADMAP.md
git commit -m "feat: launchd agent installer and backup docs"
```
