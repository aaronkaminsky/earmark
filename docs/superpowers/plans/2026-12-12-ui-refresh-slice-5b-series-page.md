# UI Refresh Slice 5b — Series Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The series page loses its "Manage series" panel. Whole-series actions move to a title-row ⋯ menu. The Hardcover and book-list controls move behind a quiet Edit in their own sections, so edit controls stop carrying the same visual weight as the information.

**Architecture:** This is the book page's treatment (slice 2) applied to `app/routes/_app.series_.$id.tsx`, reusing `RowMenu`, `EditSection` and the `?manage=…#…-maintenance` link pattern from `app/routes/_app.works.$id.tsx`. The action and its intents are unchanged. Only the component, one copy string, the unit render tests and the e2e helpers change.

**Tech Stack:** React Router 8 (SSR), Tailwind 4 (Paper palette), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-21-ui-ux-refresh-design.md`. See "Series page", "Book page", "Anti-goals" and "Slices → 5".

## Global Constraints

- Spec, "Series page": "The same treatment, lighter: 'Manage series' becomes the title-row ⋯ menu plus section-level Edit. The grouped list from 2b slice 2 stays as it is, restyled."
- Spec, Anti-goals: "Hiding the heavy forms must not cost more than one click per section. An 'Edit' that reloads the page, or loses the scroll position, fails."
- Spec, Anti-goals: "Facts and gaps stay visible without hover." "Every action stays a real form submit, so it works before hydration."
- Data gaps show as orange hints, as on the book page: a missing position shows `#? set position` in the book page's `GAP` style.
- Classes are `gray-*` and `orange-*` only (plus the existing red alert/danger and green status styles already in use). Accent is only for counts and the single primary action. Menu items use the book page's menu-item classes.
- Every Form that redirects back to this same page gets `preventScrollReset`.
- An absence assertion is always paired with a presence assertion that would fail if the thing rendered nowhere.
- `SeriesComparison` and `ComparisonSummary` are not changed. Restyling them is out of scope.

## Review Focus

1. A series with no Hardcover token (`p.hardcover` null) or a rejected token shows no empty or broken Hardcover section, only the status line and the notice (Task 2 test).
2. Clicking **Filter** on the merge picker with an empty box keeps the merge form open. The GET form carries `manage=merge` (Task 1 test).
3. After **Add selected** with an author search active, the page returns with `addAuthor` set and the Books edit already open (Task 2 test, plus e2e declutter step 8).
4. **Delete series…** in the menu keeps its `confirm()` text (Task 1 test).
5. A pending undo is visible without opening anything (Task 1 test).

---

### Task 1: Title-row ⋯ menu, Follow button, Series maintenance, visible Undo

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` (component only)
- Test: `tests/routes.series-hardcover.test.ts` (its `renderPage`/`seedSeries` helpers; replace the "Manage series panel … Rename and Delete series" test)

**Interfaces:**
- Produces: the title row, `RowMenu label="Series actions"`, `<section id="series-maintenance">`. Task 3's e2e helpers rely on these labels verbatim: "Series actions", "Follow", "Archive", "Resume watching", "Find missing books", "Rename…", "Merge into another series…", "Delete series…", "Undo merge".

Layout decisions:
- `PageHeader action` holds a flex row. When `!p.follow` it shows a primary `Follow` button (Form `intent=follow`, `status=active`, `preventScrollReset`), then the `RowMenu label="Series actions"`.
- Menu items, in order:
  - **Archive** when `p.follow?.status === "active"`, or **Resume watching** when archived. Each is a Form `intent=follow`, `preventScrollReset`. Nothing appears here when unfollowed.
  - **Find missing books**: Form `intent=find_missing`, carrying `addAuthor`/`mergeQ` hidden like today.
  - **Rename…**: Link `?manage=rename#series-maintenance`.
  - **Merge into another series…**: Link `?manage=merge#series-maintenance`.
  - **Delete series…**: Form `intent=delete_series`, with today's exact `confirm()` text.
