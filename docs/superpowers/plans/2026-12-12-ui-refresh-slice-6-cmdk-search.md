# UI Refresh Slice 6 — ⌘K Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A ⌘K (Ctrl+K) palette that jumps to any book, series or creator by name and runs a few common actions. It opens from the keyboard, from the sidebar search box, and from a new phone Search tab.

**Architecture:**
- A server helper `quickSearch` runs FTS5 prefix queries on the existing `search_index`. A loader-only resource route `/search` exposes it.
- A `CommandPalette` component built on `cmdk`'s `Command.Dialog` fetches results with `useFetcher` as you type, with its own filtering off.
- `AppShell` owns the open state and the shortcut. The sidebar box and the phone Search tab are plain links to `/library`, so they still work without JavaScript. Once hydrated, they open the palette instead.

**Tech Stack:** React Router 8 (SSR), `cmdk` 1.1.1, Tailwind 4 (Paper palette), better-sqlite3 FTS5, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-21-ui-ux-refresh-design.md`. See "⌘K search (last slice)", "Navigation", "Anti-goals" and "Implementation calls".

## Global Constraints

- Spec: "Opens with ⌘K (Ctrl+K on Android or Linux) and from the sidebar search box or the phone Search tab."
- Spec: "It searches books, series and creators by name, and lists a few actions: Add book, Scan, Import, Export, go to Tidy up." "It uses the `cmdk` library." "Searching uses the existing search code where it fits."
- Spec, Navigation: the phone tab bar is **Now**, **Tidy up** (with count), **Search** and **Scan**. Library moves into the phone menu.
- Spec, Anti-goals: "Breaking the app without JavaScript. Every action stays a real form submit, so it works before hydration."
- Spec, Non-goals: "Keyboard shortcuts beyond ⌘K and 'A' for Add."
- **Dependency rule (project):** a package version must have been published at least two weeks ago. `cmdk@1.1.1` (2025-03-14) passes. Its Radix dependencies' latest versions are from 2026-12-07, so install with `npm install cmdk@1.1.1 --before=2026-11-28`. Afterwards, every newly added lockfile package must resolve to a version published on or before 2026-11-28.
- Classes are `gray-*` and `orange-*` only. Accent is only for counts and the single primary action. Text meets WCAG AA, and dark mode is styled.
- Every SQL value is a bound parameter. The FTS match string is built from the user's text with quotes stripped, and passed as a parameter.
- An absence assertion is always paired with a presence assertion.

## Review Focus

1. Typing `a` in the palette input types the letter. It does not trigger the Add shortcut (Task 2 test on `isAddShortcut` with a combobox target, plus e2e).
2. A query with FTS syntax characters (`"`, `*`, `-`, `:`, `(`) neither throws nor returns a 500 (Task 1 test).
3. A one-character query returns empty lists without hitting the database. The palette still shows the actions (Task 1 test).
4. ⌘K while focus is in a page input (for example the library filter) still opens the palette. ⌘K again closes it (Task 2 test on `isPaletteShortcut`, plus e2e).
5. Without JavaScript, the sidebar box and the Search tab land on `/library` (Task 3 render test: they are `<a href="/library">`).

---

### Task 1: `quickSearch` and the `/search` resource route

**Files:**
- Modify: `app/lib/search.server.ts`
- Create: `app/routes/search.tsx` (loader only, outside `_app`, like `covers.$workId.tsx`)
- Test: `tests/quick-search.test.ts` (copy the in-memory DB and seeding setup from an existing search or library test; grep `searchLibrary` in tests)

**Interfaces:**
- Produces:
  - `export type QuickResults = { works: { id: number; title: string; authors: string }[]; series: { id: number; name: string }[]; creators: { id: number; name: string }[] }`
  - `export function quickSearch(db: Db, q: string, limit = 6): QuickResults`
  - `GET /search?q=…` returns `QuickResults` as loader data, after `requireAuth`. Task 2 calls `fetcher.load(`/search?q=${encodeURIComponent(q)}`)`.

