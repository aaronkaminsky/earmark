# UI refresh slice 4: Tidy up — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new `/tidy` page gathers every cleanup signal (possible duplicates, new releases, suggested follows, three kinds of data gap with Ignore), and the sidebar and phone tab bar show its open-item count in place of the Releases link.

**Architecture:**
- Gap queries, gap Ignore and the total count live in a new `app/lib/tidy.server.ts`, backed by a new `gap_ignore` table (migration 0018).
- The Releases inbox UI (groups, open-group memory, scroll-keeping submits) moves out of `app/routes/_app.releases.tsx` into `app/components/ReleasesInbox.tsx`. Its action body moves into `app/lib/release-actions.server.ts`, parameterised by the redirect target. `/releases` keeps working as a full view using both; `/tidy` uses the same two. Nothing about the inbox's behaviour is reimplemented.
- The Library page's widget intents (`merge_duplicate_work`, `follow`, `dismiss`) move into `app/lib/cleanup-actions.server.ts`, shared by `/library` (until slice 5 deletes its widgets) and `/tidy`.
- `_app.tsx`'s loader returns `tidyCount` instead of `newReleases`; the nav item `RELEASES` is replaced by `TIDY`.

**Tech Stack:** React Router 8 (file routes, SSR), Tailwind 4 Paper tokens, Drizzle/better-sqlite3 (hand-written migration + `_journal.json` entry), Vitest (`renderToStaticMarkup` + `createRoutesStub`, route modules called directly), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-21-ui-ux-refresh-design.md` (Decisions → Navigation, Tidy up; Settled after the builder check → "What the Tidy up count counts"; Slices → 4)

## Global Constraints

- **Classes:** `gray-*`/`orange-*` only; Paper remaps them in `app/app.css`. Accent only for counts, gaps and the single primary action; buttons are `variant="secondary"`.
- **Section order, top to bottom:** "1. Possible duplicates … 2. New releases … 3. Suggested follows … 4. Data gaps". "One page, grouped sections, each collapsible, with item actions inline."
- **Gap kinds, exactly three:** "a series link with no position; a work with no creators; a work with no publication year." "Missing covers and 'in no series' are never listed."
- **Gap items:** "Each item links to its book or series page, and has **Ignore**, which hides it permanently."
- **Count:** "one per duplicate group; one per new release (matching today's Releases badge); one per suggested follow; one per un-ignored gap." Computed by the `_app` loader on every page (measured 2026-12-11 on the real library: duplicates 2–15 ms, suggestions under 1 ms).
- **Releases:** "Any move into Tidy up must keep both" — per-row submits through `useSubmit`, and open groups kept in `sessionStorage`. `/releases` stays as the full view but "leaves the nav".
- **Nav:** sidebar is Now, Tidy up (count), then Library, Series, Creators, Follows (Follows stays until slice 5). Phone tabs are Now, Tidy up (count), Library (standing in for Search until slice 6), Scan.
- **No JS:** every action is a real form submit.
- **Attribution:** no Claude attribution in commits or PR text.

Measured 2026-12-11 on the real library (1,063 works): 132 series links with no position (51 series), 13 works with no creators, 15 with no year, 29 inbox releases in 3 groups, 14 suggested follows, 0 duplicate groups.

## Review Focus

1. **Ignore collapses the list the user is working through.** After Ignore, the redirect back to `/tidy` must keep the scroll position and leave an opened gap sub-list open. Pinned in Task 5 (e2e).
2. **Ignoring one kind hides another.** A work with no creators *and* no year, ignored for "no creators", must still be listed under "no year"; ignoring one series link must not hide the same work's link in another series. Pinned in Task 1.
3. **Forged Ignore input.** An unknown `kind`, a non-integer id, or a `series_position` Ignore without `seriesId` must answer 400 and write nothing. Pinned in Task 3.
4. **A release action on Tidy up lands back on Tidy up.** `add`, `add_library`, `dismiss_selected` and `check` posted to `/tidy` must redirect to `/tidy`, not `/releases`; `add_elsewhere` still goes to the book. Pinned in Task 3.
5. **The count and the page disagree.** The sidebar number must equal the sum of what `tidyCount` counts, including suggestions beyond the Library widget's 5. Pinned in Task 1 (`tidyCount` test) and Task 3 (all suggestions listed).

---

### Task 1: Gap storage, gap queries and the count

**Files:**
- Create: `drizzle/0018_gap_ignore.sql`, `app/lib/tidy.server.ts`, `tests/tidy.test.ts`
- Modify: `drizzle/meta/_journal.json` (idx 18, tag `0018_gap_ignore`), `app/db/schema.ts`

**Interfaces:**
- Produces:
  - table `gap_ignore(kind text NOT NULL, work_id integer NOT NULL, series_id integer NOT NULL DEFAULT 0, created_at text NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (kind, work_id, series_id))`; Drizzle export `gapIgnore`. `series_id` is 0 for the two work-level kinds (a NULL would make every Ignore unique and defeat the primary key).
  - `export const GAP_KINDS = ["series_position", "no_creators", "no_year"] as const; export type GapKind = (typeof GAP_KINDS)[number];`
  - `export type DataGaps = { seriesPosition: { seriesId: number; seriesName: string; workId: number; title: string }[]; noCreators: { workId: number; title: string }[]; noYear: { workId: number; title: string }[] }`
  - `listDataGaps(db: Db): DataGaps` — un-ignored gaps only; `seriesPosition` ordered by series name then title, the others by title (all `COLLATE NOCASE`).
  - `ignoreGap(db: Db, kind: GapKind, workId: number, seriesId?: number): void` — idempotent (`ON CONFLICT DO NOTHING`); stores `seriesId ?? 0`.
  - `tidyCount(db: Db): number` — `findDuplicateWorkGroups(db).length + newReleaseCount(db) + suggestedFollows(db, -1).length` + the three gap list lengths. (`LIMIT -1` is SQLite's "no limit".)

- [ ] **Step 1: Write the failing tests** in `tests/tidy.test.ts`, on an in-memory DB (follow the setup in `tests/dashboard.test.ts`):
  - `"listDataGaps lists the three kinds and nothing else"` — seed: work A in series S with `position` null; work B with no `work_creator` rows; work C with `first_publication_year` null; work D in series S with position 2, a creator and a year; work E in no series (with creator and year). Expect `seriesPosition` = `[{seriesName: "S", title: "A", …}]`, `noCreators` contains B, `noYear` contains C, and neither D nor E appears anywhere.
  - `"ignoring a gap hides only that gap"` — work F with no creators **and** no year, in series S1 and S2, both positions null. `ignoreGap(db, "no_creators", F)` → F gone from `noCreators`, still in `noYear`. `ignoreGap(db, "series_position", F, S1)` → F still listed under S2.
  - `"ignoreGap is idempotent"` — call twice; no throw; one row in `gap_ignore`.
  - `"tidyCount sums duplicates, new releases, all suggestions and gaps"` — seed one duplicate pair, two `new` English releases on a follow, six suggestable series (two `read` works each, unfollowed), and two gaps; expect `tidyCount` = 1 + 2 + 6 + gaps (compute the gap term from `listDataGaps` so seeded works' own gaps are counted). Six suggestions proves the Library widget's limit of 5 is not applied.
  - `"migration 0018 creates gap_ignore"` — after `getDb()` on `:memory:`, `PRAGMA table_info(gap_ignore)` lists `kind, work_id, series_id, created_at`.

- [ ] **Step 2: Run** `npx vitest run tests/tidy.test.ts` — expect FAIL (module `../app/lib/tidy.server` not found).

- [ ] **Step 3: Implement** the migration, journal entry, `gapIgnore` schema export and `tidy.server.ts`. Gap queries are plain SQL on `db.$client` with `NOT EXISTS (SELECT 1 FROM gap_ignore gi WHERE gi.kind = ? AND gi.work_id = … AND gi.series_id = …)`.

- [ ] **Step 4: Run** `npx vitest run tests/tidy.test.ts tests/migrations.test.ts` — expect PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add drizzle/0018_gap_ignore.sql drizzle/meta/_journal.json app/db/schema.ts app/lib/tidy.server.ts tests/tidy.test.ts
  git commit -m "feat: data gaps with a persistent Ignore, and the Tidy up count"
  ```

