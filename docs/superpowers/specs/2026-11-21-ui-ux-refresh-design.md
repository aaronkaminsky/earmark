# UI/UX refresh: structure first, then the look

This answers the roadmap item "BRAINSTORM NEEDED — a UX/UI refresh" (`ROADMAP.md`). It also folds in the related backlog items:
- move Import and Export out of the nav;
- collapse suggested follows;
- a recent-activity widget;
- the background-image idea;
- the book page's facts sitting at the same weight as its edit forms;
- library search results landing below the dashboard cards;
- links out from the book page.

The structure and the look were decided with the user in a brainstorm on 2026-11-21, using clickable mockups. They are kept in `.superpowers/brainstorm/10732-1795287531/content/` (gitignored): `book-page.html` (option A chosen), `nav-home.html` (A), `visual-style.html` (Paper).

## Intent

The app has gained pages faster than it has gained structure. The nav is a flat list of seven links. The home page stacks up to five widget cards above the library table. A book page shows about eight forms before the reader's own status. The user wants the app organized around what they actually do in it, and to look modern, clean and pleasant. Usability comes before looks.

The user's five recurring jobs, in their words, condensed:

1. **Tidy up.** Scan the cleanup signals (dashboard suggestions, duplicates, Releases), open whatever catches the eye, fix that book or series completely, then go to the next.
2. **Update status.** Find in-progress books, mark the finished ones read and maybe add a note, mark new starts in progress, and pick the next want-to-read to request from the library.
3. **Quick add.** Add a book someone recommended to want-to-read.
4. **Followed series with unread books.** See whether anything new is out, and decide which series to return to next.
5. **Photo capture (phone).** Photograph physical books to add them gradually (`/scan`).

Devices: about 90% MacBook with Firefox, 10% Android phone with Chrome. Photo capture is the main phone use.

## Goals

1. **Navigation built around the jobs.**
   - Desktop: a left sidebar with section counts.
   - Phone: a bottom tab bar.
   - Import, Export and Scan leave the main nav.
2. **A "Now" home page** for jobs 2 and 4.
3. **A "Tidy up" page** that gathers every cleanup signal, for job 1.
4. **The book page leads with information.** Frequent edits are direct and save themselves; heavy edits hide until asked for.
5. **Library is just search and the table**, so results appear where you are looking.
6. **The "Paper" visual style** across every page, in light and dark.
7. **⌘K search** that jumps to any book, series or creator, and runs a few common actions.

## Non-goals

- New data or new data sources. The plot or description backfill is its own backlog item (`ROADMAP.md`, added 2026-11-21). The book page shows a description only once that item fills one.
- Changes to the add form itself, the scan flow's internals, or import's internals. They get the new look only.
- A background image (from the roadmap). The Paper style replaces the need for one, so this item is dropped.
- Keyboard shortcuts beyond ⌘K and "A" for Add.
- A user-selectable theme. Light or dark follows the system setting, as today.

## Anti-goals

- **Making cleanup slower.** Hiding the heavy forms must not cost more than one click per section. An "Edit" that reloads the page, or loses the scroll position, fails.
- **A pretty page that hides information.** Facts and gaps stay visible without hover. Glow, glass and gradient effects from the "Linear look" are not used.
- **Silent data changes from auto-save.** Every auto-save shows that it saved ("Saved") or that it failed (an error message, with the value kept). No save happens on page load or on focus alone.
- **Breaking the app without JavaScript.** Every action stays a real form submit, so it works before hydration. Auto-save is an enhancement on top.
- **A Tidy up list that never empties.** Only fixable gaps are listed, each can be ignored, and the bulk of deliberate gaps (about 500 standalone books with no series) never appear.

## Constraints

- **Stack:**
  - React Router 8 (SSR, file routes in `app/routes/`), Tailwind 4 (`app/app.css`) and lucide icons.
  - The app's own primitives in `app/components/` (`Button`, `Card`, `Input`, `Select`, `Badge`, `PageHeader`, `RowMenu`, …).
  - The shell is `app/components/AppShell.tsx`, rendered by `app/routes/_app.tsx`, whose loader supplies `newReleases`.
- **Current home page data:** `app/routes/_app._index.tsx` loads:
  - `nextUpWidget` (`app/lib/dashboard.server.ts:19`)
  - `recentWantToRead` (`:52`)
  - `suggestedFollows` (`app/lib/follows.server.ts:58`)
  - `findDuplicateWorkGroups` (`app/lib/catalog.server.ts:141`)
  - the new-release summary
  - the backup and release-check notices
  - plus the library table (`searchLibrary`, `app/lib/search.server.ts:15`)
