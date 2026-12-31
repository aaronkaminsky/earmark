# Earmark

A self-hosted tracker for what you've read, what you're reading, and what's coming next in the
series you follow, so you never have to wonder "did I read this one already?" at the library or
the bookstore again.

![The Now page: books in progress, the next book in each series, and recent changes](docs/screenshots/now.png)

## Features

- **Your reading history in one place.** Read, reading, want to read and abandoned, with ratings,
  notes and covers. Full-text search across titles, authors, series and notes.
- **Books and graphic novels.** Each has its own type, and lists can show just one.
- **Films and shows too.** A show is a series with an entry for each season, and a bookmark for the
  last episode you watched.
- **Series that know where you are.** Reading order, last read, next up, and the books you're
  missing. With a [Hardcover](https://hardcover.app) token, series are matched against
  Hardcover's lists, and spinoffs, novellas and other editions are grouped and tucked away.
- **New releases from what you follow.** Follow a series or an author, and new books land in a
  releases inbox to add, dismiss, or match to a book you already have.
- **Several ways to add books.** Search OpenLibrary and Google Books, photograph a shelf and let
  Claude read the spines, or import a library borrowing history.
- **Your data stays yours.** A single SQLite file, nightly verified backups, and export to JSON
  or CSV.

| Book | Series | Releases inbox | Library |
|---|---|---|---|
| ![A book page](docs/screenshots/book.png) | ![A series page](docs/screenshots/series.png) | ![The releases inbox](docs/screenshots/releases.png) | ![The library table](docs/screenshots/library.png) |

The screenshots use generated made-up book titles attributed to long-dead authors. `scripts/seed-demo.ts` builds the same
demo library if you want to try the app before adding your own books.

## Quickstart

Earmark is a single-user app: one password, one library.

1. Copy the env template:

   ```bash
   cp .env.example .env
   ```

2. Generate a password hash and a session secret, and put both in `.env`:

   ```bash
   npx tsx scripts/hash-password.ts <your-password>   # → APP_PASSWORD_HASH
   openssl rand -hex 32                               # → SESSION_SECRET
   ```

   The app refuses to start in production without `SESSION_SECRET`.

3. Run it with Docker:

   ```bash
   docker compose up
   ```

   or with Node 24 or newer:

   ```bash
   npm install
   npm run app
   ```

   It builds the app, then serves it. After updating the code, stop it and run it again.

The app serves on `http://localhost:3000`, both ways. `npm run app` also listens on your local network, so a phone on the same Wi-Fi can open the second address it prints. On Wi-Fi you don't trust, use `HOST=localhost npm run app`, which serves only this machine. If port 3000 is already taken (often an old server still running), it stops with an error rather than moving to another port.
Log in with the password you hashed in step 2.

**On macOS**, `scripts/install-app-agent.sh` builds the app and serves it from login on, restarting it if it
stops (`--uninstall` removes it). Use it instead of `npm run app`, not beside it. The log is `data/app.log`.

To update that app, run `npm run bounce`. It pulls `main` and does only what the changes need: installs packages,
backs up the library before a database change, then rebuilds and restarts. It also restarts if `.env` changed or the
app isn't running, and does nothing if there is nothing to do. `npm run bounce -- --force` rebuilds regardless.

To work on the code, use `npm run dev` instead (`npm run dev:local` for this machine only). It picks up edits as you make them, but it reloads the page whenever a browser loses its connection to it. A phone can lose it by opening the camera, which discards the photo you were about to scan.

### Try it with demo data

```bash
npx playwright install chromium          # once; the seed script draws the covers with it
DATABASE_PATH=data/demo.db npx tsx scripts/seed-demo.ts
DATABASE_PATH=data/demo.db npm run app
```

The seed script replaces a file named `demo.db`.

## Configuration

Everything is set through environment variables; `.env.example` lists them all. Under Docker,
`docker-compose.yml` passes the ones below through from `.env`, except `DATABASE_PATH`,
`SCANS_DIR` and the backup settings, which the image fixes to the `appdata` volume, and the
notification settings and `APP_URL`, which the image can't use yet.

| Variable | Required | Meaning |
|---|---|---|
| `APP_PASSWORD_HASH` | yes | bcrypt hash of the login password (`scripts/hash-password.ts`). |
| `SESSION_SECRET` | in prod mode | Signs the login cookie. Any long random string. |
| `DATABASE_PATH` | no | SQLite file. Defaults to `data/app.db`. |
| `APP_URL` | no | The `https://` address you reach the app at through a proxy. See [Reaching it from your phone anywhere](#reaching-it-from-your-phone-anywhere). |
| `GOOGLE_BOOKS_API_KEY` | no | Raises the Google Books quota for book lookups. |
| `HARDCOVER_API_TOKEN` | no | Series lists from Hardcover. See below. |
| `TMDB_TOKEN` | no | Looks up films and shows. See below. |
| `ANTHROPIC_API_KEY` | no | Enables shelf scanning. See below. |
| `VISION_MODEL` | no | Model for shelf scanning: `opus` (default), `sonnet` or `haiku`, each meaning the version the app lists. |
| `SCANS_DIR` | no | Where scanned photographs are kept. Defaults to `data/scans` (`/data/scans` under Docker). |
| `BORROW_SEARCH_URL` | no | Your library's catalogue search for the "Borrow" links, with `{query}` where the search terms go, e.g. `https://yourlibrary.bibliocommons.com/v2/search?query={query}&searchType=keyword`. A BiblioCommons library is searched by title and author, whatever search the address names. Defaults to WorldCat. |
| `BACKUP_DIR`, `BACKUP_KEEP_DAILY`, `BACKUP_KEEP_MONTHLY` | no | See [Backups](#backups). |
| `NTFY_TOPIC` | no | Turns on phone notifications; works as a password. See [Notifications](#notifications). |
| `NTFY_SERVER` | no | The ntfy server to send through. Defaults to `https://ntfy.sh`. |
| `NTFY_TOKEN` | no | Access token, for an ntfy server that needs a login. |

### Series data from Hardcover

Set `HARDCOVER_API_TOKEN` (hardcover.app → Settings → API) to let followed series take their
books and releases from Hardcover's series lists instead of searching by author. Each series is
matched once by its books' ISBNs and name; you can unlink it, or paste a different
`hardcover.app/series/…` URL on the series page.

A matched series page compares your books with Hardcover's list, split into the main series,
spinoffs, short stories and novellas, and other books in the same world. Other editions,
translations and box sets are hidden unless you own them.

Hardcover's API is in beta at the time of writing this, limited to 60 requests a minute and 5,000 a day, and tokens expire
after a year. Without a token, or when Hardcover is down, series fall back to author search.

### Films and shows from TMDB

Films and shows are looked up at [TMDB](https://www.themoviedb.org), which is free for personal use.
Create an account, ask for a key under Settings → API, and set `TMDB_TOKEN` to the long **API Read
Access Token**, not the shorter API key. Then restart, and choose Movies & TV on the Add page.
Without a token you can still add films and seasons by hand.

TMDB doesn't allow its data to be kept for more than six months, so Earmark asks again every three
months. If it can't for six months, the plots, posters and episode counts from TMDB are cleared. Your
own records stay.

Follow a show to hear of its new seasons, or a series of films to hear of new films in the TMDB
collections its films belong to. They arrive in Releases, as new books do.

The switch in the sidebar (at the top on a phone) shows only books, only films and shows, or both. Each
device remembers its own choice. A link always opens its page, whichever side is chosen.

### Loading your Netflix or Prime Video history

Ask Netflix for a copy of your data (Account, then Security & Privacy), and when it arrives choose
`ViewingActivity.csv` on the Import page. Your browser reads the file and sends Earmark only the profile
you pick. The titles are then looked up at TMDB, so this needs `TMDB_TOKEN`; a long history takes several
minutes, and you can start reviewing while it runs.

For Prime Video, ask Amazon for your Prime Video data (Account, then Request My Data) and choose `Viewing History.csv`. Only titles,
days and how long you watched are sent; the file's location and device details stay in your browser. Prime doesn't
say which profile watched something, so look out for other people's. It has a review of its own.

The review sorts everything into piles. Untick what someone else watched, then add a page at a time; your
place is kept between visits. A season you only partly watched comes in as Abandoned, with the episode you
reached. Press **Pick up again** to have it on Now instead, or choose **Want to watch** if you only mean to. Something already in your library keeps its status unless you press **Mark it watched**. Loading a newer file later brings only what is new.

### Scanning a shelf by photograph

"Add book" → "Scan a photo" turns a photograph of a bookshelf into rows you review before
anything is added.

**Photographs are sent to the Anthropic API.** A scan costs a few cents, and the running total
is shown on the scan page. Without `ANTHROPIC_API_KEY` the page says so instead of offering the
camera. Set `FIXTURE_VISION=1` to try the flow with canned results and no API key.

The photo is made smaller in your browser before it is sent.

## Importing a borrowing history

`/import` takes a borrowing history as JSONL, one item per line, resolves each item against
OpenLibrary and Google Books, and asks you to review anything it couldn't match. Lookups are
rate-limited to about one a second, so paste large histories in batches of a few hundred lines.

The included converter handles the San José Public Library's Classic Catalog "Full Display"
export:

```bash
python3 scripts/parse_sjpl_export.py export_full.txt -o borrowing_history.jsonl
```

For another library, a converter that writes the same JSONL shape is the place to start.

## Notifications

Once a day, `npm run notify` checks the series and authors you follow, and sends your phone:

- **a weekly summary**, on Sunday, of new books, seasons and films found since the last one. Nothing new, no message;
- **a release-day alert** when something you want to read or watch, and marked as not out yet, comes out. It
  needs a release date, which comes from Hardcover, TMDB or the book's Details.

Messages go through [ntfy](https://ntfy.sh), a free push service, so titles pass through its
server.

1. Install the ntfy app on your phone.
2. Make a topic name nobody can guess: `openssl rand -hex 16`. Anyone who knows it can read your
   notifications.
3. Put it in `.env` as `NTFY_TOPIC`, and subscribe to the same topic in the app.
4. Send a test: `npm run notify -- --test`

**On macOS**, `scripts/install-notify-agent.sh` schedules the run daily at 09:00 with launchd
(`--uninstall` removes it). If the Mac is asleep then, it runs on wake. Like the backup agent it pins
the current `node`, so re-run it after changing versions. The log is `data/notify.log`, and the Now
page warns when a run fails or none has succeeded for 48 hours.

The Docker image doesn't include this script yet.

## Plots and book details

Book pages show a plot, tags, page count and rating, looked up on Hardcover (with a token) and then Open
Library. New books are looked up as you add them, and the daily `npm run notify` retries gaps. A library with
more than 100 books that were never looked up needs one run first:

```bash
npm run fill-details -- --dry-run   # looks everything up, reports, changes no book
npm run fill-details
```

Books waiting on Releases and on a creator's backlist get a plot too, looked up when you open the page.

## Reaching it from your phone anywhere

[Tailscale](https://tailscale.com) joins your own devices into a private network, so your phone can open the app
away from home without putting it on the public internet. The computer has to be on, awake and online.

1. Install Tailscale on the computer and sign in. On a Mac, take the
   [Standalone version](https://pkgs.tailscale.com/stable/#macos) and install its command-line tool from
   Settings → CLI integration.
2. In Tailscale's admin console, give the computer a plain name such as `earmark` **before** the next step:
   turning on HTTPS publishes the name in a public log, though not access to it.
3. On the console's DNS page, turn on MagicDNS and HTTPS certificates. On its Machines page, disable key expiry
   for the computer, or it drops off the network after 180 days.
4. Run `tailscale serve --bg 3000`. It prints the app's private address and keeps serving it after a restart.
5. Put that address in `.env`, then rebuild (`npm run app` or `npm run bounce`). Without it, pages
   open but logging in and saving are refused:

   ```bash
   APP_URL=https://earmark.your-network.ts.net
   ```

6. Install Tailscale on the phone, sign in with the same account, and open the address.

On a Mac, also turn on System Settings → Battery → Options → "Prevent automatic sleeping on power adapter when the
display is off", and leave it plugged in with the lid open.

Don't use `tailscale funnel`: it puts the app on the public internet, where only its password protects it.

## Backups

The library is one SQLite file running in WAL mode, so recent writes can sit in a sibling
`app.db-wal` file. Copying `app.db` alone can lose them; use the backup command instead.

```bash
npm run backup
```

Each run uses SQLite's online backup API (safe while the app is running), checks the copy with
`PRAGMA integrity_check` and row counts, and only then names it `app-YYYYMMDD-HHMMSS.db`. Every
run is recorded in the database, and the Now page warns when the last backup failed or when
there hasn't been a good one for 36 hours.

| Variable | Default | Meaning |
|---|---|---|
| `BACKUP_DIR` | `data/backups` | Where snapshots go. Point it at a synced folder (Dropbox, etc.) for an off-machine copy. |
| `BACKUP_KEEP_DAILY` | `14` | The last snapshot of each of the newest N days is kept, and every one from the newest two. |
| `BACKUP_KEEP_MONTHLY` | `12` | The earliest snapshot of each of the newest N months is also kept. |

Pruning only deletes files named like `app-YYYYMMDD-HHMMSS.db`.

**On macOS**, `scripts/install-backup-agent.sh` schedules the backup daily at 03:00 with
launchd (`--uninstall` removes it), logging to `data/backup.log`. It pins the current `node`, so
re-run it after switching versions. If `BACKUP_DIR` is under `~/Documents`, `~/Desktop`
or `~/Downloads`, grant that `node` access in System Settings → Privacy & Security.

**Under Docker**, the library lives in the `appdata` volume at `/data/app.db`. Back it up from
inside the running container, then copy the snapshot out:

```bash
docker compose exec app sqlite3 /data/app.db ".backup /data/app-backup.db"
docker compose cp app:/data/app-backup.db ./app-backup.db
```

### Restoring

1. Stop the app.
2. Copy the snapshot over the database: `cp data/backups/app-20261019-030000.db data/app.db`
3. Delete the stale WAL files: `rm -f data/app.db-wal data/app.db-shm`
4. Start the app.

`/export` downloads your library as JSON or CSV for use elsewhere. It isn't a restore path:
`/import` only reads borrowing-history JSONL.

## Development

```bash
npm test            # unit tests (Vitest)
npm run e2e         # end-to-end tests (Playwright), against fixture data and no network
npm run typecheck
```

[`CLAUDE.md`](CLAUDE.md) describes the layout and the rules that aren't obvious from the code, for people and
coding agents alike. Open work is in [`ROADMAP.md`](ROADMAP.md).

Design specs and implementation plans live under [`docs/superpowers/`](docs/superpowers/).
They are dated working documents and still use the app's earlier name, did-I-read-that.

## Contributing

Earmark started as a personal project and is shaped by how I read, but issues and pull
requests are welcome if you find it useful and want to fix or extend it.

## License

[Apache 2.0](LICENSE)