### Task 2: Extract the Releases inbox and the cleanup intents (no behaviour change)

**Files:**
- Create: `app/components/ReleasesInbox.tsx`, `app/lib/release-actions.server.ts`, `app/lib/cleanup-actions.server.ts`
- Modify: `app/routes/_app.releases.tsx`, `app/routes/_app.library.tsx`, `app/lib/releases.server.ts`

**Interfaces:**
- Produces:
  - In `releases.server.ts`: `export type InboxGroup` (moved from the route, unchanged) and `inboxGroups(db: Db, opts: { showAll: boolean }): { groups: InboxGroup[]; hiddenCount: number }` — the route loader's grouping and sorting, moved verbatim.
  - `ReleasesInbox({ groups }: { groups: InboxGroup[] })` in `app/components/ReleasesInbox.tsx`: the Expand all/Collapse all buttons, `GroupBlock`s and the empty state, with `OPEN_KEY`, `hydrated`, `readOpen`, `writeOpen` moved along with it unchanged. The page header, check control and language line stay in the route.
  - `handleReleaseAction(db: Db, form: FormData, redirectTarget: string): Response | null` in `release-actions.server.ts` — the five intents `check`, `dismiss_selected`, `add`, `add_library`, `add_elsewhere` with their current validation and 400/404 responses; returns `redirect(redirectTarget)` (or `/works/:id` for `add_elsewhere`), and `null` for any other intent. `ADD_STATUSES` moves with it.
  - `handleCleanupAction(db: Db, form: FormData, redirectTarget: string): Response | null` in `cleanup-actions.server.ts` — `merge_duplicate_work`, `follow`, `dismiss` exactly as `_app.library.tsx`'s action does them now; `null` for any other intent. A `follow`/`dismiss` with a bad or unknown `seriesId` keeps its 400/404.