- **Status values** are `LIBRARY_STATUSES` (`app/lib/library-status.ts`): `want_to_read`, `in_progress`, `read`, `abandoned`, `excluded`. Status writes from the book page are deliberate overrides (`statusOverridden: true`, as `update_status` does today).
- **Book page actions** (`app/routes/_app.works.$id.tsx`) by intent:
  - `edit_work`, `add_to_series`, `add_creator`, `remove_creator`, `set_creator_role`, `remove_work`, `merge_work`;
  - the status, rating and notes update;
  - the `creatorQ` and `seriesQ` filter forms.
- **Releases** (`app/routes/_app.releases.tsx`) has the intents `check`, `dismiss_selected`, `add`, `add_library` and `add_elsewhere`. Its scroll and open-group behaviour is deliberate (see the 2026-10-22 roadmap entry): per-row submits go through `useSubmit`, and open groups are kept in `sessionStorage`. Any move into Tidy up must keep both.
- **Browsers:** Firefox on macOS is primary. Android Chrome must work for Now, the book page and Scan.
- **Tests:**
  - Vitest in `tests/` and Playwright in `e2e/` (18 specs). Specs that click nav links or rely on page structure will need updating.
  - The project's dominant past defect is tests that assert something is absent and pass for the wrong reason (memory: follow-model status). New "hidden until Edit" behaviour needs tests that first prove the control exists when opened.
- **Gap counts** measured 2026-11-21 on 1,027 works:

  | Gap | Works |
  |---|---|
  | In no series | 496 |
  | No cover | 257 |
  | No edition | 155 |
  | Series link with no position | 135 |
  | No year | 15 |
  | No creators | 12 |
  | In progress | 3 |

## Approaches considered

1. **Chosen: foundation first, then one page per slice.**
   - Slice 1 gives every page the new look and nav, with today's layouts underneath.
   - Each later slice rebuilds one page and merges on its own; the app works between slices.
   - The user's cleanup flow improves from slice 2, and reviews stay small (big reviews have stalled before).
2. **One big redesign branch.** Consistent from day one, but a long-lived branch, a huge diff, e2e tests breaking everywhere at once, and reviews too big to finish.
3. **New pages alongside the old, then switch.** Safe comparison, but every page and its tests exist twice for weeks, and fixes must land in both.

## Decisions

### Navigation (mockup `nav-home.html`, option A)

**Desktop sidebar**, about 150px, from top to bottom:
1. A search box showing `⌘K`.
2. **Now**.
3. **Tidy up**, with a count of open items.
4. A "Browse" group: **Library** (count of works), **Series** and **Creators**.
5. At the bottom: **+ Add book** (shortcut `A`), then a **⋯ menu** holding Scan, Import, Export (JSON) and Log out.

The active item is highlighted. Counts appear only where they help a decision: Tidy up always; Library optionally.

**Phone (narrow screens):** a bottom tab bar with **Now**, **Tidy up** (with count), **Search** and **Scan**. The rest (Library, Series, Creators, Add, Import, Export, Log out) sits in a menu reachable from the top of the page.

**Routes:**

| Page | Route |
|---|---|
| Now | `/` |
| Library | moves to `/library`; old `/?q=…` links redirect there with the same query |
| Tidy up | `/tidy` (new) |
| Series | `/series` |
| Creators | `/creators` |

**Pages folded away:**
- **Follows** becomes a "Followed" filter on `/series`. Archive and un-archive move into the series row's ⋯ menu and the series page. `/follows` redirects to `/series?follow=active`.
- **Releases** becomes a section of Tidy up. The `/releases` route may stay as the section's full view (the builder decides), but it leaves the nav. Series rows show a "N new" badge when they have new releases.

### Now (home page)

Three sections, top to bottom:

1. **Reading.** Every `in_progress` book, with cover thumb, title and series.
   - Each row has a one-click **Finished** button (sets `read`) and a way to add a note right away (inline, or a small box that opens after Finished).
   - When nothing is in progress, a one-line empty state pointing at Up next.
