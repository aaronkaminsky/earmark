# UI refresh slice 3: Now home page, Library at /library — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/` becomes "Now" (Reading, Up next in series you follow, On your list, Recently changed), and the library table moves to `/library`, with old `/?q=…` links redirected there.

**Architecture:**
- `app/routes/_app._index.tsx` is moved with `git mv` to `app/routes/_app.library.tsx`, minus the Next up and Want to read cards and the notices.
- A new `_app._index.tsx` is the Now page. Its loader redirects library-style queries to `/library`.
- Reading's Finished/Undo and its note post with fetchers to the book page's existing `set_status` / `set_notes` intents (`/works/:id`), so they run the same server code and get the same `clientAction` error handling.
- Up next's "Add to want to read" posts to Now's own action, which calls the series page's `addSeriesMember`.
- New read-only queries live in `app/lib/dashboard.server.ts`.

**Tech Stack:** React Router 8 (file routes, `useFetcher`, `clientAction`), Tailwind 4 Paper tokens, Drizzle/better-sqlite3, Vitest (`renderToStaticMarkup` + `createRoutesStub`), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-21-ui-ux-refresh-design.md` (Decisions → Navigation, Now; Slices → 3)

## Global Constraints

- **Classes:** use `gray-*`/`orange-*` classes only; Paper remaps them in `app/app.css`.
- **Accent:** used only for counts, gaps and the single primary action. Buttons are quiet outlined ones (`variant="secondary"`); no new filled orange buttons.
- **Statuses** are `LIBRARY_STATUSES`. Status writes are deliberate overrides (`statusOverridden: true`), through the book page's `set_status` intent.
- **Saves:** "Every auto-save shows that it saved ("Saved") or that it failed (an error message, with the value kept). No save happens on page load or on focus alone."
- **No JS:** "Every action stays a real form submit, so it works before hydration."
- **Phone:** Android Chrome must work for Now. Check it at 412px wide.
- **Up next:** "the top 5 rows, in today's `nextUpWidget` order … Then **See all N**, linking to `/series` filtered to followed series with an unread or new book."
- **Up next actions:** "If the next book is a library work, the row offers **Start** … and **Borrow ↗** … If the next book is only in Hardcover's list … **Add to want to read** and **Borrow ↗**. … Start never creates a work."
- **Finished/Start** set the status only. They record no date and no event.
- **Attribution:** no Claude attribution in commits or PR text.

## Review Focus

1. **`library_entry.updated_at` mixes two formats.** Inserts write `datetime('now')` (`2026-11-22 10:00:00`); updates write ISO (`2026-11-22T10:00:00.000Z`). Plain text ordering puts every same-day insert before every update. Recently changed must order by real time, so use `datetime(updated_at)`. Pinned in Task 2.
2. **A Finished row vanishes on revalidation.** After Finished, the loader no longer returns that book as in progress, so the row (and the note box the spec wants right after Finished) would unmount. Rows seen at mount must stay, marked finished, until the next navigation. Pinned in Task 3 (unit test `keepFinished`, plus e2e).
3. **The legacy redirect fires on the wrong queries.** It must be driven by an explicit list of library params (`q`, `status`, `type`, `sort`, `dir`, `removed`), not "any query string". Otherwise `/?index` or an unrelated param would bounce Now to Library. Pinned in Task 1.
4. **The next book is already in progress or wanted.** Show "Reading" (no Start) for an `in_progress` next book; Start for `want_to_read` or no status. Pinned in Task 4.
5. **"Add to want to read" fails.** A forged or stale Hardcover id, a cold cache, or no Hardcover source must answer with a field error, not the error page, and must write nothing. Pinned in Task 4.

---

### Task 1: Library moves to /library; Now route with the legacy redirect; nav

**Files:**
- Move: `app/routes/_app._index.tsx` → `app/routes/_app.library.tsx` (`git mv`)
- Create: `app/routes/_app._index.tsx`
- Modify: `app/lib/nav.ts`, `app/components/AppShell.tsx` (search form `action`), `app/routes/_app.works.$id.tsx:164` (remove redirect)
- Test: `tests/routes.library.test.ts`, `tests/routes.now.test.ts` (new), `tests/nav.test.ts`, `tests/app-shell.test.ts`, `tests/routes.works.test.ts:624`, `e2e/app-shell.spec.ts`

**Interfaces:**
- Produces:
  - `LIBRARY_QUERY_PARAMS = ["q", "status", "type", "sort", "dir", "removed"] as const`, exported from `app/routes/_app._index.tsx`.
  - The Now loader's return value starts as `{ backup, releaseCheck }`; later tasks extend it.
  - Nav items `NOW = { to: "/", label: "Now", icon: House, end: true }` and `LIBRARY = { to: "/library", label: "Library", icon: Library }`.

- [ ] **Step 1: Write the failing tests**
  - In `tests/routes.now.test.ts` (same `beforeAll` / `authedRequest` boilerplate as `tests/routes.library.test.ts`):
    - `test("old library links on / redirect to /library with the same query")`: loader on `http://x/?q=dune&status=read` throws or returns a 302 `Response` whose `Location` is `/library?q=dune&status=read`. The same holds for `?removed=Foo`, and for `?sort=title&dir=asc`.
    - `test("/ with no library params is Now")`: loader on `http://x/` and on `http://x/?index` returns an object with keys `backup` and `releaseCheck` (not a Response).
  - In `tests/routes.library.test.ts`:
    - import from `../app/routes/_app.library`;
    - post to `http://x/library`;
    - the merge, follow and dismiss redirects expect `Location` `/library`.
  - `tests/routes.works.test.ts:624`: expect `/library?removed=Remove%20Confirmed`.
  - `tests/nav.test.ts` and `tests/app-shell.test.ts`:
    - the sidebar has `href="/"` labelled Now and `href="/library"`;
    - rendering `/library` marks only Library `aria-current`, and rendering `/` marks only Now;
    - the tab bar's hrefs are exactly `["/", "/library", "/releases", "/scan"]`;
    - the phone menu holds `/series`, `/creators`, `/follows` and `/import`;
    - the sidebar search form has `action="/library"`.
    - Update the existing "sidebar nav links every section" href list to `["/", "/library", "/series", "/creators", "/follows", "/releases"]`.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/routes.now.test.ts tests/routes.library.test.ts tests/nav.test.ts tests/app-shell.test.ts tests/routes.works.test.ts`
Expected: FAIL. The Now route has no redirect, `_app.library` doesn't exist, and nav hrefs differ.

- [ ] **Step 3: Implement**
  - `git mv app/routes/_app._index.tsx app/routes/_app.library.tsx`. In the moved file:
    - Delete the Next up and Want to read cards and the `BackupNotice` / `ReleaseCheckNotice` (they move to Now).
    - Drop `nextUp`, `wantToRead`, `backup` and `releaseCheck` from `widgets`, and the `maybeStartBackgroundReleaseCheck` call.
    - Point the search `Form action`, every `SortLink basePath`, the creator links (`/library?q=…`) and all three `redirect("/")` at `/library`.
    - Rename the component to `Library`.
    - The `removed` banner stays here.
  - New `_app._index.tsx`:
    - The loader runs `requireAuth`, then redirects to `/library${url.search}` when any `LIBRARY_QUERY_PARAMS` key is present.
    - Otherwise it calls `maybeStartBackgroundReleaseCheck(db, getProviders(db), getSeriesSource(db))` and returns `{ backup: backupHealth(db), releaseCheck: releaseCheckState(db) }`.
    - The component renders `<PageHeader title="Now" />`, then `BackupNotice` and `ReleaseCheckNotice`.
  - `nav.ts`:
    - `SIDEBAR_ITEMS = [NOW, LIBRARY, SERIES, CREATORS, FOLLOWS, RELEASES]`
    - `TAB_ITEMS = [NOW, LIBRARY, RELEASES, SCAN]`
    - `PHONE_MENU_ITEMS = [SERIES, CREATORS, FOLLOWS, IMPORT]`
  - `AppShell` sidebar search: `action="/library"`.
  - `_app.works.$id.tsx` remove: `redirect(\`/library?removed=…\`)`.
  - `e2e/app-shell.spec.ts`:
    - the desktop "A while typing" test types in search on `/` (it stays `/`);
    - the phone test clicks the `Library` tab and waits for `/library`, then opens Menu and clicks Series, waiting for `/series`.
  - Leave the other specs' `page.goto("/?q=…")` calls as they are. They now exercise the redirect on every run.

- [ ] **Step 4: Run tests, typecheck and the e2e suite**

Run: `npx vitest run && npm run typecheck && caffeinate -ims npx playwright test`
Expected: all unit tests pass, tsc is clean, all e2e tests pass.

- [ ] **Step 5: Commit**

```bash
git add -A app tests e2e
git commit -m "feat: move the library to /library and make / the Now page, redirecting old library links"
```

### Task 2: Now's data: reading, up-next details, new releases per series, recently changed

**Files:**
- Modify: `app/lib/dashboard.server.ts`, `app/lib/series-standing.ts` (`NextUp`, `ref`), `app/lib/releases.server.ts`
- Test: `tests/dashboard.test.ts`, `tests/series-standing.test.ts` (update its `NextUp` expectations for the new `bookId`/`status` fields)

**Interfaces:**
- Produces (Tasks 3 and 4 consume these):
  - `readingNow(db: Db): ReadingRow[]`, where `ReadingRow = { workId: number; title: string; mediaType: string; coverUrl: string | null; seriesId: number | null; seriesName: string | null; position: number | null; notes: string | null }`.
    - Returns every `in_progress` entry, most recently updated first (`datetime(le.updated_at) DESC, le.id DESC`).
    - The series is the lowest `series_id` link; the cover is `MIN(edition.cover_url)`.
  - `NextUpRow` gains `bookId: string | null`, `status: string | null`, `read: number`, `total: number`.
    - `bookId` is the Hardcover member's `externalId` (`null` on the library-progress path).
    - `status` is the next work's library status (`null` when there is no work or no entry).
    - `read/total` come from the row's group tally. For the library-progress path, `read` counts the series' works whose status is read, abandoned or excluded, and `total` counts all its works.
    - `NextUp.main/also` (series-standing) gain `bookId: string` and `status: string | null`, set in `ref()`. For contained or typed rows use the collection's status; otherwise use the member's `externalId`.
  - `nextUpWidget(db, source, limit = 5)` is unchanged apart from the row type. Callers pass `Infinity` for all rows.
  - `newReleasesBySeries(db: Db): Map<number, number>`: per series id, the count of releases with `state = 'new'` AND `${ENGLISH_OR_UNKNOWN}` on that series' follow. This matches the definition `newReleaseCount` uses.
  - `recentlyChanged(db: Db, limit = 8): RecentRow[]`, where `RecentRow = { workId: number; title: string; status: string; change: "added" | "updated"; at: string }`.
    - Covers library entries, ordered `datetime(le.updated_at) DESC, le.id DESC`.
    - `change` is `"added"` when `datetime(created_at) = datetime(updated_at)`.
    - `at` is `updated_at`, as stored.

- [ ] **Step 1: Write the failing tests** in `tests/dashboard.test.ts`
  - `test("readingNow lists in-progress books with series, newest change first")`: two in-progress works (one in a series at position 2) and one read work. It returns only the two, the later-updated first, the series one with `seriesName` and `position: 2`.
  - `test("recentlyChanged orders mixed timestamp formats by real time")`:
    - Insert entry A, then set its `updated_at` raw to `'2026-11-22 09:00:00'` and `created_at` to the same value.
    - Insert B and set both raw to `'2026-11-22 08:00:00'`, then `upsertLibraryEntry(B, { status: "read" })`, so B is now ISO and newer.
    - Set A's `updated_at` to `'2026-11-22 23:00:00'`.
    - Expect the order `[A, B]`, A with `change: "added"` and B with `"updated"`.
    - Name it so a plain `ORDER BY updated_at` fails it: `'2026-11-22 23:00:00' < '2026-11-22T…'` as text.
  - `test("newReleasesBySeries counts only new English-or-unknown releases per followed series")`: seed releases `new/en`, `new/null`, `seen/en` and `new/fr` on one series follow. Expect `get(seriesId) === 2`.
  - Update the existing `nextUpWidget` `toEqual` assertions to the new shape:
    - library path: `bookId: null`, `status: null` (or the entry's status), and `read`/`total` as computed. For "Alpha" with 1 of 2 read, that is `read: 1, total: 2`.
    - comparison tests: assert `bookId` is the fixture member id and `read`/`total` equal the main group's tally.
  - `test("nextUpWidget reports the next work's status")`: the next unread work has a `want_to_read` entry, so `status: "want_to_read"`.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/dashboard.test.ts`
Expected: FAIL. `readingNow`, `recentlyChanged` and `newReleasesBySeries` are not exported, and the shapes don't match.

- [ ] **Step 3: Implement** the three functions and the row fields, per the Interfaces above. In `nextUpWidget`, attach `read/total` from `gc.groups.find(main)` for main rows and from the group named in `standing.also` for also rows (`groupLabel(g) === standing.also.groupName`).

- [ ] **Step 4: Run tests**

Run: `npx vitest run && npm run typecheck`
Expected: all pass, tsc clean (the series page and others consuming `NextUp` still compile).

- [ ] **Step 5: Commit**

```bash
git add app/lib tests/dashboard.test.ts
git commit -m "feat: data for the Now page: reading, up-next progress and status, new releases per series, recent changes"
```

### Task 3: Now: Reading (Finished, note), On your list, Recently changed

**Files:**
- Create: `app/components/NoteField.tsx`, `app/lib/now.ts`, `app/components/ReadingList.tsx`
- Modify: `app/components/YourCopy.tsx` (use `NoteField`), `app/routes/_app._index.tsx`
- Test: `tests/now.test.ts` (new), `tests/now-render.test.ts` (new), `e2e/now.spec.ts` (new)

**Interfaces:**
- Consumes: `readingNow`, `recentWantToRead`, `recentlyChanged` (Task 2).
- Produces:
  - `NoteField({ notes, action }: { notes: string | null; action?: string })`: today's `<details>` note editor from `YourCopy`, moved verbatim.
    - It keeps blur-to-save only when changed, the no-JS "Save note" button until hydration, `aria-label="Note"` on the textarea, and the summary "Add a note…".
    - It also moves `Feedback`, exported as `SaveFeedback`.
    - `action` is passed to its `fetcher.Form`; `YourCopy` omits it.
  - `keepFinished(shown: ReadingRow[], current: ReadingRow[]): (ReadingRow & { finished: boolean })[]`, a pure function in `app/lib/now.ts`. It returns `shown`'s rows in `shown`'s order, refreshed from `current` where present, each with `finished = !current.has(workId)`, then `current` rows not in `shown`, appended unfinished.
  - The Now loader adds `reading: readingNow(db)`, `onYourList: recentWantToRead(db)` and `recent: recentlyChanged(db)`.

- [ ] **Step 1: Write the failing tests**
  - `tests/now.test.ts`:
    - `test("keepFinished keeps a row that left in-progress, marked finished, in place")`: shown `[A, B]`, current `[B]` → `[A finished, B unfinished]`.
    - `test("keepFinished appends a newly started book")`: shown `[A]`, current `[A, C]` → `[A, C]`, both unfinished.
    - `test("keepFinished takes fresh fields from current")`: B's `notes` changes in current, so the output carries the new note.
  - `tests/now-render.test.ts` renders `Now` through `createRoutesStub` (id `"index"`, path `/`) with a stubbed loader, as `tests/work-page-render.test.ts` does:
    - `test("each reading row has Finished posting set_status read to its book, and a note box")`: the markup holds a form with `action="/works/7"`, a hidden `intent` `set_status`, and a button `name="status" value="read"` labelled `Finished`, plus `aria-label="Note"`.
    - `test("with nothing in progress, Reading says so and points at Up next")`: the text is `Nothing in progress.`, with a link `href="#up-next"`.
    - `test("On your list links each book and See all to /library?status=want_to_read")`.
    - `test("Recently changed shows title, status and date")`: a row `{ title: "Dune", status: "read", change: "updated", at: "2026-11-22T10:00:00.000Z" }` renders `Dune`, `read` and `2026-11-22`.
  - `e2e/now.spec.ts` (1280×800, login helper as in `work-page.spec.ts`; it uses Dune Messiah, which core-loop imports):
    - `test("Finished keeps the row with a note box, saves the note, and the book leaves Reading after reload")`:
      1. On the book page, click `Reading` and wait for the `status=in_progress` POST.
      2. Go to `/` and click `Finished` in the Reading section, waiting for `status=read`.
      3. Expect the row still visible with the text `Marked read`.
      4. Open "Add a note…", fill `now note`, press Tab, and wait for the `set_notes` POST. Expect `Saved`.
      5. Reload. Expect Dune Messiah not in the Reading section, and in Recently changed.
      6. `finally` restore: clear the note on the book page, and leave the status at `read`.
    - `test("Undo puts a finished book back in progress")`: Finished → `Undo` (posts `status=in_progress`) → reload → the row is in Reading. Restore to `read`.
    - In a phone describe (412×900): `test("Now's Finished button is reachable on a phone")`, with a book set Reading: Finished is visible and clickable above the tab bar. Restore.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/now.test.ts tests/now-render.test.ts`
Expected: FAIL (module not found, or no such markup).

- [ ] **Step 3: Implement**
  - Extract `NoteField` and `SaveFeedback`, and switch `YourCopy` to them. Its behaviour stays unchanged; `e2e/work-page.spec.ts` is the guard.
  - `ReadingList({ rows })`:
    - holds the rows seen since mount in `useState`;
    - each render shows `keepFinished(seen, rows)` and records the union back;
    - is keyed by `useLocation().key` in the route, so it resets on navigation.
  - Each row has a cover thumb, a title link, and `seriesName #position` linking to the series, then:
    - **Unfinished:** a `useFetcher` form `action={\`/works/${workId}\`}` with `intent=set_status` and the button `status=read` "Finished" (`variant="secondary" size="sm"`).
    - **Finished:** the text `Marked read`, an `Undo` button (same form, `status=in_progress`), and `SaveFeedback`.
    - **Both:** `<NoteField notes={row.notes} action={\`/works/${workId}\`} />`.
  - Sections, in order, each an `h2`:
    - `Reading`;
    - `Up next` (id `up-next`, empty until Task 4);
    - `On your list`, shown only when non-empty, linking each title and "See all" to `/library?status=want_to_read`;
    - `Recently changed`: title link, `Badge tone={status}`, `added` or `changed`, and `at.slice(0, 10)`.
  - Use hairline-separated rows (`divide-y divide-gray-200`), not cards.
  - Ruling to ledger: without JS, Finished and the note post a document form to `/works/:id` and land on the book page with the change saved. That is acceptable before hydration, and it reuses the book page's server code instead of a copy.

- [ ] **Step 4: Run tests, typecheck, e2e**

Run: `npx vitest run && npm run typecheck && caffeinate -ims npx playwright test`
Expected: all pass, including `work-page.spec.ts` unchanged and the new `now.spec.ts`.

- [ ] **Step 5: Commit**

```bash
git add -A app tests e2e
git commit -m "feat: Now page reading list with Finished and a note, on your list, recently changed"
```

### Task 4: Now: Up next in series you follow; Add to want to read; /series?follow=next

**Files:**
- Create: `app/components/UpNextList.tsx`
- Modify: `app/routes/_app._index.tsx` (loader, `action`, `clientAction`), `app/routes/_app.series.tsx` (`next` filter), `ROADMAP.md` (slice 3 status line)
- Test: `tests/routes.now.test.ts`, `tests/now-render.test.ts`, `tests/routes.series-list.test.ts`

**Interfaces:**
- Consumes:
  - `nextUpWidget(…, Infinity)` and `newReleasesBySeries` (Task 2);
  - `addSeriesMember(db, source, seriesId, bookId, "want_to_read")` and `CompareError` (`app/lib/series-compare.server.ts`);
  - `externalLinks(title, undefined)` (`app/lib/work-page.ts`), for its `Borrow` href.
- Produces:
  - The Now loader adds `upNext: { rows: (NextUpRow & { newCount: number })[]; total: number }`, where rows are the first 5 and `total` is all rows.
  - Now `action` intent `want_series_member` with fields `seriesId` and `bookId` returns `{ ok: true }` or `data({ error }, { status: 400 })`.
  - `/series?follow=next` lists active follows whose id is in `nextUpWidget(db, source, Infinity)`. Its option label is `up next`.

- [ ] **Step 1: Write the failing tests**
  - `tests/routes.now.test.ts` (FIXTURE_PROVIDERS=1; copy `seedCompare` from `tests/routes.series-compare.test.ts`, with `follow: true`, and run its `compare_load` through the series action first):
    - `test("a Hardcover-only next book is offered, and want_series_member adds it as want to read")`:
      - the loader's `upNext.rows[0]` has `workId: null` and `bookId: "HC-CMP-2"`;
      - the action `{ intent: "want_series_member", seriesId, bookId: "HC-CMP-2" }` returns `{ ok: true }`;
      - reloading gives that row a `workId` with `status: "want_to_read"`.
    - `test("want_series_member with an unknown book id is a 400 with a message and writes nothing")`: `bookId: "HC-NOPE"` gives status 400 and `error` a non-empty string, and the work count is unchanged.
    - `test("want_series_member without a Hardcover source is a 400 with a message")`: delete `FIXTURE_PROVIDERS` and `HARDCOVER_API_TOKEN` around the call, as `tests/routes.series-hardcover.test.ts` does.
    - `test("upNext shows 5 rows and counts them all")`: seed 7 followed library-only series, each with a next unread work. Expect `rows.length === 5` and `total === 7`.
  - `tests/now-render.test.ts`:
    - `test("a library next book offers Start and Borrow; a Hardcover-only one offers Add to want to read and Borrow")`:
      - row `workId: 5, status: null` has a form `action="/works/5"` with `status=in_progress` labelled `Start`, and an `<a` whose href contains `sjpl.bibliocommons.com`, labelled `Borrow`;
      - row `workId: null, bookId: "HC-1"` has a hidden `intent` `want_series_member`, `bookId` `HC-1`, and the button `Add to want to read`, with no `Start`.
      - Assert the presence of `Start` in the first row's markup before asserting its absence in the second.
    - `test("a next book already in progress shows Reading, not Start")`: `status: "in_progress"` → the text `Reading`, and no button `Start` in that row. A sibling row in the same render does have `Start`, so the absence is not vacuous.
    - `test("progress bar and new badge")`: `read: 3, total: 7, newCount: 2` → `aria-label="3 of 7 read"` and `2 new`. `newCount: 0` → no `new`.
    - `test("See all N appears only past 5")`: `total: 7` → a link `href="/series?follow=next"` with the text `See all 7`; `total: 5` → no `See all`.
  - Series list: `test("follow=next lists only followed series with something next")`: three series, A followed with an unread work, B followed with everything read, C unfollowed with an unread work. The loader on `/series?follow=next` returns only A.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/routes.now.test.ts tests/now-render.test.ts tests/routes.series-list.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**
  - **Loader:** `const all = await nextUpWidget(db, getSeriesSource(db), Infinity)`. Join `newReleasesBySeries`, and return `{ rows: all.slice(0, 5), total: all.length }`.
  - **Action:**
    - `requireAuth`.
    - Any intent other than `want_series_member` throws a 400 `Response`.
    - Validate `seriesId` as a positive integer and `bookId` as non-empty, else return `data({ error: "That book can't be added." }, { status: 400 })`.
    - No source → `data({ error: "Hardcover is not configured." }, { status: 400 })`.
    - Call `addSeriesMember`. A caught `CompareError` → `data({ error: e.userFacing ? e.message : "That book can't be added." }, { status: 400 })`; any other error is rethrown.
    - Return `{ ok: true }`.
  - **`clientAction`:** as on the book page. It catches thrown errors for `want_series_member` and returns `{ error: "Couldn't save. Check your connection and try again." }`.
  - **`UpNextList({ rows, total })`.** Each row has:
    - a series name link;
    - a thin progress bar `div` with `role="img"` and `aria-label="{read} of {total} read"`;
    - `Badge tone="accent"` `{newCount} new` when > 0;
    - the next title (linked to `/works/:id` when it has a work), then the action:
      - `in_progress` → muted `Reading`;
      - a work → `useFetcher` `Start` (`action=/works/:id`, `set_status` `in_progress`);
      - no work → `useFetcher` `Add to want to read` (posts to `/?index`);
    - then `Borrow ↗` (`target="_blank" rel="noreferrer"`) and `SaveFeedback`.
  - **See all:** `See all {total}` → `/series?follow=next` when `total > 5`.
  - **Empty state:** when there are no rows, `No followed series with something next.` linking to `/series`.
  - **`_app.series.tsx`:** add `next` to the filter select (label `up next`). When chosen, call `listAllSeries` with `followStatus: "active"`, then filter by the ids from `nextUpWidget(db, getSeriesSource(db), Infinity)`. Keep `FOLLOW_FILTERS` for the three stored statuses, and handle `next` beside it.
  - **ROADMAP:** a slice 3 status note under the UI refresh item, in the style of the slice 1 and 2 notes.

- [ ] **Step 4: Run tests, typecheck, e2e**

Run: `npx vitest run && npm run typecheck && caffeinate -ims npx playwright test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add -A app tests ROADMAP.md
git commit -m "feat: Now page up next in followed series with Start, Add to want to read and Borrow; series up-next filter"
```

## Rulings made in this plan (the user can override)

- **On your list:** want-to-read is a short group after Up next (the spec left this to the builder). It shows the 5 most recently changed want-to-read entries, with "See all" going to the library filter.
- **Recently changed:** the source is library entries only, labelled added or changed by comparing `created_at` with `updated_at`. Merges leave no record, so they are not listed; a new event log is out of scope.
- **Finished:** has an Undo. The row stays until navigation, so a mis-click is one click to fix.
- **Phone tabs until slices 4 and 6:** Now, Library, Releases, Scan. Library stands in for Search and Releases stands in for Tidy up. Series moves to the phone menu.
- **Notices:** the background release check, and the backup and release-check notices, move from Library to Now.
- **Up next order:** series with new releases but nothing next are not added to Up next. The rows stay exactly `nextUpWidget`'s, as the spec says; the badge decorates them.
