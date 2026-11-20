# Hardcover series 2b slice 2-2 (acting in bulk) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a matched series' grouped page, the user can change a book's status from its ⋯ menu, mark read up to a row, add all of a group's missing books with one status, and open Wikipedia and reading-order searches.

**Architecture:** Pure, client-safe set-builders in a new `app/lib/series-bulk.ts` decide which works or members a bulk action touches. The UI uses them to list titles in its confirmation. The server re-runs them on a cache-only `loadComparison`, so the list shown and the set changed come from the same function. Three new `compare_*` intents in the series route call three new server functions in `app/lib/series-compare.server.ts`.

**Tech Stack:** React Router 7 (framework mode), TypeScript, Drizzle + better-sqlite3, Tailwind, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-20-hardcover-series-2b-slice-2-2-design.md`

## Global Constraints

- **Anti-goal: no silent changes.** "Mark read up to here" and "Add all missing" each show a confirmation listing exactly the titles that will change. A single row's status save needs no confirmation.
- **Anti-goal: no network calls on page load.** Bulk actions use `loadComparison(..., { cacheOnly: true })`. They never make one request per book.
- **Mark read up to here** changes only works with no entry, `want_to_read` or `in_progress`. It never touches `read`, `abandoned` or `excluded`, and never adds a missing book.
- **Add all missing** keeps 2a ruling (d): a book found to be already owned keeps its status. Allowed statuses are `want_to_read`, `in_progress` and `read`.
- **Status writes** use `upsertLibraryEntry(..., { status, statusOverridden: true })`. A status change and "Mark read up to here" record **no** read event. Add all keeps the existing add's `recordManualRead`.
- **Cold-cache error:** "Hardcover's list for this series isn't loaded, so nothing was changed. Open Manage series, choose Load Hardcover comparison, then try again." It is user-facing, shown via `compareError`.
- **Group key** is `` `${kind}:${name ?? ""}` ``, the key `SeriesComparison` already uses for `GroupTable`.
- **Quick links:**
  - `https://en.wikipedia.org/w/index.php?search=<encodeURIComponent(name)>`
  - `https://www.google.com/search?q=<encodeURIComponent(name + " reading order")>`

  They use the library series name, open with `target="_blank" rel="noreferrer"`, and show on matched and unmatched series.