- Both routes' actions become: auth, parse form, `return handleX(db, form, target) ?? (() => { throw new Response("bad intent", { status: 400 }); })()` (or the equivalent `if`).

- [ ] **Step 1: Run the coverage that pins today's behaviour** — `npx vitest run tests/routes.releases.test.ts tests/routes.library.test.ts` and note the pass count. These are the regression gate for this task; no new test, because behaviour must not change.

- [ ] **Step 2: Move the code** as described. `git diff` the moved blocks against the originals: apart from imports, the `redirectTarget` parameter and the `null` fall-through, they must be identical.

- [ ] **Step 3: Run** `npx vitest run tests/routes.releases.test.ts tests/routes.library.test.ts` and `npm run typecheck` — same pass count as Step 1, typecheck clean.

- [ ] **Step 4: Commit**
  ```bash
  git add app/components/ReleasesInbox.tsx app/lib/release-actions.server.ts app/lib/cleanup-actions.server.ts app/lib/releases.server.ts app/routes/_app.releases.tsx app/routes/_app.library.tsx
  git commit -m "refactor: share the Releases inbox and the cleanup intents between pages"
  ```

### Task 3: The `/tidy` page

**Files:**
- Create: `app/routes/_app.tidy.tsx`, `tests/routes.tidy.test.ts`