Rules:
- Tokens: split on whitespace, strip every character that isn't a letter, number or apostrophe (Unicode-aware: `/[^\p{L}\p{N}']/gu`), and drop empty tokens. Each token becomes `"tok"*` and they are joined by spaces, so all tokens must match as prefixes.
- If the trimmed query is under 2 characters, or no tokens remain, return empty lists without a query.
- One query per entity type, `search_index MATCH ? AND entity_type = '<type>'`, joined to `work`, `series` or `creator`, ordered by `bm25(search_index)`, then name or title, `LIMIT ?`.
- `authors` for a work is its creators' names joined with ", " (the same source as `searchLibrary`'s authors), or `""`.

- [ ] **Step 1: Write the failing tests**

```ts
test("prefix matches books, series and creators by name", () => {
  // seed: work "Dune Messiah" by "Frank Herbert", series "Dune Chronicles", creator "Dunham, Example"
  const r = quickSearch(db, "dun");
  expect(r.works.map((w) => w.title)).toContain("Dune Messiah");
  expect(r.works.find((w) => w.title === "Dune Messiah")!.authors).toBe("Frank Herbert");
  expect(r.series.map((s) => s.name)).toContain("Dune Chronicles");
  expect(r.creators.map((c) => c.name)).toContain("Dunham, Example");
});

test("every token must match", () => {
  expect(quickSearch(db, "dune mess").works.map((w) => w.title)).toEqual(["Dune Messiah"]);
});

test("results are limited per type", () => {
  // seed 8 works "Limit 1".."Limit 8"
  expect(quickSearch(db, "limit", 6).works).toHaveLength(6);
});

test("a one-character query returns empty lists", () => {
  expect(quickSearch(db, "d")).toEqual({ works: [], series: [], creators: [] });
  expect(quickSearch(db, "du").works.length).toBeGreaterThan(0); // paired presence
});

test.each(['"', 'du"ne', "du*", "-dune", "dune:", "(dune", "AND", "NEAR("])("FTS syntax in %s neither throws nor 500s", (q) => {
  expect(() => quickSearch(db, q)).not.toThrow();
});

