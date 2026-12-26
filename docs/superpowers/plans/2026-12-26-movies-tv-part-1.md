# Movies and TV, part 1: add and track. Implementation plan

> **For agentic workers:** run natively, task by task, test first. Steps use checkboxes.

**Goal:** Add films and shows from TMDB or by hand, and see the season and episode to resume from.

**Architecture:** A film or a season is a `work`; a show is a `series`. TMDB sits behind a small `ScreenSource` interface with
a fixture for tests. Adding, matching and refreshing live in `screen.server.ts`; pages stay thin. Wording comes from one
function that takes the type, so book pages are untouched.

**Tech stack:** as the project; no new packages.

**Spec:** `docs/superpowers/specs/2026-12-26-movies-tv-design.md`

## Global constraints

- Nothing about books changes. Existing tests pass unchanged unless they pin columns.
- `TMDB_TOKEN` goes in an `Authorization: Bearer` header only: never in a URL, cache key, log or page.
- Refresh after 90 days; clear TMDB's plot, poster and episode count after 180 days without a successful lookup.
- Notice, verbatim: "This product uses the TMDB API but is not endorsed or certified by TMDB."
- What the user typed wins. Invented titles in tests and docs.

## Review focus

1. Seasons of one show listed as possible duplicates of each other (task 1).
2. Two different shows with one name, such as a remake, merged into one series (task 3).
3. Adding a show again after recording progress: nothing recorded may change (task 3).
4. Pressing Finished by mistake, then Undo: the bookmark must survive (task 4).
5. Deleting a show's series leaving behind seasons with no status, which no page would list (task 3).

## Tasks

### 1. Types, wording and columns
`app/lib/media.ts`, `status-label.ts`, `series-type.server.ts`, `catalog.server.ts`, `covers.server.ts`, `undo.server.ts`,
`drizzle/0032_movies_tv.sql`, `schema.ts`. Tests: `tests/screen-types.test.ts`.
- Produces `isWatching(type)`, `WATCHING_SQL`, `statusWord(status, type, "lower" | "title")`, `familyOf` giving `"watching"`.
- [x] Columns `work.poster_url`, `work.episode_count`, `work.episode_count_own`, `library_entry.last_episode`.
- [x] A film series and a TV series of one name match; neither matches a book series. A Mixed series of films and seasons is `watching`.
- [x] Seasons 1 and 2 of a show are not possible duplicates; the same film twice is.
- [x] The poster shows when there is no cover of the user's own. Merging keeps poster, episode count and bookmark.

### 2. TMDB
`app/providers/tmdb.server.ts`, `types.ts`, `http.server.ts` (headers on GET), `fixture.server.ts`, `index.server.ts`, `config.server.ts`.
Tests: `tests/tmdb.test.ts`.
- Produces `ScreenSource { search(q), movie(id), show(id) }` and `getScreenSource(db): ScreenSource | null`.
- [x] Token in the header and nowhere else, including the cache and errors. 401 is an outage. 404 is null. People are left out. Season 0 is left out.

### 3. Adding
`app/lib/screen.server.ts`, `series-actions.server.ts`. Tests: `tests/screen.test.ts`.
- Produces `addMovie(db, movie, status)`, `addShow(db, show, { through, current, episode, follow })`, `addScreenByHand(db, input)`.
- [x] Watched through 2, partway through 3 at episode 4; later seasons listed with no status.
- [x] Not started: Season 1 only is want to watch. Again: only missing seasons are added.
- [x] A remake gets its own series, named with its year. A future season is Unpublished.
- [x] A film already here without a TMDB link is linked, not doubled.
- [x] Deleting the series deletes its seasons that have no status, and Undo brings them back.

### 4. Tracking
`screen.server.ts`, `read-dates.server.ts`, `book-edits*.ts`, `dashboard.server.ts`, `releases.server.ts`, `layout` loader.
Tests: `tests/screen-track.test.ts`.
- Produces `setBookmark`, `matchMovie`, `matchSeason`, `refreshScreen(db, source, { now, limit })`, `maybeStartScreenRefresh`.
- [x] Bookmark needs "watching" and stays within the episode count. Finished then Undo keeps it; watching again later starts clean.
- [x] A series with a season underway is not in Next up. The release check skips film and TV series.
- [x] Refresh updates counts and dates, never the user's; stale data clears at 180 days even without a token.

### 5. Pages
`_app.add.tsx`, `ScreenAdd.tsx`, `ScreenMatch.tsx`, `Bookmark.tsx`, `_app.credits.tsx`, the work, series, Now and Library pages.
Tests: `tests/routes.screen.test.ts`, `e2e/movies-tv.spec.ts`.
- [x] Search, add a film, add a show, add by hand, find a match, move the bookmark, finish a season, next season appears.
- [x] No Goodreads, Borrow, Buy, ISBN or Hardcover on a film or season, and "watched" wording throughout.

### 6. Docs and checks
`README.md`, `.env.example`, `docker-compose.yml`, `ROADMAP.md`, `CLAUDE.md`.
- [x] Typecheck, unit tests, browser tests, look at the pages on desktop and phone, self-review, PR.