**Interfaces:**
- Consumes: Task 1 (`listDataGaps`, `ignoreGap`, `GAP_KINDS`), Task 2 (`inboxGroups`, `ReleasesInbox`, `handleReleaseAction`, `handleCleanupAction`), existing `findDuplicateWorkGroups`, `suggestedFollows(db, -1)`, `releaseCheckState`, `ReleaseCheckControl`.
- Produces: route `/tidy`. Loader returns `{ duplicates, releases: { groups }, checkState, suggestions, gaps }` (English-only inbox; the language toggle stays on `/releases`). Action order: `ignore_gap` → `handleReleaseAction(db, form, "/tidy")` → `handleCleanupAction(db, form, "/tidy")` → 400.

- [ ] **Step 1: Write the failing tests** in `tests/routes.tidy.test.ts` (auth and `post` helpers as in `tests/routes.releases.test.ts`, URL `http://x/tidy`):
  - `"the loader returns every section"` — seed one gap of each kind, a duplicate pair, a followed series with a new release, and six suggestable series; assert `duplicates.length === 1`, `releases.groups.length === 1`, `suggestions.length === 6`, and each `gaps` list has its seeded item.
  - `"ignore_gap hides the item and redirects to /tidy"` — post `{intent: "ignore_gap", kind: "no_year", workId}`; expect a 302 to `/tidy` and the work gone from a fresh `listDataGaps`.
  - `test.each` `"ignore_gap rejects %o with 400 and writes nothing"` over `{kind: "no_cover", workId: "1"}`, `{kind: "no_year", workId: "x"}`, `{kind: "series_position", workId: "1"}` (no `seriesId`); assert status 400 and `gap_ignore` row count unchanged.
  - `"release adds posted to /tidy come back to /tidy"` — with a seeded inbox release, `add` → 302 `/tidy`; `add_elsewhere` → 302 `/works/<id>`; `dismiss_selected` → 302 `/tidy`.
  - `"follow and dismiss from /tidy come back to /tidy"` — each → 302 `/tidy`, with the follow created / the suppression written.
  - `"the page renders the four sections in order"` — render the route with `createRoutesStub` and loader data; the `<h2>` texts appear in the order "Possible duplicates", "New releases", "Suggested follows", "Data gaps"; each item in the gap lists links to `/works/<id>` (series-position items also link `/series/<id>`) and has a button named `Ignore`. Render with gaps present first, so the button assertion cannot pass on an empty list.

- [ ] **Step 2: Run** `npx vitest run tests/routes.tidy.test.ts` — expect FAIL (route module missing).

- [ ] **Step 3: Implement `_app.tidy.tsx`.** `PageHeader title="Tidy up"`. Each section is a `<details open>` with an `<h2>` inside `<summary>` showing its count in an accent `Badge`; an empty section still renders, with a one-line "Nothing here." so the order stays stable. The release section's summary row also holds `ReleaseCheckControl` and a "Full view" link to `/releases`. The data-gap section holds three nested `<details>` (no `open` prop, so React never resets what the user opened), titled "Series links with no position", "Books with no creators", "Books with no year", each with its count. Ignore is a `<Form method="post" preventScrollReset>` with hidden `intent`, `kind`, `workId`, `seriesId`. Duplicates and suggestions reuse the Library widget's markup and intents, restyled as lists.

- [ ] **Step 4: Run** `npx vitest run tests/routes.tidy.test.ts` and `npm run typecheck` — PASS, clean.

- [ ] **Step 5: Commit**
  ```bash
  git add app/routes/_app.tidy.tsx tests/routes.tidy.test.ts
  git commit -m "feat: Tidy up page with duplicates, releases, suggestions and data gaps"
  ```

### Task 4: Nav — Tidy up with its count replaces Releases