2. **Up next in series you follow.** Followed series with unread or new books, from the existing `nextUpWidget` logic.
   - Each row shows the series name, a progress bar (read/total), the next book's title and a "N new" badge when there are new releases.
   - **The list (user, 2026-11-21):** the top 5 rows, in today's `nextUpWidget` order (main-series rows first, then the most recently read series). Then **See all N**, linking to `/series` filtered to followed series with an unread or new book. That filter is new; today's `?follow=active` doesn't check for unread books.
   - **The action (user, 2026-11-21):**
     - If the next book is a library work, the row offers **Start** (sets it `in_progress`) and **Borrow ↗** (SJPL search link).
     - If the next book is only in Hardcover's list, with no library work, the row offers **Add to want to read** and **Borrow ↗**. Add to want to read uses the series page's existing add-missing path. Start never creates a work.
   - Want-to-read items (from today's "Want to read" card) may join this section or follow it as a short "On your list" group; the builder decides.
3. **Recently changed.** The roadmap's activity widget: the last several status changes, additions and merges, each with its date.
   - The builder picks the source. Library entry `updatedAt` plus import and consumption events are candidates; a new event log is out of scope unless nothing existing works.

The backup and release-check notices stay at the top of Now, as today.

### Tidy up

One page, grouped sections, each collapsible, with item actions inline. Its order, top to bottom:

1. **Possible duplicates.** Today's widget, with "Keep this one".
2. **New releases.** Today's Releases groups and actions, keeping their scroll and open-group behaviour.
3. **Suggested follows.** Follow or Dismiss.
4. **Data gaps**, only three kinds:
   - a series link with no position (135);
   - a work with no creators (12);
   - a work with no publication year (15).

   Each item links to its book or series page, and has **Ignore**, which hides it permanently. Ignoring needs a small persisted suppression record (new table, or reuse an existing pattern such as `follow_suppression`; the builder decides).

Missing covers and "in no series" are never listed. They appear only as orange hints on the book page.

The sidebar count is the total of open items across the sections.

### Book page (mockup `book-page.html`, option A, one column)

Top block:
- Cover, title (serif), then the creators as plain links ("by X & Y · edited by Z").
- Then series with its number, type and year.
- A missing series number shows as an orange "#? set position" hint.

**Your copy**, directly under the title, edited in place:
- **Status:** a row of one-click buttons (Want to read, Reading, Read, Abandoned). `excluded` stays available in the ⋯ menu, since it is rarely chosen.
- **Rating:** 5 clickable stars, with click-again to clear.
- **Note:** click "Add a note…" to get a text area. It saves on blur, or after a short pause in typing.
- Each saves on its own and shows "Saved" briefly, or an error.
- Without JavaScript, these are forms with a Save button.

**Links out:** Wikipedia, Goodreads, SJPL borrow and Buy, always shown. Today borrow and buy show only when the book isn't owned; that restriction goes.

**Sections below**, each with a quiet **Edit** in its heading that opens the existing forms in place, without a navigation:
- **Creators:** role select, add, remove, filter.
- **Series:** add to series, position, filter.
- **Details:** title, type, year.
- **Editions & history:** read-only.

Data gaps in these sections show as orange hints.

**⋯ menu** in the title row: Merge into another book…, Remove from library…, Set status to excluded. These are today's "Library maintenance" actions, with their confirmations kept.

### Series page

The same treatment, lighter: "Manage series" becomes the title-row ⋯ menu plus section-level Edit. The grouped list from 2b slice 2 stays as it is, restyled.

### Library page

- Search, status and type filters on one row at the top, then the table straight away.
- No widgets above it; they moved to Now and Tidy up.
- Results update on submit, as today. Live as-you-type filtering is the builder's choice.

### Visual style: "Paper" (mockup `visual-style.html`, option A)

- **Background** warm off-white (about `#fbf9f6`); sidebar a shade darker (about `#f4efe8`); hairline borders (about `#ebe5dc`).
- **Text** near-black warm brown (about `#292524`), with warm grays for secondary text.
- **Book and page titles** use a system serif stack: `"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif`. No web font is downloaded; Android falls back to its built-in serif. Body and UI text stays Inter (system fallback as today).
- **Accent** is terracotta (about `#b45309` / `#9a3412` for text, `#fef3e2` tint). It is used only for counts, items needing attention, gaps and the single primary action on a page. Most buttons are quiet outlined ones; today's filled orange "Search" and "Save" buttons go.
- **Status colors** stay distinct per status, muted to suit the palette.
- **Covers** get a small shadow and a hairline outline. Cards give way to hairline-separated rows.
- **Dark mode** is a warm dark variant following `prefers-color-scheme`.

The hex values are starting points from the mockup. The builder tunes them for contrast; text must meet WCAG AA.

### ⌘K search (last slice)

- Opens with ⌘K (Ctrl+K on Android or Linux) and from the sidebar search box or the phone Search tab.
- It searches books, series and creators by name, and lists a few actions: Add book, Scan, Import, Export, go to Tidy up.
- It uses the `cmdk` library.
- Searching uses the existing search code where it fits.

### Implementation calls (made by the assistant; the user agreed)

- **Components:** stay on Tailwind and the app's own components; restyle the primitives rather than adopt a component library.
- **Auto-save:** use React Router's `useFetcher`, posting the same intents as the plain forms.
- **Quick add** is reachable from the sidebar button, the `A` key and ⌘K. The add form itself is unchanged.

## Slices (order agreed)

1. **Foundation.**
   - Paper tokens in `app/app.css` and restyled primitives.
   - The new sidebar, the phone tab bar and the ⋯ menu.
   - Existing pages keep their layouts. The Library and Now split may wait for slice 3: until then `/` stays the current library page, and Tidy up and Now links appear only once their pages exist.
2. **Book page.** Read-first layout, direct status, rating and note with auto-save, section Edit, ⋯ menu, links out.
3. **Now**, and moving Library to `/library` with the redirect.
4. **Tidy up**, including the Releases section, data gaps with Ignore, and the sidebar count.
5. **Library and Series cleanup.**
   - Library: no widgets above the table.
   - Series: absorb Follows, add new-release badges, restyle the series page header and menu.
6. **⌘K search.**

Each slice gets its own short plan and PR. Slices 2–6 depend only on slice 1.

## Settled after the builder check

### Answered by the code

- **Rating can be cleared.** `update_status` already turns an empty rating into `null` (`app/routes/_app.works.$id.tsx:188`).
- **`/series` already has the Followed filter.** It reads `?follow=active|archived|none` (`FOLLOW_FILTERS`, `app/routes/_app.series.tsx:17`). The `/follows` redirect targets `/series?follow=active`.
- **Suggested-follow Dismiss already persists** (`follow_suppression`, `suppressSeriesSuggestion`). "Keep this one" merges, so it persists too. Only data-gap Ignore needs new storage.
- **Today's status save overwrites all three fields.** `update_status` always writes status, rating and notes together, defaulting missing ones to `null`. `upsertLibraryEntry` (`app/lib/catalog.server.ts:104`) already accepts a partial patch. Auto-save must therefore send only the changed field, through new single-field intents or a partial version of `update_status`. Sending status alone through the current intent would wipe the rating and note.
  - Slice 2 needs a test: change the status on a book that has a rating and a note, and check both survive.

### Calls made by the assistant (the user can override)

- **"Finished" and "Start" on Now** use the same server function as the book page's status buttons. They set the status only, with `statusOverridden: true`. They do not record a date or event; today's status save doesn't either.
  - "Recently changed" therefore can't rely on status events. Its builder should check what exists (entry `updatedAt`, import items, consumption events, merge records) before proposing anything new.
- **What the Tidy up count counts:**
  - one per duplicate group;
  - one per new release (matching today's Releases badge);
  - one per suggested follow;
  - one per un-ignored gap.

  The `_app` loader computes it on every page. If that measures as slow, an approximate or cached count is acceptable.
- **Interim navigation:** until slices 4 and 5 fold them away, Follows and Releases stay as ordinary sidebar items under Browse, so nothing becomes unreachable. In slice 1, Import, Export, Scan and Log out move to the ⋯ menu. Now and Tidy up links appear in the slices that build them.
- **Auto-save mechanics:**
  - one fetcher per field, so a newer save replaces a pending one;
  - the note saves on blur, which also covers clicking away to navigate;
  - the no-JavaScript Save buttons are hidden once the page has hydrated.

## Left to the builder

- Exact spacing, sizes and color values within the direction above.
- Whether `/releases` survives as a full view behind Tidy up.
- Where want-to-read items appear on Now.
- The data source for "Recently changed".
- The storage for ignored gaps.
- The breakpoint for sidebar vs tab bar.
- Whether Library filters live as you type.
- How the note editor opens after "Finished" on Now.