test("the /search route requires a session and returns results", async () => {
  // call the route loader with an authed request (follow the auth helper other route tests use)
  // for ?q=dun: data.series contains "Dune Chronicles"; unauthenticated: rejects/redirects like other loaders
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run tests/quick-search.test.ts`
Expected: FAIL (`quickSearch` is not exported).

- [ ] **Step 3: Implement `quickSearch` and `app/routes/search.tsx`**

- [ ] **Step 4: Run the file, the suite and typecheck**

Run: `npx vitest run tests/quick-search.test.ts && npm test && npm run typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
/usr/bin/git add app/lib/search.server.ts app/routes/search.tsx tests/quick-search.test.ts
/usr/bin/git commit -m "feat: quick search across books, series and creators"
```

---

### Task 2: `cmdk`, the palette, and ⌘K

**Files:**
- Modify: `package.json`, `package-lock.json` (only via the install command below)
- Modify: `app/lib/nav.ts`. Add `isPaletteShortcut`.
- Create: `app/components/CommandPalette.tsx`
- Modify: `app/components/AppShell.tsx`. Add the open state and the shortcut, and mount the palette.
- Test: `tests/nav.test.ts` (or wherever `isAddShortcut` is tested; grep it)

**Interfaces:**
- Consumes: Task 1's `QuickResults` (import the type only) and `GET /search`.
- Produces:
  - `export function isPaletteShortcut(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean; isComposing?: boolean }): boolean`
  - `export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void })`
  - In `AppShell`, a `const [paletteOpen, setPaletteOpen] = useState(false)` that Task 3 uses.

Decisions:
- `isPaletteShortcut` is true when the key is `k` or `K`, exactly one of `metaKey` and `ctrlKey` is set, there's no alt or shift, and it isn't a repeat or composing. It fires even with focus in an input. AppShell calls `preventDefault()` and toggles the palette.
- `CommandPalette` uses `Command.Dialog` with `label="Search"`, `shouldFilter={false}` and `loop`. The input placeholder is "Search books, series, creators…".
- On each input change, `fetcher.load` runs for `/search?q=…` when the trimmed query is 2+ characters; otherwise the shown results clear.
- Groups, in order:
  - **Books**: the title plus muted authors, linking to `/works/:id`.
  - **Series**: `/series/:id`.
  - **Creators**: `/creators/:id`.
  - **Actions**: always shown, filtered client-side by a case-insensitive `includes` on the label.
- The first item, when the query is 2+ characters, is **Search library for "…"**, which goes to `/library?q=…`.
- Actions, in order:
  - Add book → `/add`
  - Scan → `/scan`
  - Import → `/import`
  - Export → `window.location.assign("/export?format=json")`
  - Tidy up → `/tidy`
- Choosing an item navigates with `useNavigate` (Export excepted), then closes the palette and clears the query.
- `Command.Empty`: "No matches." Show it only when the query is 2+ characters, the fetcher is idle, and nothing matched (actions included).
- Styling: an overlay `bg-gray-950/40`. The panel is a centered `max-w-lg` card, `bg-white dark:bg-gray-900`, with a border. Selected items (`data-[selected=true]`) get `bg-gray-100 dark:bg-gray-800`. Group headings are small uppercase `text-gray-500`.
- Install: run `npm install cmdk@1.1.1 --before=2026-11-28`. Then list every package the install added to `package-lock.json`, check each one's publish date for its resolved version (`npm view <pkg>@<ver> time --json | jq -r '.["<ver>"]'`), and confirm all are on or before 2026-11-28. Put the table in the report.

- [ ] **Step 1: Write the failing tests**

```ts
test("isPaletteShortcut: Cmd+K and Ctrl+K, not with Shift or Alt, not plain k", () => {
  const k = { key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  expect(isPaletteShortcut({ ...k, metaKey: true })).toBe(true);
  expect(isPaletteShortcut({ ...k, ctrlKey: true })).toBe(true);
  expect(isPaletteShortcut({ ...k, key: "K", metaKey: true })).toBe(true);
  expect(isPaletteShortcut(k)).toBe(false);
  expect(isPaletteShortcut({ ...k, metaKey: true, shiftKey: true })).toBe(false);
  expect(isPaletteShortcut({ ...k, ctrlKey: true, altKey: true })).toBe(false);
  expect(isPaletteShortcut({ ...k, metaKey: true, ctrlKey: true })).toBe(false);
  expect(isPaletteShortcut({ ...k, metaKey: true, repeat: true })).toBe(false);
});

test("typing a in the palette input is not the Add shortcut", () => {
  // the cmdk input has role="combobox"; a target whose closest("[role=combobox]") matches
  expect(isAddShortcut({ key: "a", metaKey: false, ctrlKey: false, altKey: false, target: fakeTarget({ tagName: "INPUT" }) })).toBe(false);
});
```

- [ ] **Step 2: Run them and watch the new one fail**

Run: `npx vitest run tests/nav.test.ts`
Expected: FAIL (`isPaletteShortcut` is not exported).

- [ ] **Step 3: Install cmdk as above, then implement `isPaletteShortcut`, `CommandPalette` and the AppShell wiring**

- [ ] **Step 4: Run the suite, typecheck and build**

Run: `npm test && npm run typecheck && npm run build`
Expected: all pass. The build proves `cmdk` and Radix bundle for both SSR and the client.

- [ ] **Step 5: Commit**

```bash
/usr/bin/git add package.json package-lock.json app/lib/nav.ts app/components/CommandPalette.tsx app/components/AppShell.tsx tests/
/usr/bin/git commit -m "feat: Cmd-K palette jumps to books, series, creators and actions"
```

---

### Task 3: Sidebar search box and the phone Search tab open the palette

**Files:**
- Modify: `app/lib/nav.ts`: `TAB_ITEMS`, `PHONE_MENU_ITEMS`, and a `SEARCH` item
- Modify: `app/components/AppShell.tsx`
- Test: `tests/app-shell.test.ts` (update "the tab bar links exactly Now, Tidy up, Library and Scan" and any test asserting the `Search library` searchbox)

**Interfaces:**
- Consumes: Task 2's `paletteOpen` / `setPaletteOpen`.
- Produces, for Task 4's e2e: the sidebar control is a link named "Search" (`aria-label="Search (⌘K)"` is fine if the accessible name starts with "Search"), with a visible `⌘K` kbd. The phone tab is a link named "Search" in `nav[aria-label=Tabs]`.

Decisions:
- `NavItem` gains `palette?: true`. `SEARCH = { to: "/library", label: "Search", icon: Search, palette: true }`.
- `TAB_ITEMS = [NOW, TIDY, SEARCH, SCAN]` and `PHONE_MENU_ITEMS = [LIBRARY, SERIES, CREATORS, IMPORT]`.
- The sidebar's `<Form method="get" action="/library" role="search">` input is replaced by a `<Link to="/library">`, styled like today's box. It shows the Search icon, a muted "Search…", and a right-aligned `<kbd>⌘K</kbd>` styled like the `A` kbd. `onClick` calls `preventDefault()` and opens the palette.
- The phone tab: for an item with `palette`, AppShell renders a `Link` with the same tab classes. Its `onClick` calls `preventDefault()` and opens the palette. It is never shown as active (no NavLink active state).
- Without JavaScript, both are plain links to `/library`. Library has its own search.

- [ ] **Step 1: Write the failing tests** (in `tests/app-shell.test.ts`, using its `render`/`mainNav` helpers)

```ts
test("the tab bar links exactly Now, Tidy up, Search and Scan", () => {
  // labels in nav[aria-label=Tabs] equal ["Now", "Tidy up", "Search", "Scan"]; the Search tab's href is "/library"
});

test("Library moves into the phone menu", () => {
  // the phone ☰ menu contains href="/library" with label Library, alongside Series, Creators and Import
});

test("the sidebar search box is a link to /library showing ⌘K, and the old searchbox is gone", () => {
  // aside contains <a href="/library" ...>Search…<kbd>⌘K</kbd>; no 'name="q"' input in the aside (paired: the link is present)
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run tests/app-shell.test.ts`
Expected: the new tests FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
/usr/bin/git add app/lib/nav.ts app/components/AppShell.tsx tests/app-shell.test.ts
/usr/bin/git commit -m "feat: sidebar search box and phone Search tab open the palette"
```

---

### Task 4: e2e and ROADMAP

**Files:**
- Create: `e2e/command-palette.spec.ts`
- Modify: `e2e/app-shell.spec.ts`. Its desktop test types into the `Search library` searchbox, and its phone test clicks the Library tab. Update both.
- Modify: `ROADMAP.md`

Tests (the controller runs Playwright; the implementer checks only compile and listing):
- **Desktop:**
  - After login, press `Meta+K`. The `dialog` named "Search" is visible.
  - Type `Dune`. A Books option `Dune` appears. Use a title the shared e2e DB always has; grep the fixtures and other specs for a title seeded by `e2e/global-setup` or a seed helper. If none is guaranteed, seed with the import flow and a reserved fixture book, as `e2e/series-list.spec.ts` does.
  - Press Enter. The URL matches `/works/\d+`.
- **Actions:** press `Control+K`, type `tidy`, and choose **Tidy up**. The URL is `/tidy`.
- **No Add shortcut leak:** open the palette, type `a`. The input value is `a`, and the URL hasn't changed.
- **Toggle:** with focus in the `/library` filter input, press `Meta+K`. The dialog opens. Press `Meta+K` again and it closes. Press `Escape` after reopening, and it closes.
- **Sidebar box:** clicking the sidebar Search link opens the dialog, and the URL stays the same.
- **Phone (412×900):** tapping the Search tab opens the dialog. The ☰ menu has Library, which navigates to `/library`.

ROADMAP:
- The open "UX/UI refresh, slice 6" item is removed, since the arc is done.
- Add to Bugs and tech debt: `- **Bump cmdk's Radix dependencies after 2026-12-21.** Slice 6 installed them with \`--before=2026-11-28\` (dialog 1.3.1) under the two-week rule. 1.3.2 fixes overlay taps not closing a dialog on iOS Safari and a first-frame unclickable dialog. Once the 1.3.4 line is two weeks old, update and rerun the e2e suite. Decided with the user 2026-12-12.`
- Add a Done line: `- 2026-12-12 — **UI refresh slice 6, ⌘K search:** ⌘K / Ctrl+K (and the sidebar box or phone Search tab) opens a palette that jumps to books, series and creators by name and runs Add book, Scan, Import, Export and Tidy up; built on cmdk.` No PR number yet.

- [ ] **Step 1: Write the spec and update app-shell.spec.ts**

- [ ] **Step 2: Check compile and listing (do NOT run Playwright)**

Run: `npx tsc --noEmit && npx playwright test --list | tail -1`
Expected: tsc clean. The count is the previous 43 plus the new tests.

- [ ] **Step 3: Edit ROADMAP.md as above**

- [ ] **Step 4: Commit**

```bash
/usr/bin/git add e2e ROADMAP.md
/usr/bin/git commit -m "test: Cmd-K palette end to end; roadmap"
```
