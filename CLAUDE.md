# Earmark

A single-user, self-hosted book tracker: one password, one SQLite library. `README.md` is for people who run it; this file is for whoever changes it.

The repository is public. Don't put the owner's reading, library contents or screenshots of a real library in code, tests, docs or PRs. Use invented titles, or `scripts/seed-demo.ts`.

## Commands

```bash
npm run typecheck                          # route types, then tsc
npm test                                   # all unit tests (Vitest)
npx vitest run tests/series.test.ts        # one file
npm run e2e                                # builds, then the browser tests (Playwright), on fixture data
```

Run all three before a PR. Don't run Vitest and Playwright at the same time: a loaded machine makes both time out. The Playwright specs share one database and run in order, and some rely on books an earlier spec added, so run the whole suite rather than one file.

## Layout

- `app/routes/`: flat routes. `_app.*` pages need a login; each has a loader, an action and its page component.
- `app/lib/*.server.ts`: queries and rules, taking `db` as the first argument. Routes stay thin and call these.
- `app/lib/*.ts` without `.server`: pure code the browser may also load. Never import a `.server` file from a component, except as a type.
- `app/providers/`: Open Library, Google Books, Hardcover, TMDB and Claude vision. Every lookup goes through `cachedFetchJson` in `http.server.ts`, which caches, waits between requests, retries and cools down. Wrap a new background job in `patient` (same file), or a rate limit gets only the one short retry a button press does.
- `app/components/`, `app/app.css`: the interface, with Tailwind 4. Dark mode follows the system.
- `app/db/schema.ts` and `drizzle/`: tables and migrations.
- `scripts/`: jobs (`backup-db`, `notify`, `fill-details`), macOS agents, demo data. Files ending in a date, such as `-2026-09`, are finished one-off fixes kept as a record: don't edit or rerun them.
- `docs/superpowers/`: dated specs and plans, true when written. Trust the code over them.
- `ROADMAP.md`: open work, known limits and deliberate choices, and what is done.

## Rules that aren't obvious from the code

- **Every loader and action needs its own `requireAuth(request)`.** The layout's check doesn't cover them: React Router runs loaders on their own.
- **Migrations run when the app opens the database**, so a new one reaches the real library at the next start. In a hand-written one, `when` in `drizzle/meta/_journal.json` must be later than the entry before it, or it is silently skipped.
- **`data/app.db` is somebody's real library.** Test on `createTestDb()` or a copy. Copy it with SQLite's `.backup`, not `cp`: recent writes may still be in `app.db-wal`.
- **A removal, a merge, or anything that clears a row from a list goes through `recordUndo`** (`app/lib/undo.server.ts`), which compares the whole library before and after, so a new table needs nothing extra. Scripts and the start-up merge of duplicate series call `deleteWork`, `mergeSeries` and the like directly and record nothing.
- **A row that leaves a list leaves a line in its place** (`useSettled`, `SettledLine`) on Tidy up, Releases and Series. The page and the action take the words from the same function in `app/lib/settled.ts`; if they differ, the line loses its Undo.
- **Films and seasons are works too.** A show is a series, each season a `work`. Use `isReading`/`isWatching` (`app/lib/media.ts`) before anything that assumes a book, and `statusWord` to show a status.
- **A page that lists or counts things follows the Books / Movies & TV switch.** Get `viewOf(db, request)` (`app/lib/side.server.ts`) in the loader and pass the rows through `pick`; cut a list to length after that, not before. Pages for one thing, scripts, alerts, Export and Undo ignore it.
- **TMDB data can't be kept over six months.** `refreshScreen` (`app/lib/screen.server.ts`) renews or clears it; a new TMDB field must be cleared there too.
- **What a person typed wins.** Lookups fill gaps and never replace a field set by hand.
- **The vision API costs money.** `FIXTURE_VISION=1` gives canned scans and `FIXTURE_PROVIDERS=1` canned book lookups.
- **`NTFY_TOPIC` works as a password.** Never log or show it.
- Read "Known limits and deliberate choices" in `ROADMAP.md` before fixing something that looks odd there.

## Tests

Tests sit in `tests/`, named after what they cover; `tests/routes.*` call loaders and actions directly. A test that something is absent must also show it would have been found, otherwise it passes when the page is empty.
