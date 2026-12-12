# UI refresh slice 5a: Library without widgets, Follows folded into Series — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/library` is the filter row and the table with nothing in between. `/follows` disappears into a "Followed" filter on `/series` (and on `/creators` for author follows). Series rows get a "N new" badge and a ⋯ menu to Follow, Archive or Resume watching.

**Architecture:**
- Slice 5 is split. **5a** (this plan) covers Library, folding Follows away, and the Series *list*. **5b** (a later plan) restyles the series *page*: the "Manage series" panel becomes a title-row ⋯ menu with section-level Edit. The split is because the series page is a 36 KB route whose Manage panel holds about a dozen controls that several e2e specs open through `e2e/manage.ts`. Keeping it apart keeps each PR reviewable.
- The Library widgets' actions already live in `handleCleanupAction` (`app/lib/cleanup-actions.server.ts`), which `/tidy` uses. Removing them from `/library` deletes its action outright.
- `/follows` becomes a loader-only redirect. The series row menu posts a new `set_follow` intent to `/series`'s own action, which calls the existing `setSeriesFollowStatus`.
- Author follows get `?follow=active` on `/creators`. The spec only names series, but without this the only list of author follows would vanish with `/follows`.

**Tech Stack:** React Router 8 (file routes, SSR), Tailwind 4 Paper tokens, Drizzle/better-sqlite3, Vitest (route modules called directly; `renderToStaticMarkup` + `createRoutesStub`), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-21-ui-ux-refresh-design.md` (Decisions → Navigation "Pages folded away", Library page; Slices → 5)

## Global Constraints

- **Library:** "Search, status and type filters on one row at the top, then the table straight away." "No widgets above it; they moved to Now and Tidy up." "Results update on submit, as today."
- **Follows:** "**Follows** becomes a 'Followed' filter on `/series`. Archive and un-archive move into the series row's ⋯ menu and the series page. `/follows` redirects to `/series?follow=active`."
- **Badge:** "Series rows show a 'N new' badge when they have new releases." It counts what `newReleasesBySeries(db)` counts (`state = 'new'`, English or unknown), the same rule as the Tidy up count's releases term.
- **Nav after this slice:** sidebar is Now, Tidy up, Library, Series, Creators. Phone menu loses Follows.
- **Classes:** `gray-*`/`orange-*` only. Accent only for counts and the single primary action. Menu buttons are quiet.
- **No JS:** every action is a real form submit. Row-menu submits keep the scroll position (`preventScrollReset`) and the current list query.
- **Attribution:** no Claude attribution in commits or PR text.

Measured 2026-12-12 on the real library: 99 series, 43 active series follows, 1 archived, 0 author follows.

## Review Focus

1. **Following from the row menu drops the user's filter.** A `set_follow` from `/series?follow=none&q=dune` must land back on that same URL, not on bare `/series`. Pinned in Task 3.
2. **The badge counts the wrong rows.** A `seen`, `dismissed` or non-English release must not count, and an archived follow's new releases must not show (the badge answers "what's new in series I'm keeping up with"). Pinned in Task 3.
3. **A forged `set_follow`:** an unknown status, a non-integer `seriesId`, or a series that doesn't exist must answer 400/404 and write nothing. Pinned in Task 3.
4. **Old links to `/follows` 404 or lose context.** `/follows` must redirect for any query string, and nothing in the app may still link to it. Pinned in Task 2 (a test plus a grep step).
5. **Duplicate merges lose their coverage.** The five `merge_duplicate_work` tests in `tests/routes.library.test.ts` are the only ones posting that intent through a route. They must keep running, retargeted at `/tidy`, rather than be deleted with Library's action. Pinned in Task 1.

---

### Task 1: Library loses its widgets

**Files:**
- Modify: `app/routes/_app.library.tsx`, `tests/routes.library.test.ts` → rename with `git mv` to `tests/routes.tidy-merge.test.ts`

**Interfaces:**
- Produces: `_app.library.tsx` exports only `loader` and the default component. The loader returns `{ rows }`, with no `widgets` key and no `action`.

- [ ] **Step 1: Retarget the merge tests first.** Run `git mv tests/routes.library.test.ts tests/routes.tidy-merge.test.ts`. In it, change every posted URL from `/library` to `/tidy` and import `action` from `../app/routes/_app.tidy`. Each test that asserts a redirect location now expects `/tidy`. Add one test, `"the library loader returns only rows"`: call the library loader on an authed request and assert `Object.keys(data)` equals `["rows"]`.
- [ ] **Step 2: Run** `npx vitest run tests/routes.tidy-merge.test.ts`. Expect the five merge tests to PASS already (`/tidy` handles `merge_duplicate_work` through `handleCleanupAction`) and the new loader test to FAIL on the extra `widgets` key.
- [ ] **Step 3: Implement.** In `_app.library.tsx`, delete the `widgets` loader data, the whole `action`, the widget grid JSX, and the imports only they used. The filter `Form` and the "Removed" status line stay where they are, so the table follows the filter row directly.
- [ ] **Step 4: Run** `npx vitest run tests/routes.tidy-merge.test.ts` and `npm run typecheck`: PASS, clean.
- [ ] **Step 5: Commit**
  ```bash
  git add app/routes/_app.library.tsx tests/routes.tidy-merge.test.ts tests/routes.library.test.ts
  git commit -m "feat: Library is the filters and the table, nothing in between"
  ```

### Task 2: Fold Follows away

**Files:**
- Modify: `app/routes/_app.follows.tsx`, `app/lib/nav.ts`, `app/routes/_app.creators.tsx`, `app/lib/creators.server.ts`, `tests/routes.follows.test.ts`, `tests/app-shell.test.ts`, `e2e/creators.spec.ts:169-170`, `e2e/releases.spec.ts:48-49`
- Test: `tests/routes.follows.test.ts`, `tests/routes.creators.test.ts` (exists; add to it)

**Interfaces:**
- Produces:
  - `_app.follows.tsx` exports only `loader`, which `throw redirect("/series?follow=active")` after `requireAuth`. It has no action and no component.
  - `listAllCreators(db, opts)` gains `follow?: "active"`. With it set, only creators with an `active` follow row (`target_type = 'creator'`) are returned.
  - `/creators` reads `?follow=active`. Its filter row gets a second `Select name="follow"` with options `""` → "any follow status" and `"active"` → "followed".
  - `nav.ts`: `FOLLOWS` is removed. `SIDEBAR_ITEMS = [NOW, TIDY, LIBRARY, SERIES, CREATORS]`; `PHONE_MENU_ITEMS = [SERIES, CREATORS, IMPORT]`. Delete `Star` from the lucide import if nothing else uses it.

- [ ] **Step 1: Write the failing tests.**
  - `tests/routes.follows.test.ts`: replace the "follows loader lists follows; status action updates them", "lists creator follows alongside series follows" and "check from /follows …" tests with `test.each(["http://x/follows", "http://x/follows?x=1"])("%s redirects to the Followed series filter", …)`. Each asserts the thrown `Response` has status 302 and `Location` `/series?follow=active`. Keep "app layout loader exposes the Tidy up count" unchanged.
  - `tests/routes.creators.test.ts`: `"?follow=active lists only actively followed creators"`. Seed creators A (active follow), B (archived follow) and C (no follow). Assert the loader rows are exactly `[A]` with `follow=active`, and that all three appear without it. The second assertion is what makes the first non-vacuous.
  - `tests/app-shell.test.ts`: the sidebar test expects hrefs `["/", "/tidy", "/library", "/series", "/creators"]` and asserts `href="/follows"` is absent from the main nav. The phone-menu test drops `'href="/follows"'` from its required list and asserts it is absent from the menu, alongside the existing presence of `/series` and `/creators`.
- [ ] **Step 2: Run** `npx vitest run tests/routes.follows.test.ts tests/routes.creators.test.ts tests/app-shell.test.ts`: expect FAIL on the new assertions.
- [ ] **Step 3: Implement** the redirect, the creators filter, and the nav change.
- [ ] **Step 4: Update the two e2e specs** that visit `/follows`.
  - `e2e/creators.spec.ts:169-170` becomes `page.goto("/creators?follow=active")`, then expect a table row containing "Frank Herbert".
  - `e2e/releases.spec.ts:48-49` becomes `page.goto("/series?follow=active")`, then expect a table row containing "Dune Chronicles".
- [ ] **Step 5: Grep:** `rg -n '"/follows' app` must print nothing.
- [ ] **Step 6: Run** the three unit files plus `npm run typecheck`: PASS, clean. (The controller runs e2e.)
- [ ] **Step 7: Commit**
  ```bash
  git add app/routes/_app.follows.tsx app/lib/nav.ts app/routes/_app.creators.tsx app/lib/creators.server.ts tests/routes.follows.test.ts tests/routes.creators.test.ts tests/app-shell.test.ts e2e/creators.spec.ts e2e/releases.spec.ts
  git commit -m "feat: Follows folds into the Followed filters on Series and Creators"
  ```

### Task 3: Series rows show "N new" and a ⋯ follow menu

**Files:**
- Modify: `app/routes/_app.series.tsx`
- Test: `tests/routes.series-list.test.ts`

**Interfaces:**
- Consumes: `newReleasesBySeries(db): Map<number, number>` (`app/lib/releases.server.ts:597`), `setSeriesFollowStatus(db, seriesId, status)`, `FOLLOW_STATUSES` (`app/lib/follows.server.ts`), `RowMenu` (`app/components/RowMenu.tsx`).
- Produces:
  - Each loader row gains `newCount: number`. It comes from `newReleasesBySeries` for rows whose `followStatus === "active"` and is `0` otherwise.
  - The `/series` action handles `intent = "set_follow"` with `seriesId` and `status ∈ FOLLOW_STATUSES`. It validates (400 for a bad status or a non-positive-integer id, 404 for an unknown series), calls `setSeriesFollowStatus`, and redirects to `"/series" + (the form's hidden "returnTo" search string if it starts with "?", else "")`. Any other intent → 400.

- [ ] **Step 1: Write the failing tests** in `tests/routes.series-list.test.ts`:
  - `"newCount counts only new English-or-unknown releases on active follows"`. Seed series S1 (active follow) with releases `new`/`en`, `new`/null language, `new`/`fr`, `seen`/`en` and `dismissed`/`en`, and series S2 (archived follow) with one `new`/`en` release. Assert S1 `newCount === 2` and S2 `newCount === 0`.
  - `"set_follow follows, archives and resumes, and returns to the list with its query"`. Post `{intent: "set_follow", seriesId, status: "active", returnTo: "?follow=none&q=dune"}`. Expect 302 to `/series?follow=none&q=dune` and the follow now `active`. Then post `archived`, then `active` again, checking the stored status each time.
  - `test.each` `"set_follow rejects %o"` over `{status: "paused"}` (400), `{seriesId: "x"}` (400) and `{seriesId: "99999"}` (404). Assert no follow row was created.
  - `"returnTo that is not a query string is ignored"`. With `returnTo: "https://evil.example/"`, expect `Location` `/series`.
  - `"each row's menu offers the action for its state"`. Render with three rows (unfollowed, active, archived). Each row's menu holds exactly one submit button: `Follow`, `Archive` and `Resume watching` respectively. A row with `newCount: 3` shows `3 new`, and a row with `newCount: 0` shows no "new" badge. Render the 3-new row first, so the absence check runs on a page known to render badges.
- [ ] **Step 2: Run** `npx vitest run tests/routes.series-list.test.ts`: expect FAIL.
- [ ] **Step 3: Implement.**
  - **Name cell:** an accent `Badge` reading `{newCount} new` after the name when `newCount > 0`.
  - **Row menu:** a new last column, with an empty `<th>` (`aria-label="Actions"`), holding `RowMenu label={`Actions for ${name}`}`. Inside is one `<Form method="post" preventScrollReset>` with hidden `intent`, `seriesId`, `status` and `returnTo` (the current `location.search`). The single button is Follow (unfollowed → active), Archive (active → archived) or Resume watching (archived → active).
  - The existing "Follow status" column and "N unread" badge stay.
- [ ] **Step 4: Run** `npx vitest run tests/routes.series-list.test.ts` and `npm run typecheck`: PASS, clean.
- [ ] **Step 5: Commit**
  ```bash
  git add app/routes/_app.series.tsx tests/routes.series-list.test.ts
  git commit -m "feat: series rows show new releases and a follow menu"
  ```

### Task 4: End to end, full suite, ROADMAP

**Files:**
- Create: `e2e/series-list.spec.ts`
- Modify: `ROADMAP.md`

The controller runs e2e; the implementer does not.

- [ ] **Step 1: Write `e2e/series-list.spec.ts`** (login as in `e2e/app-shell.spec.ts`):
  - `"the row menu archives and resumes a followed series"`. Seed with a reserved fixture title, as `e2e/tidy.spec.ts` does with F-TG1. Add a new reserved fixture book `F-RM1` "Rowmenu One" by "Rowmenu Testauthor" with `seriesName: "Rowmenu Saga"`, `seriesPosition: 1`, and process only your own batch (scope the Process click to your batch row). Then:
    1. Go to `/series?q=Rowmenu`, open the row's ⋯ menu and click Follow. Expect the URL to still be `/series?q=Rowmenu` and the row's follow status to read `active`.
    2. Click Archive. Expect `archived`.
    3. Click Resume watching. Expect `active`.
  - `"/follows lands on the Followed series filter"`. Go to `/follows` and expect the URL `/series?follow=active`.
- [ ] **Step 2 (controller):** `caffeinate -ims npm run e2e > /tmp/slice5a-e2e.log 2>&1; echo $?` should exit 0. Also `npm test` and `npm run typecheck` should both exit 0.
- [ ] **Step 3: Update `ROADMAP.md`.**
  - In the open UI refresh item, change slice 5's bullet to describe only 5b. The series page "Manage series" becomes a title-row ⋯ menu with section-level Edit, and it settles "edit controls have the same visual weight as the information". Remove the library-search sub-bullet; removing the widgets settles it.
  - Rewrite the "Suggested follows, temporary hide" bullet. Suggestions now live only in Tidy up's collapsible section, so only the timed hide remains.
  - Add a Done line (date and PR number added by the controller).
- [ ] **Step 4: Commit**
  ```bash
  git add e2e/series-list.spec.ts app/providers/fixture.server.ts ROADMAP.md
  git commit -m "test: series row menu end to end; roadmap"
  ```
