# Did I Read That Already?

A single-user reading-history tracker: import your library's borrowing
history, let it resolve items against OpenLibrary/Google Books, and search
your library to answer "have I read this?" and "where did I leave off?"

## Quickstart

1. Copy the env template and fill in a session secret:

   ```bash
   cp .env.example .env
   ```

2. Generate a password hash for `APP_PASSWORD_HASH`:

   ```bash
   npx tsx scripts/hash-password.ts <your-password>
   ```

   Put the resulting hash in `.env` (or export it), along with a random
   `SESSION_SECRET` (e.g. `openssl rand -hex 32`). `SESSION_SECRET` is
   required whenever `NODE_ENV=production` — the app refuses to start
   without it.

3. Run it, either with Docker:

   ```bash
   docker compose up
   ```

   or locally with Node:

   ```bash
   npm install
   npm run dev
   ```

The app serves on `http://localhost:3000` (Docker) or
`http://localhost:5173` (`npm run dev`). Log in with the password you
hashed in step 2.

If you're upgrading an existing database, run the release-language backfill
once so existing `release` rows get their `language` column populated (the
release check only sets it going forward):

```bash
npx tsx scripts/backfill-release-language.ts
```

This is a one-off script and is safe to re-run.

### Scanning a shelf by photograph

`/add` → "Scan a photo" opens `/scan`, where a photograph of a bookshelf is turned into
reviewable library rows.

**Photographs are sent to the Anthropic API.** That is inherent to the feature. A scan costs
single-digit cents and the running total is shown on the scan page.

| Variable | Meaning |
|---|---|
| `ANTHROPIC_API_KEY` | Required for scanning. Without it `/scan` says so instead of offering the camera. |
| `VISION_MODEL` | Optional. One of `claude-opus-5` (default), `claude-sonnet-5`, `claude-haiku-4-5`; also selectable per scan. |
| `SCANS_DIR` | Optional. Where scanned photographs are stored; defaults to `data/scans`. |
| `FIXTURE_VISION` | Set to `1` to run the whole flow against fixture data with no API key and no network. |

`/scan` is the one page in this app that requires JavaScript: the photo is resized in your
browser before it is sent.

### Series data from Hardcover

Set `HARDCOVER_API_TOKEN` (hardcover.app → Settings → API) to let followed series take their
releases from Hardcover's series lists instead of author search. Each series is matched once
(by your books' ISBNs and the series name) and shown on its page, where you can unlink it or
paste a different `hardcover.app/series/…` URL. Without a token, or when Hardcover is down or
rejects the token, series fall back to author search. The API is beta, limited to 60
requests/minute and 5,000/day, and tokens expire — renew it in Hardcover's settings.

The first check after adding the token matches every followed series (a few minutes, and a manual "Check" waits for it), and fills the inbox with each series' missing books once. On a matched series, the series page compares your books with Hardcover's list and lets you add, dismiss or link books, and take Hardcover's positions.

The comparison is split into groups — the main series, spinoffs, short stories & novellas, and other books in the same world — each with its own progress, and "Next up" moves on to the other groups once the main series is read. Other editions, translations, box sets and adaptations are tucked behind "Show N hidden" (a book you own is never hidden). A Volumes/Issues switch per series decides whether collected trade paperbacks count as the main volumes; pick Issues for a comic you read issue by issue. On an owned story collection, "Contents…" lets you tick which of the series' books it holds; those stories then count as read when the collection is read.

## Importing your borrowing history

If you have an SJPL Classic Catalog "Full Display" export of your reading
history, convert it to the JSONL format the importer expects:

```bash
python3 scripts/parse_sjpl_export.py data/export_full.txt -o data/sjpl_borrowing_history.jsonl
```

Then paste the JSONL into `/import` to create a batch, resolve items
against the catalog providers, and review anything that didn't
auto-resolve. For large exports, paste in chunks of a few hundred lines
per batch — processing runs synchronously in the request, and cold runs
are rate-limited to roughly 1 second per provider lookup.

## Design docs

The spec and implementation plan live under `docs/superpowers/`:

- [`docs/superpowers/specs/2026-07-07-did-i-read-that-design.md`](docs/superpowers/specs/2026-07-07-did-i-read-that-design.md)
- [`docs/superpowers/plans/2026-07-07-phase-1-core-loop.md`](docs/superpowers/plans/2026-07-07-phase-1-core-loop.md)

## Backups

The database is a single SQLite file (`DATABASE_PATH`, default `data/app.db`) running in WAL
mode: recent writes live in a sibling `app.db-wal` file until they are checkpointed. Copying
`app.db` on its own can therefore silently lose them.

### Automatic nightly backups

The automated backup covers the `npm` setup on this Mac. Under Docker the library lives in the
`appdata` volume (`/data/app.db` inside the container), which the host agent does not see, so back
it up with `sqlite3 /data/app.db ".backup ..."` inside the container instead.

```bash
npm run backup                          # take one now
scripts/install-backup-agent.sh         # run it daily at 03:00 via launchd
scripts/install-backup-agent.sh --uninstall
```

Each run uses SQLite's online backup API (safe while the app is running), checks the copy with
`PRAGMA integrity_check` and matching `work` / `library_entry` row counts, and only then gives it
its final name, `app-YYYYMMDD-HHMMSS.db`. A copy that fails the check is deleted and the run exits
non-zero. Each scheduled run appends one line to `backup.log` in the backup directory;
`npm run backup` prints the same line to the terminal.

Each run, good or failed, is also recorded in the library database. The dashboard shows a warning
when the last run failed, or when there has been no good backup for 36 hours, which is what you
see if the scheduled job stops running altogether. Until the first backup after upgrading, it
reports that no backup has been recorded yet.

| Variable | Default | Meaning |
|---|---|---|
| `BACKUP_DIR` | `data/backups` | Where snapshots go. Point it at a synced folder (Dropbox, etc.) for an off-machine copy. |
| `BACKUP_KEEP_DAILY` | `14` | The newest N snapshots are kept. |
| `BACKUP_KEEP_MONTHLY` | `12` | The earliest snapshot of each of the newest N months is also kept, so damage you notice late can still be undone. |

Pruning only ever deletes files named like `app-YYYYMMDD-HHMMSS.db`; anything else in the
directory is left alone. launchd runs a missed 03:00 job when the Mac next wakes.

Notes on the launchd agent:

- It always runs from the main checkout, even if you install it from a worktree.
- `BACKUP_DIR` for the scheduled job is read from `.env`, not your shell.
- The log path is fixed when the installer runs, so re-run the installer after changing `BACKUP_DIR`
  in `.env`.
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
