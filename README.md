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

The database is a single SQLite file (`DATABASE_PATH`, default
`data/app.db`; `/data/app.db` inside the Docker volume), but it runs in WAL
mode: recent writes live in a sibling `data/app.db-wal` file until they are
checkpointed into the main file. Copying `app.db` on its own can therefore
silently lose them — the `-wal` file has been observed at several MB.

To take a backup you can restore from, either:

- run `sqlite3 data/app.db ".backup 'app-backup.db'"` — safe to run while
  the app is up, and it writes one complete, self-contained file; or
- stop the app, run `sqlite3 data/app.db "PRAGMA wal_checkpoint(TRUNCATE);"`
  to fold the WAL back in, then copy `data/app.db`.

`/export` in the app downloads your library as JSON or CSV. That is useful
for reading your data elsewhere, but it is not a restore path: `/import`
only accepts SJPL-shaped JSONL, so an export cannot be loaded back in.
