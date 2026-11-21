# UI/UX refresh slice 1 (foundation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every page gets the "Paper" look and the new navigation (desktop sidebar, phone top bar with ☰ menu plus bottom tab bar), with today's page layouts underneath.

**Architecture:**
- **Paper restyles every page at once from one file.** It redefines Tailwind's `gray` and `orange` color ramps in `app/app.css` as warm neutrals and terracotta. The 35 route and component files keep their existing `gray-*` and `orange-*` classes.
- **Primitives:**
  - A serif font token (`--font-serif`) is applied to page titles.
  - The shared primitives are restyled: outlined secondary buttons, and hairline borders instead of card shadows.
- **The shell:**
  - `AppShell` is rebuilt around one nav config module (`app/lib/nav.ts`), which the sidebar and the phone bars both read.
  - The ⋯ menu reuses `RowMenu`.
  - A pure `isAddShortcut` function decides when the `A` key opens Add.

**Tech Stack:** React Router 8 (framework mode), TypeScript, Tailwind 4 (`@theme`), lucide-react, Vitest (`renderToStaticMarkup` + `createRoutesStub`), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-21-ui-ux-refresh-design.md`. This plan covers "Slices", item 1. The visual values come from "Visual style: Paper", and the interim nav from "Settled after the builder check".

## Global Constraints

- **Breakpoint:** the sidebar shows at `md` (768px) and up. Below `md`, the phone top bar and bottom tab bar show instead.
- **Desktop sidebar** (about 11rem, `w-44`), from top to bottom:
  1. A search box: a GET form to `/` with one input `name="q"` and placeholder `Search library…`, and **no visible submit button** (Enter submits).
  2. A `<nav aria-label="Main">` holding Library (`/`, `end`), Series, Creators, Follows, and Releases with its count badge.
  3. At the bottom, **+ Add book** (`/add`).
  4. A ⋯ menu labelled `More` with Scan (`/scan`), Import (`/import`), Export (`<a href="/export?format=json">`, a plain anchor so it downloads) and the Log out form (`POST /logout`).
- **Interim items:** Now and Tidy up do **not** appear in slice 1. Follows and Releases stay as ordinary items (spec, "Interim navigation").
- **Phone bottom tab bar:** Library, Series, Releases (with count), Scan. The phone top bar holds the app name and a ☰ menu, labelled `Menu`, with Creators, Follows, Add book, Import, Export and Log out.
- **The ☰ menu's contents are not inside a `<nav>` element.** Only the sidebar's `<nav aria-label="Main">` and the tab bar's `<nav aria-label="Tabs">` are navs. Existing e2e uses `nav >> text=Creators`.
- **The shell renders no `<h1>`, no `<ol>`, and no button whose text is `Search` or `Add`.** Existing e2e uses `page.locator("h1")`, `page.locator("ol")`, `button:has-text('Search')` and buttons named `Add`.
- **Releases badge:** shown only when the count is above 0, using `Badge tone="accent"` as today.
- **`A` shortcut:** opens `/add` only when:
  - the key is `a` or `A`;
  - no Meta, Ctrl or Alt key is held;
  - the event target is not an `input`, `textarea` or `select`, and not inside a `[contenteditable]` element.

  ⌘A must keep selecting all.
- **Paper colors** (start values; adjust only to meet WCAG AA for text):
  - `gray` 50 `#fbf9f6`, 100 `#f4efe8`, 200 `#ebe5dc`, 300 `#d9d1c5`, 400 `#a8a29e`, 500 `#78716c`, 600 `#57534e`, 700 `#44403c`, 800 `#292524`, 900 `#1f1b18`, 950 `#151210`.
  - `orange` 50 `#fdf8f1`, 100 `#fbeedd`, 200 `#f5d9b8`, 300 `#ebbd8c`, 400 `#dc9a5e`, 500 `#c8793a`, 600 `#b45309`, 700 `#9a3412`, 800 `#7c2d12`, 900 `#5c2410`, 950 `#3a160a`.