**Files:**
- Modify: `app/lib/nav.ts`, `app/components/AppShell.tsx`, `app/routes/_app.tsx`, `app/components/ReleaseCheck.tsx` (notice's "Details" link → `/tidy`), `tests/app-shell.test.ts`

**Interfaces:**
- Consumes: `tidyCount` (Task 1).
- Produces: `NavItem.badge?: "tidy"`; `TIDY: NavItem = { to: "/tidy", label: "Tidy up", icon: ListChecks, badge: "tidy" }`; `SIDEBAR_ITEMS = [NOW, TIDY, LIBRARY, SERIES, CREATORS, FOLLOWS]`; `TAB_ITEMS = [NOW, TIDY, LIBRARY, SCAN]`; `AppShell({ tidyCount }: { tidyCount: number })`; `_app` loader returns `{ tidyCount: tidyCount(getDb()) }`.

- [ ] **Step 1: Update the tests first** in `tests/app-shell.test.ts`: render helper passes `tidyCount`; the sidebar test expects hrefs `["/", "/tidy", "/library", "/series", "/creators", "/follows"]` and asserts `href="/releases"` is **absent** from the main nav (the absence check is meaningful because the same test first asserts `/tidy` is present); the badge test becomes "Tidy up badge shows the count only when above zero" (`>55<` present at 55, `>0<` absent at 0, `href="/tidy"` present at 0); the tab test expects `["/", "/tidy", "/library", "/scan"]` with `>3<`.

- [ ] **Step 2: Run** `npx vitest run tests/app-shell.test.ts` — expect FAIL on the href lists.

- [ ] **Step 3: Implement** the nav, shell (rename `ReleasesBadge` → `TidyBadge`, keyed on `badge === "tidy"`), `_app` loader and the notice link.

- [ ] **Step 4: Run** `npx vitest run tests/app-shell.test.ts` and `npm run typecheck` — PASS, clean.

- [ ] **Step 5: Commit**
  ```bash
  git add app/lib/nav.ts app/components/AppShell.tsx app/routes/_app.tsx app/components/ReleaseCheck.tsx tests/app-shell.test.ts
  git commit -m "feat: Tidy up with its open-item count replaces Releases in the nav"
  ```

### Task 5: End-to-end, full suite and the ROADMAP

**Files:**
- Create: `e2e/tidy.spec.ts`
- Modify: `ROADMAP.md`

The controller runs e2e, not a subagent (the suite and the agent watchdog don't mix).

- [ ] **Step 1: Write `e2e/tidy.spec.ts`** (login as in `e2e/app-shell.spec.ts`; seed through `/import` like `e2e/releases.spec.ts`, with a fixture title reserved for this spec, and a series entry with no `bk.` so its link has no position):
  - `"the sidebar count leads to Tidy up and Ignore keeps the list open"` — click "Tidy up" in `nav[aria-label=Main]`; `waitForURL("/tidy")`; read the badge number; open "Series links with no position"; scroll the item into view and record `window.scrollY`; click its Ignore; expect the item gone, the sub-list still open, `scrollY` within 50px of the recorded value, and the badge one lower.
  - `"a phone reaches Tidy up from the tab bar"` — at 412px, tab "Tidy up" → `/tidy`, and the four section headings are visible.

- [ ] **Step 2: Run** the whole suite as `caffeinate -ims npm run e2e > /tmp/slice4-e2e.log 2>&1; echo $?` (whole suite: specs share one DB). Expect exit 0. Then `npm test > /tmp/slice4-unit.log 2>&1; echo $?` and `npm run typecheck`, both exit 0.

- [ ] **Step 3: Update `ROADMAP.md`:** remove slice 4's bullet from the open UI refresh item; add a Done line dated the merge day naming the PR; under Known limits add: "**Ignored gaps follow the work, not the fix.** An ignored gap stays hidden even if it is later fixed and broken again, and merging a work moves its series links to the kept work without carrying their Ignores."

- [ ] **Step 4: Commit**
  ```bash
  git add e2e/tidy.spec.ts ROADMAP.md
  git commit -m "test: Tidy up end to end; roadmap"
  ```