- `pendingUndo` renders with the notices: `<p role="status">Merged "{pendingUndo}" into this series.</p>` plus an inline Form `intent=undo_merge` with a small secondary button **Undo merge**. It is outside every `<details>`.
- `<section id="series-maintenance" aria-label="Series maintenance">` renders only when `manage` (from `useSearchParams`) is `rename` or `merge`, or `mergeQ !== ""`. It sits at the page bottom in a `Card`, like `LibraryMaintenance`.
  - It has a `<details>` **Rename…**, open when `manage=rename`, holding today's rename Form.
  - It has a `<details>` **Merge into another series…**, open when `manage=merge` or `mergeQ`, holding today's filter GET form plus a hidden `manage=merge`, and the merge Form.
- Remove from the Manage panel: the Follow form, Find missing books, Rename, Undo merge, Delete series, and the "Merge this series into another" section. The Hardcover controls, Track mode, Load comparison and "Add a book" stay in the panel for Task 2.
- Drop `p.pendingUndo` and `p.mergeQ` from `openManage`.

- [ ] **Step 1: Write the failing tests** (replace the old panel test; keep a local `managePanel` only if Task 1's remaining tests still need it)

```ts
function between(html: string, startMarker: string, endMarker: string): string {
  const s = html.indexOf(startMarker);
  return s < 0 ? "" : html.slice(s, html.indexOf(endMarker, s));
}
const menu = (html: string) => between(html, 'aria-label="Series actions"', "</details>");

test("an unfollowed series offers Follow in the title row and whole-series actions in the ⋯ menu", async () => {
  const id = seedSeries("Menu Saga", "9780000000311");
  const html = await renderPage(id);
  const m = menu(html);
  for (const label of [">Find missing books<", ">Rename…<", ">Merge into another series…<", ">Delete series…<"]) expect(m).toContain(label);
  expect(m).not.toContain(">Archive<");
  expect(html).toContain(">Follow<");
  expect(m).not.toContain(">Follow<");
  // the Manage panel (still present until Task 2) no longer holds Rename: the rename input renders only under ?manage=rename
  expect(html).not.toContain('name="name"');
});

test("a followed series offers Archive in the menu, an archived one Resume watching, and neither shows Follow", async () => {
  // set follow via the action (intent=follow, status=active), render: menu has ">Archive<", html has no ">Follow<"
  // then status=archived: menu has ">Resume watching<", no ">Archive<"
});

test("Series maintenance appears only when asked for, with the right form open", async () => {
  // "" -> no 'id="series-maintenance"' (paired: "?manage=rename" -> present, Rename details open, contains name="name")
  // "?manage=merge" -> merge details open, contains 'name="targetId"' or the "No other series" copy, and a hidden manage=merge input
  // "?mergeQ=zed" -> present, merge details open
});

test("Delete series… keeps its confirmation text", async () => {
  // the menu's delete Form renders; the confirm copy lives in an onSubmit handler, so assert via
  // the component source: expect(readFileSync(route)).toContain('Its books will stay in your library, just no longer grouped into this series.')
});

test("a pending undo shows outside every details element", async () => {
  const id = seedSeries("Undo Saga", "9780000000315");
  const html = await renderPage(id, "", { pendingUndo: "Old Saga" });
  expect(html).toContain('Merged "Old Saga" into this series.'); // React may escape quotes: match on the rendered form
  expect(html).toContain(">Undo merge<");
  // not inside any <details>: the text sits before the first "<details" that follows the title, or assert
  // that every <details>…</details> slice excludes "Undo merge"
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run tests/routes.series-hardcover.test.ts`
Expected: the new tests FAIL (no "Series actions" menu, no maintenance section).

- [ ] **Step 3: Implement the layout above in `app/routes/_app.series_.$id.tsx`**

- [ ] **Step 4: Run the file, then the suite and typecheck**

Run: `npx vitest run tests/routes.series-hardcover.test.ts && npm test && npm run typecheck`
Expected: all pass. Some series-route tests may assert old panel contents; update them to the new locations only, and name each one in the report.

- [ ] **Step 5: Commit**

```bash
/usr/bin/git add app/routes/_app.series_.\$id.tsx tests/
/usr/bin/git commit -m "feat: series page actions move to a title-row menu"
```

---

### Task 2: Hardcover and Books sections with Edit; the Manage panel goes

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` (component only)
- Modify: `app/lib/series-compare.server.ts:167` (copy)
- Modify: `app/routes/_app.works.$id.tsx` only to export `GAP` (or move it to `app/lib/ui.ts` if that file exists; grep first, and pick whichever matches existing shared-constant practice)
- Test: `tests/routes.series-hardcover.test.ts` (replace the remaining panel tests: "opens when addAuthor…", "a Hardcover error shows outside…", "auth-rejected notice…")

**Interfaces:**
- Consumes: Task 1's layout.
- Produces: `EditSection id="hardcover" heading="Hardcover"` and `EditSection id="books" heading="Books"` (summaries `aria-label="Edit Hardcover"` / `"Edit Books"`). Task 3 relies on those labels and on the button names "Match now", "Unlink", "Load Hardcover comparison", "Find books", "Add selected".

Layout decisions:
- **Hardcover section**, rendered only when `p.hardcover && !p.hardcoverAuthRejected`, placed after the notices.
  - `defaultOpen={!!p.hardcoverError}`.
  - Summary: the **Load Hardcover comparison** Form when `p.compareLoadable`. Otherwise a muted line: "Comparing against Hardcover's list." when `p.compare`, else "Match this series to compare it with Hardcover's list."
  - Edit body: today's matched/unmatched controls (Unlink, "Use a different series…", Match now, `HardcoverSetForm`), then the Track mode form when `trackMode`.
- **Books section**, always rendered, replacing the bare `<ol>`/comparison block.
  - `defaultOpen={p.addAuthor !== ""}`.
  - Summary: when `p.compare`, `ComparisonSummary` + `SeriesComparison` exactly as today. Otherwise a read-only `<ol>`: cover, title link, status badge or "not in library", and the orange `#? set position` hint when `position === null`. It has no inputs.
  - Edit body:
    - Plain mode only: one row per work with today's position Form (input labelled `Position of <title>`, Set) and Remove Form, followed by the position help text.
    - Both modes: today's "Add a book to this series" search and checklist.
- Delete the `<details id="manage-series">` and `openManage`.
- Every Form in both sections and in Task 1's menu that redirects back here has `preventScrollReset`.
- Copy at `series-compare.server.ts:167`: "Hardcover's list for this series isn't loaded, so nothing was changed. Choose Load Hardcover comparison in the Hardcover section, then try again."

- [ ] **Step 1: Write the failing tests**

```ts
const section = (html: string, id: string) => between(html, `id="${id}-heading"`, "</section>");
const isOpen = (html: string, id: string) => /<details open=""/.test(section(html, id));

test("there is no Manage series panel; Books and Hardcover are sections with Edit", async () => {
  const id = seedSeries("Sections Saga", "9780000000321");
  const html = await renderPage(id, "", { hardcover: { status: "matched", name: "Sections", slug: "sections" }, compareLoadable: true });
  expect(html).not.toContain('id="manage-series"');
  expect(html).toContain('aria-label="Edit Books"');
  expect(html).toContain('aria-label="Edit Hardcover"');
  expect(section(html, "hardcover")).toContain(">Load Hardcover comparison<");
  expect(isOpen(html, "books")).toBe(false);
  expect(isOpen(html, "hardcover")).toBe(false);
});

test("the Books read view has no inputs; positions and Remove sit in its edit body", async () => {
  // seed a work with a null position in the series; render:
  // the summary <ol> part (after the edit </details>) contains the title and "#? set position" and no 'name="position"'
  // the edit body (between <details and </details> in section "books") contains 'aria-label="Position of <title>"' and ">Remove<"
});

test("the Books edit opens when addAuthor is set, and not otherwise", async () => {
  // isOpen(books) false for "", true for "?addAuthor=zed"
});

test("a Hardcover error opens the Hardcover edit and shows above the section", async () => {
  // "?hardcoverError=Boom%20failed": isOpen(hardcover) true; html.indexOf("Boom failed") < html.indexOf('id="hardcover-heading"')
});

test("no Hardcover section without a token or with a rejected token, but the notice and status still show", async () => {
  // override { hardcover: null } -> no 'id="hardcover-heading"' (paired: the matched render above has it)
  // override { hardcoverAuthRejected: true, hardcover: {status:"unmatched",...} } -> NOTICE present, no hardcover section
  // override { hardcoverAuthRejected: false, hardcover: unmatched } -> "Not matched on Hardcover" present, section present
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run tests/routes.series-hardcover.test.ts`
Expected: the new tests FAIL (the Manage panel still exists, and there are no sections).

- [ ] **Step 3: Implement the layout above, export `GAP`, and update the copy**

- [ ] **Step 4: Run the file, then the suite and typecheck**

Run: `npx vitest run tests/routes.series-hardcover.test.ts && npm test && npm run typecheck`
Expected: all pass. `rtk proxy rg -n "manage-series|Manage series" app tests` prints nothing.

- [ ] **Step 5: Commit**

```bash
/usr/bin/git add app tests
/usr/bin/git commit -m "feat: series page Hardcover and Books sections edit in place"
```

---

### Task 3: e2e helpers, specs, ROADMAP

**Files:**
- Modify: `e2e/manage.ts`. Replace `openManage` with the helpers below.
- Modify: every spec that imports `openManage`: `series-management`, `series-collection-flag`, `series-groups`, `series-contents`, `releases`, `release-check-progress`, `releases-groups`, `hardcover`, `series-declutter`, `series-pickers`, `series-compare`, `series-bulk` (confirm the list with `rtk proxy rg -l openManage e2e`).
- Modify: `ROADMAP.md`

**Interfaces:**
- Consumes: Task 1's and Task 2's labels (listed in their Interfaces blocks).
- Produces, in `e2e/manage.ts`:
  - `followSeries(page: Page): Promise<void>`: clicks the title-row `Follow` (role button, exact), then expects the text `Following` to be visible.
  - `seriesAction(page: Page, name: string): Promise<void>`: opens `summary[aria-label="Series actions"]` if its details isn't open, then clicks the item whose role is button or link with that exact name.
  - `openSection(page: Page, heading: "Hardcover" | "Books"): Promise<void>`: clicks `summary[aria-label="Edit <heading>"]` if its `<details>` isn't open.

Mapping (old → new):
- `openManage` + Follow + `expect(Archive visible)` → `followSeries(page)`.
- Archive → `seriesAction(page, "Archive")`, then expect `Archived`. Resume → `seriesAction(page, "Resume watching")`.
- Match now / Unlink / Use a different series → `openSection(page, "Hardcover")` first. **Load Hardcover comparison** is in the section summary and needs no Edit.
- Rename → `seriesAction(page, "Rename…")`, then fill `input[name="name"]` and click **Rename**.
- Merge filter → `seriesAction(page, "Merge into another series…")`, then fill `mergeQ`.
- Find missing books → `seriesAction(page, "Find missing books")`.
- Add-a-book search → `openSection(page, "Books")`.
- Delete series (if any spec deletes) → `page.once("dialog", (d) => d.accept())`, then `seriesAction(page, "Delete series…")`.
- `series-declutter.spec.ts`:
  - Step 1's panel/Rename assertions become: `Rename…` is visible after opening the menu, and the page has no `details#manage-series` (paired with the menu being visible).
  - Step 8 becomes: "Searching to add a book reopens the Books edit". Assert `section[aria-labelledby="books-heading"] > details` has `open`.

ROADMAP:
- The open UI refresh item: slice 5 is done, so it reads "slice 6" (⌘K) only, and the 5b bullet goes.
- Remove or close the "edit controls have the same visual weight as the information" item if it is listed separately (grep it).
- Add a Done line: `- 2026-12-12 — **UI refresh slice 5b, Series page:** "Manage series" becomes a title-row ⋯ menu (Archive/Resume, Find missing books, Rename…, Merge…, Delete…), with Follow as the one visible action; Hardcover and Books edit in place behind a quiet Edit; a pending undo shows without opening anything.` No PR number yet.

- [ ] **Step 1: Rewrite `e2e/manage.ts` and every call site per the mapping**

- [ ] **Step 2: Check compile and listing (do NOT run Playwright; the controller runs the full suite)**

Run: `npx tsc --noEmit && npx playwright test --list | tail -1 && rtk proxy rg -n "openManage|manage-series|Manage series" e2e`
Expected: tsc clean; the test count is unchanged from `main` (43); rg prints nothing.

- [ ] **Step 3: Edit ROADMAP.md as above**

- [ ] **Step 4: Commit**

```bash
/usr/bin/git add e2e ROADMAP.md
/usr/bin/git commit -m "test: e2e drives the series page menu and sections; roadmap"
```