- **Serif stack:** `--font-serif: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif`. No web font is added. Inter stays as loaded in `app/root.tsx` today.
- **Light or dark** still follows `prefers-color-scheme`. Dark mode becomes warm automatically through the remapped `gray` ramp.
- **Tests:** every expect-absent assertion has a positive control beside it, proving the thing is present where it should be (this project's dominant defect).

## Review Focus

1. **Shell text colliding with existing e2e selectors** (`h1`, `ol`, `nav >> text=…`, `button:has-text('Search')`, `button[type=submit]`). The whole suite should pass unchanged except where a test deliberately targets the nav. Owned by Task 4 (full e2e run). Task 2's render test pins "no h1, no ol, no Search or Add button" with positive controls.
2. **The `A` shortcut firing while typing, or swallowing ⌘A.** Pinned in Task 2's `isAddShortcut` unit test, and by e2e typing "a" into the library search.
3. **The phone tab bar covering the bottom of a page** (the last table row, Scan's buttons). Pinned in Task 3's e2e: at 412×900, the last row's bottom sits above the tab bar's top.
4. **Export turning into a client-side navigation** instead of a download. Pinned in Task 2's render test: it is an `<a href="/export?format=json">` and not a `NavLink`.
5. **Library highlighted as active on every page,** since `/` prefix-matches everything. Pinned in Task 2's render test at `/series`: Series has `aria-current="page"`, and Library doesn't.

---

### Task 1: Paper tokens and restyled primitives

**Files:**
- Modify: `app/app.css` (the `@theme` block and the `html, body` rule)
- Modify: `app/components/PageHeader.tsx`, `app/routes/login.tsx` (the title gets `font-serif`)
- Modify: `app/components/Button.tsx` (the secondary variant), `app/components/Card.tsx`, `app/components/CoverThumb.tsx`, `app/components/Badge.tsx` (slate becomes gray)
- Test: `tests/paper-theme.test.ts` (new)

**Interfaces:**
- Produces: Tailwind utilities `font-serif`, and `gray-*` / `orange-*` carrying the Paper values. Later tasks use `bg-gray-100` for the sidebar surface, `border-gray-200` for hairlines and `font-serif` for titles.

- [ ] **Step 1: Write the failing tests** in `tests/paper-theme.test.ts`:
  - `"app.css remaps gray and orange to the Paper values and defines the serif stack"`: reads `app/app.css` as text.
    - It expects `--color-gray-50: #fbf9f6`, `--color-gray-950: #151210`, `--color-orange-600: #b45309`, and `--font-serif: "Iowan Old Style"` to be present.
    - It also checks that all 11 steps (50–950) are defined for both ramps, using a regex count of 11 per ramp.
  - `"PageHeader's title is a serif h1"`: renders `PageHeader title="Series"` and expects `<h1` with a class list containing `font-serif`.
  - `"secondary buttons are outlined and primary buttons stay filled"`:
    - `Button variant="secondary"` has `border` and `border-gray-200`, and no `bg-gray-100`.
    - Positive control: `Button` (primary) has `bg-orange-600`.
  - `"Card uses a hairline border instead of a shadow"`: the markup contains `border-gray-200`, and does not contain `shadow-card`.
  - `"Badge has no slate tones"`: rendering each tone in `["want_to_read","seen","archived"]` gives markup without `slate-`, and with `bg-gray-100`.

- [ ] **Step 2: Run and see them fail.** Run `npx vitest run tests/paper-theme.test.ts`. Expected: FAIL on the missing tokens and classes.

- [ ] **Step 3: Implement.**
  - In `app/app.css` `@theme`, add `--color-gray-*` and `--color-orange-*` for the 11 steps each, with the Global Constraints values, plus `--font-serif`. Keep `--font-sans` and the shadow tokens (other files still use `shadow-raised`).
  - `PageHeader` h1 and the login title: add `font-serif font-semibold` in place of `font-bold`.
  - `Button` secondary: `border border-gray-200 bg-white text-gray-800 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800`.
  - `Card`: `border border-gray-200 dark:border-gray-800` in place of `shadow-card` and `dark:shadow-card-dark`.
  - `CoverThumb`: add `shadow-sm ring-1 ring-black/5`.
  - `Badge`: replace each `slate-` with the same-numbered `gray-`.

- [ ] **Step 4: Run all unit tests and the typecheck.** Run `npm test && npm run typecheck`. Expected: all pass. Existing tests that assert old class names, if any, are updated to the new ones; there are none known.

- [ ] **Step 5: Commit**

```bash
git add app/app.css app/components/PageHeader.tsx app/routes/login.tsx app/components/Button.tsx app/components/Card.tsx app/components/CoverThumb.tsx app/components/Badge.tsx tests/paper-theme.test.ts
git commit -m "feat: Paper theme tokens and restyled primitives"
```

### Task 2: Nav config, desktop sidebar, ⋯ menu and the `A` shortcut

**Files:**
- Create: `app/lib/nav.ts` (client-safe nav config and `isAddShortcut`)
- Modify: `app/components/AppShell.tsx` (rebuild), `app/components/RowMenu.tsx` (add a `placement` prop)
- Test: `tests/nav.test.ts` (new), `tests/app-shell.test.ts` (new), `e2e/app-shell.spec.ts` (new)

**Interfaces:**
- Consumes: Task 1's Paper utilities.
- Produces:
  - `type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean; badge?: "releases" }`
  - `export const SIDEBAR_ITEMS: readonly NavItem[]`: Library, Series, Creators, Follows, Releases.
  - `export const TAB_ITEMS: readonly NavItem[]`: Library, Series, Releases, Scan.
  - `export const MENU_ITEMS: readonly NavItem[]`: Scan, Import. Export and Log out are rendered by the shell itself, because they aren't links.
  - `export function isAddShortcut(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; target: EventTarget | null }): boolean`
  - `RowMenu` gains `placement?: "below-right" | "above-left"`, default `"below-right"` (today's behaviour). The sidebar ⋯ menu uses `"above-left"`.
  - `AppShell({ newReleases }: { newReleases: number })`: the signature is unchanged, so `app/routes/_app.tsx` is untouched.

- [ ] **Step 1: Write the failing unit tests.**
  - `tests/nav.test.ts`:
    - `"isAddShortcut accepts a bare a or A on the page body"`: `{key:"a"}` and `{key:"A"}` with all modifiers false and target `null` both give `true`.
    - `"isAddShortcut ignores modified keys and typing targets"`:
      - `metaKey`, `ctrlKey` and `altKey` each give `false`.
      - A target `{ tagName: "INPUT" }`, `"TEXTAREA"` or `"SELECT"` gives `false`, and so does a target whose `closest("[contenteditable]")` returns non-null. Use plain objects with `tagName` and `closest`, cast to `EventTarget`.
      - `{key:"b"}` gives `false`.
      - Positive control: a target `{ tagName: "DIV", closest: () => null }` with `key:"a"` gives `true`.
  - `tests/app-shell.test.ts`: render `AppShell` inside `createRoutesStub([{ path: "*", Component: () => createElement(AppShell, { newReleases: N }) }])` with `initialEntries`.
    - `"sidebar nav links every section and marks only the current one"`: at `/series`:
      - `<nav aria-label="Main">` contains `href="/"`, `/series`, `/creators`, `/follows` and `/releases`.
      - The `/series` link has `aria-current="page"`, and the `/` link doesn't.
    - `"releases badge shows the count only when above zero"`: N=55 contains `>55<`. N=0 doesn't contain `>0<` inside the nav, with the Releases link still present (positive control).
    - `"the More menu holds Scan, Import, a downloading Export and Log out, and the main nav does not"`:
      - The `details[data-row-menu]` labelled `More` contains `/scan`, `/import`, `<a href="/export?format=json"` and `action="/logout"`.
      - The Main nav's markup contains none of these. Its `/series` link is the positive control.
    - `"the shell adds no h1, ol, or Search/Add button"`:
      - With an empty outlet, the markup has no `<h1`, no `<ol`, no `>Search</button>` and no `>Add</button>`.
      - Positive control: it does contain `name="q"` and `href="/add"`.
- [ ] **Step 2: Run and see them fail.** Run `npx vitest run tests/nav.test.ts tests/app-shell.test.ts`. Expected: FAIL (no module `app/lib/nav`).
- [ ] **Step 3: Implement.**
  - `app/lib/nav.ts` holds the config. It must not import any `*.server` module.
  - `AppShell` layout:
    - A flex row with the sidebar (`hidden md:flex`, `w-44`, sticky full-height, `bg-gray-100`, `border-r border-gray-200`).
    - The main column holds the `<Outlet/>` inside today's `max-w-5xl` container.
    - Sidebar items use the NavLink pattern from today: active uses `bg-white text-gray-900 ring-1 ring-gray-200 font-semibold`, and dark mode has equivalents.
  - The shortcut is a `useEffect` with a `keydown` listener. When `isAddShortcut` matches, it calls `e.preventDefault()` and `navigate("/add")`.
  - `RowMenu` `"above-left"` places the panel with `bottom-full left-0 mb-1` instead of `right-0 mt-1`.
- [ ] **Step 4: Run the unit tests.** Run `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Write the e2e test** `e2e/app-shell.spec.ts`. Log in as the other specs do (`e2e-password`), viewport 1280×800.
  - `"desktop sidebar navigates and the More menu opens"`:
    - Clicking Series in `nav[aria-label=Main]` lands on `/series`.
    - Opening `More` shows Import, and clicking it lands on `/import`.
  - `"A opens Add from the page but not while typing in search"`:
    - On `/series`, press `a` and expect the URL `/add`.
    - Go to `/`, focus the sidebar search box, type `a`, and expect the URL still `/` and the input value `a`.
    - Press `Meta+a` on `/` and expect the URL still `/`.
- [ ] **Step 6: Run it** (wrapped against host sleep, per this project's flake history): `caffeinate -ims npx playwright test e2e/app-shell.spec.ts`. Expected: PASS.
- [ ] **Step 7: Commit**

```bash
git add app/lib/nav.ts app/components/AppShell.tsx app/components/RowMenu.tsx tests/nav.test.ts tests/app-shell.test.ts e2e/app-shell.spec.ts
git commit -m "feat: sidebar navigation, More menu and A-to-add shortcut"
```

### Task 3: Phone top bar, ☰ menu and bottom tab bar

**Files:**
- Modify: `app/components/AppShell.tsx`
- Test: `tests/app-shell.test.ts` (extend), `e2e/app-shell.spec.ts` (extend)

**Interfaces:**
- Consumes: `TAB_ITEMS`, `RowMenu` (default placement) and the `newReleases` badge rule from Task 2.

- [ ] **Step 1: Write the failing unit tests** in `tests/app-shell.test.ts`:
  - `"the tab bar links Library, Series, Releases and Scan"`: `<nav aria-label="Tabs">` contains `href="/"`, `/series`, `/releases` and `/scan`. With N=3, the badge `>3<` appears inside it.
  - `"the phone menu holds the rest and is not a nav"`:
    - The `details[data-row-menu]` labelled `Menu` contains `/creators`, `/follows`, `/add`, `/import`, `/export?format=json` and `action="/logout"`.
    - The markup has exactly two `<nav` elements (Main and Tabs).
- [ ] **Step 2: Run and see them fail.** Run `npx vitest run tests/app-shell.test.ts`. Expected: FAIL on the new tests only.
- [ ] **Step 3: Implement.**
  - **Top bar:** `md:hidden`, sticky, holding the app name (a `<span>`, not a heading) and the `Menu` RowMenu.
  - **Tab bar:** `md:hidden fixed inset-x-0 bottom-0`, four equal cells (icon above label), `border-t border-gray-200 bg-gray-50/95 backdrop-blur`, with `pb-[env(safe-area-inset-bottom)]`.
  - **Main column:** gets `pb-24 md:pb-6`, so content scrolls clear of the tab bar.
- [ ] **Step 4: Run the unit tests.** Run `npm test`. Expected: PASS.
- [ ] **Step 5: Extend the e2e tests**, at viewport 412×900:
  - `"phone shows tab bar and menu instead of the sidebar"`:
    - `nav[aria-label=Main]` is hidden, and `nav[aria-label=Tabs]` is visible.
    - Tapping Series lands on `/series`.
    - Opening `Menu` and tapping Creators lands on `/creators`.
  - `"the tab bar never covers the end of a page"`:
    - On `/series`, scroll to the bottom.
    - Expect the last `tbody tr`'s bounding box bottom to be ≤ the tab bar's bounding box top.
- [ ] **Step 6: Run it.** Run `caffeinate -ims npx playwright test e2e/app-shell.spec.ts`. Expected: PASS.
- [ ] **Step 7: Commit**

```bash
git add app/components/AppShell.tsx tests/app-shell.test.ts e2e/app-shell.spec.ts
git commit -m "feat: phone top bar, menu and bottom tab bar"
```

### Task 4: Full regression, visual check and roadmap

**Files:**
- Modify: e2e specs only where a selector truly targets the old top nav. Scope them to `nav[aria-label=Main]`; don't loosen the assertions.
- Modify: `ROADMAP.md`

- [ ] **Step 1: Run the full suites.** Run `npm test && npm run typecheck && caffeinate -ims npm run e2e`. Expected: all pass.
  - For a failure, read it first. A selector that now matches shell text gets scoped to `main` or to `nav[aria-label=Main]`.
  - A failure in page behaviour is a real regression. Fix the shell, not the test.
- [ ] **Step 2: Visual check.**
  - Run `npm run dev` and open `/`, `/series`, a series page, a book page, `/releases`, `/scan` and `/login`, at 1440×900 and 412×900, in light and dark (`prefers-color-scheme`).
  - Confirm:
    - the warm background;
    - serif page titles;
    - terracotta accent only where orange was;
    - no text with contrast below WCAG AA (check secondary `text-gray-400` on `gray-50`; if it fails, raise `--color-gray-400` until it passes);
    - the tab bar not covering Scan's controls.
  - Save the screenshots for the PR.
- [ ] **Step 3: Roadmap.** In `ROADMAP.md`'s UI/UX brainstorm item, note that the refresh is designed (spec path) and slice 1 is done. Resolve the "move Import and Export to an overflow menu" idea, and mark the background-image idea as dropped in favour of Paper (spec, Non-goals).
- [ ] **Step 4: Commit**

```bash
git add ROADMAP.md e2e
git commit -m "docs: UI refresh slice 1 in the roadmap; scope e2e selectors to the new shell"
```