- **Tests:** every expect-empty test has a positive control beside it, and every ordering test uses out-of-order input (this project's dominant defect).

## Review Focus

1. **Stale page:** a row was added or moved in another tab. The server's recomputed set wins, and a now-empty set is a quiet no-op, not an error. Pinned in Task 2.
2. **A work on two rows** (a `duplicate` row's work also owned elsewhere above the anchor) is changed once and listed once. Pinned in Task 1.
3. **An anchor whose own work is abandoned:** the books above it still change, and the anchor stays abandoned. Pinned in Task 1.
4. **Add all where a "missing" member matches an existing work by title:** that work gets the series link and keeps its status. Pinned in Task 2.
5. **Unknown group key or anchor** from a forged or stale form: a user-facing "reload" error, with no write. Pinned in Task 2.

---

### Task 1: Set-builders for the bulk actions

**Files:**
- Create: `app/lib/series-bulk.ts` (client-safe: no `.server` imports)
- Modify: `app/components/SeriesComparison.tsx` (the `GroupTable` key uses `groupKey`)
- Test: `tests/series-bulk.test.ts`

**Interfaces:**
- Consumes: `GroupedRows`, `GroupedComparison` (`app/lib/series-standing.ts`); `CompareRow`, `LibraryWork` (`app/lib/series-compare.ts`); `SeriesMember` (`app/providers/types`).
- Produces:
  - `groupKey(g: Pick<GroupedRows, "kind" | "name">): string`
  - `findGroup(gc: GroupedComparison, key: string): GroupedRows | null`
  - `rowWorks(row: CompareRow): LibraryWork[]`: `[work]` for owned/assumed, `works` for duplicate, `[]` otherwise.
  - `markReadUpTo(group: GroupedRows, bookId: string): LibraryWork[] | null`: `null` when no row has `member.externalId === bookId`. Otherwise it walks rows `0..anchor` inclusive in array order, takes `rowWorks` of each, and returns the distinct-by-`workId` works whose `status` is `null`, `"want_to_read"` or `"in_progress"`, in first-seen order.
  - `missingMembers(group: GroupedRows): SeriesMember[]`: `member` of each `kind === "missing"` row, in row order.

- [ ] **Step 1: Write the failing tests** in `tests/series-bulk.test.ts`. Build `GroupedRows` by hand with a small `lw(workId, title, status)` LibraryWork helper and a `m(id, title)` SeriesMember helper.
  - `groupKey`: `{kind:"main",name:null}` → `"main:"`; `{kind:"spinoff",name:"Khaavren Romances"}` → `"spinoff:Khaavren Romances"`.
  - `findGroup`: finds the spinoff by key among two groups; an unknown key gives `null`.
  - **markReadUpTo, positive and cut-off.** Rows: owned w30 `want_to_read`, missing, assumed w10 `in_progress`, owned w20 `read`, owned w40 `want_to_read`. Work ids are deliberately out of order. With the anchor on the w20 row:
    - expect workIds `[30, 10]`;
    - w40, below the anchor, is absent;
    - w20 (read) is absent.
  - **markReadUpTo skips done statuses.** Rows w1 `abandoned`, w2 `excluded`, w3 `null`, anchor w4 `abandoned`. Expect `[3]`. w3 is the positive control. The anchor itself stays out.
  - **markReadUpTo dedupes.** A duplicate row `[w5 want_to_read, w6 null]`, then owned w5 `want_to_read` as the anchor. Expect `[5, 6]`, with 5 once.
  - **markReadUpTo ignores contained, typed, missing and dismissed rows.** The group holds those four kinds, the contained/typed rows' collection being w7 `want_to_read`, plus owned w8 `in_progress` as the anchor. Expect `[8]`.
  - **markReadUpTo with an unknown anchor:** `"nope"` → `null`. An anchor whose set is empty → `[]`. Assert both, to tell them apart.
  - **missingMembers:** rows missing M3, owned, dismissed M9, missing M1 → `["M3","M1"]`. That is row order, not id order, and the dismissed row is excluded.

- [ ] **Step 2: Run** `npx vitest run tests/series-bulk.test.ts`. Expected: FAIL, because `app/lib/series-bulk` doesn't exist.

- [ ] **Step 3: Implement** the five functions in `app/lib/series-bulk.ts`. Then change `GroupTable`'s key in `SeriesComparison` (`key={`${g.kind}:${g.name ?? ""}`}`) to `key={groupKey(g)}`.

- [ ] **Step 4: Run** `npx vitest run tests/series-bulk.test.ts`. Expected: PASS. Then run `npm run typecheck`. Expected: no errors.

- [ ] **Step 5: Commit**
```bash
git add app/lib/series-bulk.ts tests/series-bulk.test.ts app/components/SeriesComparison.tsx
git commit -m "feat: set-builders for mark read up to here and add all missing"
```

---

### Task 2: Server actions — set status, mark read up to here, add all missing

**Files:**
- Modify: `app/lib/series-compare.server.ts`
- Test: `tests/series-compare-actions.test.ts` (append)

**Interfaces:**
- Consumes: Task 1's `findGroup`, `markReadUpTo`, `missingMembers`; existing `loadComparison`, `matchedSeries`, `inSeries`, `ingestCandidate`, `upsertLibraryEntry`, `recordManualRead`, `markRelease`, `CompareError`.
- Produces:
  - `export const COLD_CACHE_MESSAGE = "Hardcover's list for this series isn't loaded, so nothing was changed. Open Manage series, choose Load Hardcover comparison, then try again."`
  - `export function setSeriesWorkStatus(db: Db, seriesId: number, workId: number, status: LibraryStatus): void`. It throws `CompareError(…, false)` when the work is not in the series. It upserts `{ status, statusOverridden: true }` and records no event.
  - `export async function markReadUpToHere(db: Db, source: SeriesSource, seriesId: number, key: string, bookId: string): Promise<number>`. It returns the number of works changed.
  - `export async function addAllMissing(db: Db, source: SeriesSource, seriesId: number, key: string, status: LibraryStatus): Promise<number>`. It returns the number of members added.
  - A private sync helper `addMemberNow(db: Db, s: NonNullable<ReturnType<typeof matchedSeries>>, member: SeriesMember, status: LibraryStatus): number` holds the body `addSeriesMember` has today inside its transaction. `addSeriesMember` becomes `memberOf` plus `db.transaction(() => addMemberNow(...))`, with behaviour unchanged.
- **Shared rules for both bulk functions:**
  - They call `loadComparison(db, source, seriesId, { cacheOnly: true })`. `null` from an unmatched series → `CompareError("This series is not matched on Hardcover.", true)`. `null` from a cold cache → `CompareError(COLD_CACHE_MESSAGE, true)`. Tell the two apart with `matchedSeries` first.
  - An unknown group key or anchor → `CompareError("That part of the page is out of date. Reload and try again.", true)`.
  - Each writes in one `db.transaction`.

- [ ] **Step 1: Write the failing tests** (append). Reuse the file's `seed` and `source` stub. Add a `coldSource` whose `listMembers` returns `undefined` when `opts?.cacheOnly`, and `MEMBERS` otherwise. Give each test its own small `seed` and member list where needed. The stub has no `listGrouping`, so `ungrouped` puts positioned members in `"main:"`.
  - `setSeriesWorkStatus` sets `abandoned` with `statusOverridden` true and adds no `consumptionEvent` rows. A work outside the series throws `CompareError` with `userFacing === false`, and its entry is unchanged.
  - **markReadUpToHere.** Seed Act One, Act Two and Act Three, owned at positions 1–3. Set the statuses directly to `want_to_read`, `abandoned` and `want_to_read`, then link each to HB1–HB3 (`linkWorkToMember`) so the rows are `owned`. Calling it with `"main:"` and `"HB2"`:
    - returns 1;
    - Act One becomes `read` with `statusOverridden` true;
    - Act Two stays `abandoned`;
    - Act Three stays `want_to_read` (the positive control for "below the anchor");
    - no consumption events are added.
  - **markReadUpToHere with nothing to change** (everything up to the anchor is already read) returns 0 and does not throw.
  - **Cold cache:** `markReadUpToHere` with `coldSource` throws `CompareError`, with `userFacing` true and message `COLD_CACHE_MESSAGE`. Assert the message contains "Load Hardcover comparison". No entry changes.
  - **Unknown key / anchor:** `"spinoff:Nope"` and `"HB99"` each throw a user-facing `CompareError`, with no writes.
  - **addAllMissing.** Seed Act One as owned at position 1 and keep its status `abandoned`. Calling it with `"main:"` and `"read"`:
    - returns 2;
    - Act Two and Act Three are new works, in the series at positions 2 and 3, with Hardcover links HB2 and HB3, status `read`, and one dated manual event each;
    - Act One stays `abandoned`, with no new event.
  - **addAllMissing onto an existing work.** A library work titled "Act Two" exists outside the series with status `want_to_read`. After the call it is in the series, linked to HB2, still `want_to_read`, and has no event (Review Focus 4). Act Three is created, as the positive control.
  - **addAllMissing marks a pending release.** A followed series with a `new` release for Act Three ends with that release `added`.
  - **addAllMissing with `coldSource`** throws the cold-cache `CompareError` and creates no works.

- [ ] **Step 2: Run** `npx vitest run tests/series-compare-actions.test.ts`. Expected: the new tests FAIL with missing exports. The existing tests still pass.

- [ ] **Step 3: Implement** the four exports and the `addMemberNow` refactor in `app/lib/series-compare.server.ts`. `addAllMissing` passes each `row.member` from `missingMembers` straight to `addMemberNow`, with no extra `listMembers` call.

- [ ] **Step 4: Run** `npx vitest run tests/series-compare-actions.test.ts`. Expected: all PASS, including the existing `addSeriesMember` tests (the refactor must not change them).

- [ ] **Step 5: Commit**
```bash
git add app/lib/series-compare.server.ts tests/series-compare-actions.test.ts
git commit -m "feat: server actions to set status, mark read up to here and add all missing"
```

---

### Task 3: Route intents

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` (the compare intent chain, around lines 266-310)
- Test: `tests/routes.series-compare.test.ts` (append **after** the current last test)

**Interfaces:**
- Consumes: Task 2's `setSeriesWorkStatus`, `markReadUpToHere`, `addAllMissing`; `isLibraryStatus` (`app/lib/library-status.ts`).
- Produces the form contracts Task 4 posts:
  - **`compare_status`**: `workId`, `status`, which is any `LIBRARY_STATUSES` value; anything else gets a 400.
  - **`compare_mark_read`**: `group` (the group key), `bookId`.
  - **`compare_add_all`**: `group`, `status`, which must be `want_to_read`, `in_progress` or `read`; anything else gets a 400.
  - All three end in `back()`, or `back(message)` for a user-facing `CompareError`, through the existing catch.

- [ ] **Step 1: Write the failing route tests.** Append them at the end, after the current last test, which must stay last among the existing ones. Read the file's ordering note first.

  Give each test its own series name and a fixture series the file doesn't use yet. This file is its own vitest module, so the fixture's `listedSeries` set starts empty.
  - **`compare_status` with `status=excluded`** on a seeded work redirects to `/series/:id` without `compareError`. The entry becomes `excluded`. With `status=bogus`, the response is 400.
  - **Cold cache.** On a series matched to Tales Saga (`hardcoverSeriesId: 9005`), never loaded in this file, post `compare_mark_read` with `group=main:` and `bookId=HC-TLS-1`. The redirect URL's `compareError` decodes to `COLD_CACHE_MESSAGE`.
  - **Add all.** On a series matched to Flag Saga (`9007`), post `compare_load`, then `compare_add_all` with `group=main:` and `status=want_to_read`. The series then holds works titled Flag One and Flag Two, both `want_to_read`. With `status=abandoned`, the response is 400.

- [ ] **Step 2: Run** `npx vitest run tests/routes.series-compare.test.ts`. Expected: the new tests FAIL with a 400 "bad intent". The existing tests pass.

- [ ] **Step 3: Implement** the three `else if` branches. Use `needWork()` for `compare_status`. Read `group` with `String(form.get("group") ?? "")`.

- [ ] **Step 4: Run** `npx vitest run tests/routes.series-compare.test.ts`. Expected: all PASS.

- [ ] **Step 5: Commit**
```bash
git add 'app/routes/_app.series_.$id.tsx' tests/routes.series-compare.test.ts
git commit -m "feat: compare_status, compare_mark_read and compare_add_all intents"
```

---

### Task 4: UI — row menu status and mark read, group "Add all", quick links, and e2e

**Files:**
- Modify: `app/components/SeriesComparison.tsx` (`MenuItems`, `GroupTable` heading)
- Modify: `app/routes/_app.series_.$id.tsx` (the status line under the title, around lines 407-425)
- Modify: `app/providers/fixture.server.ts` (a new reserved series)
- Create: `e2e/series-bulk.spec.ts`

**Interfaces:**
- Consumes: Task 1's `groupKey`, `markReadUpTo`, `missingMembers`, `rowWorks`; Task 3's form contracts.

**UI decisions:**
- **Status control.** In `MenuItems`, for owned and assumed rows, and per work inside a duplicate row's block, add a `fetcher`-less `<Form method="post" preventScrollReset>` holding:
  - intent `compare_status` and `workId`;
  - a `<Select name="status" aria-label={`Change status of ${work.title}`} defaultValue={work.status ?? "want_to_read"}>` over `LIBRARY_STATUSES`, with labels from the existing `statusLabel`;
  - a `Save` button, `aria-label={`Save status of ${work.title}`}`.

  The label must differ from AddForm's "Status for …", which e2e already uses.
- **Mark read up to here.** For the same row kinds, render it only when `markReadUpTo(group, row.member.externalId)` is non-empty. It is a `<details>` whose summary is "Mark read up to here…", in the style of `KeepOnly`. Inside it:
  - "These N books will be marked read:" and a `<ul>` of titles;
  - a form with intent `compare_mark_read`, hidden `group={groupKey(group)}` and `bookId={row.member.externalId}`;
  - a `Mark N read` button.

  `MenuItems` and `MemberRow` need the row's `GroupedRows` threaded in. Pass `group` down from `GroupTable`.
- **Add all.** In `GroupTable`'s `<h3>` line, when `missingMembers(group).length > 0`, render a `<details>` beside the tally, with summary "Add all N missing…". Inside it:
  - a `<ul>` of the titles;
  - a form with intent `compare_add_all` and hidden `group`;
  - the existing `StatusSelect`, labelled `Status for all missing in ${groupLabel(group)}`;
  - an `Add N` button.
- **Quick links.** In the route's status-line `<p>`, append ` · Wikipedia · Reading order` as two `<a>` elements with the Global Constraints URLs. They show whether or not the series is matched, in the same orange link style as the Hardcover link.
- **Closing after submit.** The row menu already closes after a submit (PR #75). Confirm the new forms sit inside it, so the e2e can assert the closed menu.

- [ ] **Step 1: Add the reserved fixture series** to `app/providers/fixture.server.ts`, following the Flag Saga block:
  - comment: `// Reserved for e2e/series-bulk.spec.ts`;
  - `BULK_ISBN = "9780000000370"`, `BULK_SERIES_ID = "9008"`, `BULK_SLUG = "bulk-saga"`, author `"Bulk Testauthor"`;
  - the imported book is `Bulk Three` at position 3 (`externalId: "F-BK3"`);
  - entries: `HC-BLK-1` Bulk One 1 (100 readers), `HC-BLK-2` Bulk Two 2 (90), `HC-BLK-3` Bulk Three 3 (80), `HC-BLK-A` Bulk Tale A 2.2 (40), `HC-BLK-B` Bulk Tale B 2.4 (35);
  - wire it into `seriesEntries`, `seriesMatches`, the title search, `lookupByIsbn` and `booksByIsbn` (`bookId: "HC-BLK-3"`).

- [ ] **Step 2: Write the e2e** in `e2e/series-bulk.spec.ts`. Copy the login, import, follow, Match now and Load comparison steps, and the `group`/`row`/`openMenu` helpers, from `e2e/series-declutter.spec.ts`. Import the jsonl `{"title":"Bulk Three / Bulk Testauthor.","authors":["Testauthor, Bulk."],"isbns":["9780000000370"],"series":["Bulk Saga ; bk. 3."]}`. Then:
  1. **Quick links.** The page has links named "Wikipedia" (href `https://en.wikipedia.org/w/index.php?search=Bulk%20Saga`) and "Reading order" (href `https://www.google.com/search?q=Bulk%20Saga%20reading%20order`).
  2. **Status change.** Open Bulk Three's menu, select `in_progress` in "Change status of Bulk Three", and click "Save status of Bulk Three". The row shows "in progress", and its menu is closed.
  3. **Add all in main.** The main heading has "Add all 2 missing…". Open it: the list holds exactly Bulk One and Bulk Two. Choose want to read and click "Add 2". Bulk One and Bulk Two rows then show "want to read", and the main heading no longer offers Add all.
  4. **Mark read up to here.** Open Bulk Two's menu, then "Mark read up to here…". It lists Bulk One and Bulk Two and **not** Bulk Three. Click "Mark 2 read". Bulk One and Bulk Two show "read", and Bulk Three still shows "in progress".
  5. **Add all in stories.** In the Short stories & novellas group, choose read in Add all, then Add 2. Bulk Tale A and Bulk Tale B show "read".

- [ ] **Step 3: Run** `npx playwright test e2e/series-bulk.spec.ts` under `caffeinate -ims`. Expected: FAIL at step 1, because there are no Wikipedia links yet.

- [ ] **Step 4: Implement** the UI decisions above.

- [ ] **Step 5: Run** `caffeinate -ims npx playwright test`, the full e2e suite, so earlier specs' selectors are checked against the new controls. Expected: all pass. Then run `npm run typecheck` and `npx vitest run`. Expected: all pass.

- [ ] **Step 6: Commit**
```bash
git add app/components/SeriesComparison.tsx 'app/routes/_app.series_.$id.tsx' app/providers/fixture.server.ts e2e/series-bulk.spec.ts
git commit -m "feat: status, mark read up to here and add all missing on the series page; quick links"
```

---

### Task 5: Real-data check and ROADMAP

**Files:**
- Modify: `ROADMAP.md` (the 2-2 bullet becomes resolved)

- [ ] **Step 1: Real-data check on a copy of the live DB.** Run this against a copy, never the live file. Copy the latest backup from `BACKUP_DIR` to a temp path, then point `DATABASE_PATH` at it. Use a throwaway `tsx` script outside `scripts/`; it isn't committed. The script:
  - calls `loadComparison(..., { cacheOnly: true })` for Dresden and for Criminal;
  - prints `markReadUpTo` for the main group anchored at its 5th row;
  - prints `missingMembers` for every group.

  Expected: no contained or typed story appears in either list, no already-read book appears in mark-read, and the counts look sane against the page. Record the counts in the commit message.

- [ ] **Step 2: Update ROADMAP.** Replace the `2-2: acting in bulk.` sub-bullet with a `(Resolved 2026-11-XX, 2b slice 2-2)` line in the style of the 2-1 line. Name what shipped and link the spec. Change the parent bullet's "2-2 is next" accordingly.

- [ ] **Step 3: Commit**
```bash
git add ROADMAP.md
git commit -m "docs: resolve 2b slice 2-2 in the roadmap"
```
