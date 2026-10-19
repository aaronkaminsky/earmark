# Automated backups — design

**ROADMAP item:** "Backups are still entirely manual." Nothing runs a backup on a schedule; the
README documents only manual `sqlite3 .backup` and checkpoint-then-copy. A `cp`-based backup once
came out 11 works short right before a destructive migration, because it missed the WAL.

## Decisions (locked with the user, 2026-10-19)

- The app runs via `npm` on this Mac, so the scheduler is a **macOS launchd agent**, independent of
  whether the app is running. launchd also runs a missed calendar job once on wake, which cron does not.
- Destination is a **local folder** (`BACKUP_DIR`). Off-machine copies come from pointing it at a
  synced folder; no upload code.
- Scope is the **database only**. `data/scans` is not backed up.
- Retention is **two tiers, daily + monthly**, so damage noticed late can still be undone from a
  month-start snapshot. A weekly middle tier was offered and declined.
- Rejected: an in-app `setInterval` (only runs while the app is up) and a `sqlite3`-CLI shell script
  under cron (untestable, CLI dependency, no wake catch-up).

## Components

### `app/lib/backup.server.ts`

`backupDatabase({ dbPath, destDir, retention, now })`, with `retention = { daily, monthly }`,
returning a `Promise<BackupResult>`, where
`BackupResult = { path: string; counts: { work: number; library_entry: number }; pruned: string[] }`.

1. Opens `dbPath` with a raw `better-sqlite3` connection, `readonly: true`. It must **not** use
   `getDb()`: that runs migrations, `restampSeriesMediaTypes` and `mergeDuplicateSeries` against
   the real library. Throws if `dbPath` does not exist (better-sqlite3 readonly does this already).
2. `mkdirSync(destDir, { recursive: true })`, then `db.backup()` (SQLite's online backup API, which
   includes WAL contents and is safe while the app writes) to
   `app-YYYYMMDD-HHMMSS.db.partial`, timestamp from `now` in local time.
3. Verifies the partial file by opening it read-only:
   - `PRAGMA integrity_check` must return exactly `ok`;
   - `COUNT(*)` of `work` and `library_entry` must equal the source's counts, read from the source
     connection immediately after the backup completes.
   On any failure it deletes the partial file and throws an `Error` naming what failed. A concurrent
   write between backup and count can cause a spurious mismatch; at a 03:00 run on a single-user
   app that is acceptable — the run fails loudly and the next one succeeds. No retry loop.
4. Renames `.partial` to `app-YYYYMMDD-HHMMSS.db` (atomic on the same filesystem), so no
   half-written file ever carries a final name.
5. Prunes: lists `destDir` and considers only names matching `^app-\d{8}-\d{6}\.db$`. Any other
   file — including hand-made `*.bak` files, the log, and stray `.partial` files — is never touched.
   Which snapshots survive is decided by an exported pure function
   `selectKeep(names, { daily, monthly }): Set<string>`, the union of:
   - **daily**: the newest `daily` snapshots (the timestamp format sorts lexically);
   - **monthly**: for each of the newest `monthly` distinct calendar months (`YYYYMM` from the
     name, so local time) that have a snapshot, the **earliest** snapshot in that month. Earliest,
     not latest, so a month's representative never moves forward onto data damaged later that month.
   Everything not in the set is deleted. `daily` and `monthly` must be integers ≥ 0 and not both 0;
   otherwise throw before doing anything (both 0 would delete every snapshot, including the new one).
   The newest snapshot is always kept when `daily ≥ 1`; with `daily = 0` it is kept only if it is
   its month's earliest.

### `scripts/backup-db.ts`

Thin CLI: reads `DATABASE_PATH` (via `databasePath()`), `BACKUP_DIR` (default `data/backups`) and
`BACKUP_KEEP_DAILY` (default 14) and `BACKUP_KEEP_MONTHLY` (default 12) through new
`config.server.ts` getters `backupDir()` / `backupRetention()`. Each count falls back to its default
on a value that is not a non-negative integer, matching `defaultVisionModel()`'s
"a typo in an optional env var must not stop things" rule. Prints one line on success
(`<iso time> backup ok <path> work=N library_entry=N pruned=K`) and one on failure
(`<iso time> backup FAILED <message>`), exiting 1 on failure. An `npm run backup` script runs it
with `.env` loaded.

### `scripts/install-backup-agent.sh`

Writes `~/Library/LaunchAgents/com.didireadthat.backup.plist` and (re)loads it with
`launchctl bootout` / `bootstrap gui/$UID`. The plist uses:
- absolute `node` path (`command -v node` at install time) — launchd has no user PATH;
- `WorkingDirectory` = the **main checkout**, derived from `git rev-parse --git-common-dir`, so
  running the installer from a worktree still points at the real library;
- `StartCalendarInterval` 03:00 daily;
- stdout/stderr appended to `<BACKUP_DIR or data/backups>/backup.log`.

The user runs the installer; it changes their login items. A `--uninstall` flag boots it out and
removes the plist. README notes the TCC caveat: a `BACKUP_DIR` under `~/Documents` or `~/Desktop`
needs node granted access.

## Docs

- README "Backups": replace with automated setup (`npm run backup`, installer, env vars), restore
  steps (stop the app; copy a snapshot over `data/app.db`; delete `app.db-wal` and `app.db-shm`;
  start the app), and keep the manual `sqlite3 .backup` line. Keep the `/export` caveat.
- `.env.example`: add commented `BACKUP_DIR` / `BACKUP_KEEP_DAILY` / `BACKUP_KEEP_MONTHLY`.
- ROADMAP: strike the item with a resolution note.
- `data/` is already gitignored, so `data/backups` needs no `.gitignore` change.

## Testing (vitest, `tests/backup.test.ts`)

Against a temp-dir file database in WAL mode, with `wal_autocheckpoint = 0` and rows written after
creation so they are provably still in `-wal` (assert the `-wal` file is non-empty first):
- the snapshot contains those rows and is a self-contained file (opened with no `-wal` beside it);
- the returned counts match;
- `selectKeep` on synthetic names: daily-only keeps the newest N; monthly keeps each month's
  earliest, across a year boundary (`202612` → `202701`); the union does not double-count a
  snapshot that is both; months with no snapshot are skipped rather than counted; fewer snapshots
  than the limits keeps them all;
- pruning through `backupDatabase` with `{ daily: 2, monthly: 1 }` across runs in two months
  deletes exactly what `selectKeep` excludes, and leaves a planted `notes.bak` and
  `app-old.db.partial` untouched;
- a forced verification failure (injected via a test seam, e.g. an optional `verify` override)
  leaves no `.partial` and no final file, and throws;
- `{ daily: 0, monthly: 0 }` and a negative or non-integer count throw without creating anything;
- a missing `dbPath` throws.
`config.test.ts` gets cases for `backupDir()` / `backupRetention()` defaults, env override, and the
fallback on garbage. The installer is not unit-tested; it is verified by running it and checking
`launchctl print gui/$UID/com.didireadthat.backup` plus a manual `launchctl kickstart`.

## Out of scope

Upload to a remote, backing up `data/scans`, restore via the UI, a weekly retention tier.
