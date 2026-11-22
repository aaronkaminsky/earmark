# UI/UX refresh slice 2 (book page) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The book page (`/works/:id`) leads with information. Status, rating and note are edited in place and save themselves. Creators, Series and Details hide their forms behind a per-section Edit. Merge, Remove and Excluded live in a ⋯ menu, and links out are always shown.

**Architecture:**
- **Pure helpers.** Client-safe functions in a new `app/lib/work-page.ts` decide the credit line, the data-gap hints and the outbound links.
- **Single-field saves.** Three new action intents (`set_status`, `set_rating`, `set_notes`) replace `update_status`. Each writes only its own field, through `upsertLibraryEntry`'s partial patch.
- **Your copy.** A new `YourCopy` component posts these intents through one `useFetcher` per field. Each control is a real `<form method="post">`, so it works without JavaScript.
- **Edit sections.** A new `EditSection` wraps each editable section in a `<details>` whose summary is the quiet "Edit".
- **Route.** The route file keeps its loader and its other actions, and gets a new page layout.

**Tech Stack:** React Router 8 (framework mode; `useFetcher`, `data()`), TypeScript, Drizzle + better-sqlite3, Tailwind 4 with Paper tokens (keep using `gray-*` / `orange-*` classes), lucide-react, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-21-ui-ux-refresh-design.md`. This plan covers "Decisions → Book page" and "Settled after the builder check". Mockup: `book-page.html`, option A.

## Global Constraints

- **Layout, top to bottom:**
  1. A title row: an `h1` title, serif via `PageHeader`, then the ⋯ menu.
  2. The cover, the credit line and the series line.
  3. Your copy.
  4. Links out.
  5. The sections Creators, Series, Details, and Editions & history.
  6. The maintenance region, only when opened from ⋯.
- **Credit line:** authors first as `by A & B` (three or more: `by A, B & C`). Each other role follows in `WORK_CREATOR_ROLES` order, as ` · <phrase> <names>`. Phrases:

  | Role | Phrase |
  |---|---|
  | illustrator | illustrated by |
  | artist | art by |
  | colorist | colors by |
  | letterer | letters by |
  | translator | translated by |
  | editor | edited by |

  Every name is a `Link` to `/creators/:id`.
- **Series line:** `<series link> #<position>` for each series. Then `<mediaType> · <year>`.
- **Status buttons:** four buttons in this order: `Want to read` (`want_to_read`), `Reading` (`in_progress`), `Read` (`read`), `Abandoned` (`abandoned`).
  - The current status has `aria-pressed="true"`.
  - A fifth button, `Excluded`, shows only when the current status is `excluded`.
  - With no library entry, none is pressed.
- **Rating:** five buttons labelled `1 star` … `5 stars` (`aria-label`). Clicking the current rating clears it (posts `rating=""`).
- **Note:** a button `Add a note…` when the note is empty, or the note text when it has one. It opens a textarea `name="notes"`, which saves on blur only if the value changed.
- **Rating and note show only when a library entry exists.** Without one, the line `Choose a status to add a rating or note.` appears instead.
- **Save feedback:** `Saved` (`role="status"`) appears after a successful save, per field. A failure shows the server's error text (`role="alert"`) and keeps the typed value.
- **No-JavaScript fallback:**
  - The status and rating buttons are submit buttons inside `<form method="post">`, so they work without JavaScript.
  - The note form has a `Save note` submit button, hidden once hydrated.
- **Intents:**
  - `set_status` (`status` ∈ `LIBRARY_STATUSES`) writes `{ status, statusOverridden: true }`.
  - `set_rating` (`rating`: `""` → `null`, or an integer 1–5) writes `{ rating }`.
  - `set_notes` (`notes`, trimmed, `""` → `null`) writes `{ notes }`.
  - Each returns `{ ok: true as const }`. A bad input returns `data({ error }, { status: 400 })`; it never throws, so a fetcher doesn't hit the error boundary.
  - `set_rating` and `set_notes` on a work with **no library entry** return `data({ error: "Choose a status first." }, { status: 400 })` and write nothing. The `library_entry.status` column defaults to `"read"`, so an insert would silently mark the book read.
  - No intent records a consumption event (spec, "Settled after the builder check").
  - `update_status` is removed.
- **Links out** are always shown, each `target="_blank" rel="noreferrer"`, in this order. `q` is the title plus the first creator's name, space-joined, which is today's `borrowQuery`.

  | Link | URL |
  |---|---|
  | `Wikipedia` | `https://en.wikipedia.org/w/index.php?search=<enc(title)>` |
  | `Goodreads` | `https://www.goodreads.com/search?q=<enc(q)>` |
  | `Borrow` | `https://sjpl.bibliocommons.com/v2/search?query=<enc(q)>&searchType=keyword` |
  | `Buy` | `https://www.google.com/search?tbm=bks&q=<enc(q)>` |

- **Gap hints** use the class `text-orange-700 bg-orange-50 border border-dashed border-orange-300` (and dark equivalents):
  - a series link with `position === null`: `#? set position`, beside that series in the series line and in the Series section;
  - no creators: `No creators`, in the credit line's place;
  - `firstPublicationYear === null`: `No year`, in the series line;
  - no cover (no edition with a `coverUrl`): `No cover`, under the cover;
  - no series rows: `Not in a series`, in the Series section.
- **Edit sections:**
  - `EditSection` renders `<section aria-labelledby>` with an `h2` heading (`Creators`, `Series`, `Details`).
  - Its form lives inside `<details>`, whose `<summary>` reads `Edit` (aria-label `Edit <heading>`).
  - Default open: Creators when `creatorQ` is non-empty, Series when `seriesQ` is non-empty, Details never.
  - The `<details>` is otherwise uncontrolled, so it stays open across same-page revalidation and redirects.
- **⋯ menu** (`RowMenu label="Book actions"`) in the title row holds:
  - a link `Merge into another book…` to `?manage=merge#library-maintenance`;
  - a link `Remove from library…` to `?manage=remove#library-maintenance`;
  - a form `Mark as excluded`, which posts `set_status`/`excluded`.

  `LibraryMaintenance` renders only when `manage` is `merge` or `remove`, or when `mergeQ` or `mergeWith` is present. Its matching `<details>` is open, and its wrapper gets `id="library-maintenance"`.
- **Tests:** every expect-absent assertion has a positive control beside it, proving the thing is present where it should be (this project's dominant defect).

## Review Focus

1. **A rating or note on a book not in the library silently creates a `read` entry.** Pinned in Task 2: `set_rating` and `set_notes` without an entry give 400, no row is written, and the same call after `set_status` succeeds. Task 3's render test checks the rating and note are absent without an entry, with the present case as control.
2. **A status change wiping the rating or note** (the spec's required test). Pinned in Task 2.
3. **Clicking two status buttons quickly and ending on the first.** One fetcher per field means the later submit supersedes the earlier one. Pinned in Task 4's e2e: click Reading, then Read without waiting, reload, and expect Read pressed.
4. **The note saving when focused and blurred unchanged** (anti-goal: no save on focus alone). Pinned in Task 4's e2e: count POSTs to `/works/` across an unchanged focus and blur (0), then after a change (1).
5. **A filter GET in Creators or Series closing its own section,** which loses your place. Pinned in Task 3's render test: `creatorQ` opens Creators and `seriesQ` opens Series, with Details closed as control. Task 5's e2e is unchanged in intent: `series-pickers.spec.ts` filters and still sees the narrowed select.

---

### Task 1: Pure book-page helpers

**Files:**
- Create: `app/lib/work-page.ts`
- Test: `tests/work-page.test.ts`

**Interfaces:**
- Produces:
  - `type Credit = { id: number; name: string; role: string }`
  - `type CreditGroup = { role: string; phrase: string; creators: { id: number; name: string }[] }`
  - `function creditGroups(creators: Credit[]): CreditGroup[]`: authors first, then the `WORK_CREATOR_ROLES` order. The phrase table is in Global Constraints. Unknown roles come last, with phrase `<role> by`.
  - `function joinNames(names: string[]): string`: `"A"`, `"A & B"`, `"A, B & C"`.
  - `type ExternalLink = { label: "Wikipedia" | "Goodreads" | "Borrow" | "Buy"; href: string }`
  - `function externalLinks(title: string, firstCreator: string | undefined): ExternalLink[]`
  - `const STATUS_BUTTONS: readonly { status: LibraryStatus; label: string }[]`: the four in Global Constraints order.

- [ ] **Step 1: Write the failing tests** in `tests/work-page.test.ts`:
  - `"creditGroups puts authors first and orders other roles by WORK_CREATOR_ROLES"`:
    - Input in the order `editor Jim`, `author Kerrie`, `colorist Cy`, `author Jim`. That's out of order on purpose.
    - Output roles are `["author","colorist","editor"]`, the phrases `["by","colors by","edited by"]`, and the author names in input order `["Kerrie","Jim"]`.
  - `"joinNames uses & before the last name"`: `[]` → `""`, `["A"]` → `"A"`, `["A","B"]` → `"A & B"`, `["A","B","C"]` → `"A, B & C"`.
  - `"externalLinks builds the four searches with encoded queries"`:
    - `externalLinks("Shadowed Souls", "Jim Butcher")` returns labels `["Wikipedia","Goodreads","Borrow","Buy"]`.
    - The Wikipedia href is exactly `https://en.wikipedia.org/w/index.php?search=Shadowed%20Souls`.
    - The Borrow href is exactly `https://sjpl.bibliocommons.com/v2/search?query=Shadowed%20Souls%20Jim%20Butcher&searchType=keyword`.
    - With `firstCreator` `undefined`, the Goodreads href ends with `q=Shadowed%20Souls`.
  - `"STATUS_BUTTONS lists the four chooseable statuses"`: labels are `["Want to read","Reading","Read","Abandoned"]`, and `excluded` isn't among the statuses.
- [ ] **Step 2: Run them.** Run `npx vitest run tests/work-page.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `app/lib/work-page.ts`. It imports only `WORK_CREATOR_ROLES` (`app/lib/roles.ts`) and the `LibraryStatus` type, and no `*.server` module.
- [ ] **Step 4: Run them again.** Run `npx vitest run tests/work-page.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add app/lib/work-page.ts tests/work-page.test.ts
git commit -m "feat: book page credit line, links out and status button helpers"
```

### Task 2: Single-field save intents

**Files:**
- Modify: `app/routes/_app.works.$id.tsx` (the action: replace the `update_status` tail)
- Modify: `tests/routes.works.test.ts` (move the five `update_status` tests at lines 25–120 to the new intents; keep the rest)

**Interfaces:**
- Produces action results:
  - `{ ok: true }` for success;
  - `DataWithResponseInit<{ error: string }>` with `init.status === 400` for a bad input or a missing entry.

  Task 3's `YourCopy` reads `fetcher.data` as `{ ok: true } | { error: string } | undefined`.

- [ ] **Step 1: Write the failing tests** in `tests/routes.works.test.ts`. Add a local helper `post(workId, fields)`, which calls the action with a FormData.
  - `"set_status rejects an invalid status with 400 and writes nothing"`: `status=not_a_status` gives `res.init.status === 400`, and no `library_entry` row exists for the work.
  - `"set_rating rejects out-of-range and non-integer ratings"`: once a status exists, `6` and `3.5` each give 400.
  - `"set_status keeps an existing rating and note"`:
    - `set_status=read`, then `set_rating=4`, then `set_notes="  loved it  "`, then `set_status=want_to_read`.
    - The entry is `{ status: "want_to_read", rating: 4, notes: "loved it", statusOverridden: true }`.
  - `"set_rating and set_notes keep the status"`: after `set_status=abandoned`, `set_rating=2` and `set_notes=x` leave the status `abandoned`.
  - `"set_rating with an empty value clears the rating"`: `4`, then `""`, gives `rating === null`.
  - `"rating or note on a book not in the library is refused and creates no entry"`:
    - On a fresh work, `set_rating=3` gives 400 with `res.data.error === "Choose a status first."`. `set_notes=hi` gives 400. Zero `library_entry` rows for the work.
    - Positive control: `set_status=read`, then `set_rating=3`, gives `{ ok: true }` and rating 3.
  - `"set_status accepts excluded"`: the result is `{ ok: true }` and the status is `excluded`.
  - `"no single-field save records a consumption event"`: after all three intents, there are zero `consumption_event` rows for the work.
    - Positive control: the test first counts rows for a work given a read via `recordManualRead(db, id, "read")`, and expects 1.
- [ ] **Step 2: Run them.** Run `npx vitest run tests/routes.works.test.ts`. Expected: the new tests FAIL with "bad intent".
- [ ] **Step 3: Implement.**
  - In the action, replace the `update_status` block with the three intents per Global Constraints, using `data` from `react-router` for the 400s.
  - Look up the entry with `db.select().from(libraryEntry).where(eq(libraryEntry.workId, id))` before `set_rating` or `set_notes`.
  - Use `LIBRARY_STATUSES` from `app/lib/library-status.ts`, in place of the local `STATUSES` constant. Delete `STATUSES` if nothing else uses it.
- [ ] **Step 4: Run the file, then the suite.** Run `npx vitest run tests/routes.works.test.ts && npm run typecheck`. Expected: PASS. The typecheck flags the page's old `update_status` form, which Task 3 rewrites. If it fails only there, leave the old form's markup until Task 3 but change its hidden intent to `set_status`, so this commit typechecks and runs.
- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.works.$id.tsx tests/routes.works.test.ts
git commit -m "feat: single-field status, rating and note saves on the book page"
```

### Task 3: Read-first book page layout

**Files:**
- Create: `app/components/YourCopy.tsx`, `app/components/EditSection.tsx`
- Modify: `app/routes/_app.works.$id.tsx` (the default export, with no loader change except as noted)
- Modify: `app/components/LibraryMaintenance.tsx` (an `open` prop and the wrapper id)
- Test: `tests/work-page-render.test.ts` (new)

**Interfaces:**
- Consumes: Task 1's `creditGroups`, `joinNames`, `externalLinks` and `STATUS_BUTTONS`; Task 2's intents and result shapes; slice 1's `RowMenu`.
- Produces:
  - `YourCopy({ entry }: { entry: { status: LibraryStatus; rating: number | null; notes: string | null } | null })`
  - `EditSection({ id, heading, defaultOpen, summary, children }: { id: string; heading: string; defaultOpen: boolean; summary: ReactNode; children: ReactNode })`: `summary` is the read view, and `children` is the edit form.
  - `LibraryMaintenance` gains `open: "merge" | "remove" | null`. The existing merge-open rule (`mergeQ !== "" || preview !== null`) still applies as well.

- [ ] **Step 1: Write the failing render tests** in `tests/work-page-render.test.ts`.
  - Use the in-memory DB pattern of `tests/routes.works.test.ts`. Ingest a work, call the real `loader`, then render the route's default export through `createRoutesStub` with `hydrationData: { loaderData: { "works": data } }` and a matching route `id`, as in `tests/routes.series-hardcover.test.ts:131`.
  - `"status buttons mark the current status and rating and note show only with an entry"`:
    - With `set_status=read` and `set_rating=4`: the button `>Read<` has `aria-pressed="true"`, and `>Reading<` has `aria-pressed="false"`. The markup contains `aria-label="4 stars"` and `Add a note…`.
    - Without an entry: there's no `aria-pressed="true"`, no `aria-label="1 star"` and no `Add a note…`, and it contains `Choose a status to add a rating or note.` That's the control.
  - `"excluded shows its own pressed button"`: with status `excluded`, `>Excluded<` has `aria-pressed="true"`. With status `read`, there's no `>Excluded<` button, the control being Read pressed.
  - `"credit line and gaps read from the data"`:
    - The work has creators `author Jim Butcher` and `editor Jim Butcher`, and a series link with a null position. The markup contains `by`, `Jim Butcher`, `edited by`, `#? set position` and `No year`.
    - A second work with a position and a year contains neither `#? set position` nor `No year` (control: it does contain `#2`).
  - `"edit sections are closed by default and a filter query opens its own section"`:
    - With no query: the Creators, Series and Details `<details>` have no `open` attribute. The Creators edit form (`name="role"`) is present inside the Creators `<details>`; that's the control proving the form exists.
    - With `?creatorQ=x`: Creators' `<details` has `open=""`, and Details' doesn't.
    - With `?seriesQ=x`: Series' has `open=""`.
  - `"links out show for a read book"`: with status `read`, the markup contains `>Wikipedia<`, `>Goodreads<`, `>Borrow<` and `>Buy<`. Borrow used to be hidden for read books.
  - `"maintenance renders only when opened from the menu"`:
    - No query: no `id="library-maintenance"`, while the ⋯ menu's `?manage=remove` link is present (control).
    - `?manage=remove`: the region is present, and the Remove `<details` is open.
- [ ] **Step 2: Run them.** Run `npx vitest run tests/work-page-render.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **`YourCopy`:**
    - Three `useFetcher({ key: "status" | "rating" | "notes" })` instances, each rendering a `fetcher.Form method="post"` with the hidden `intent`.
    - Optimistic display reads `fetcher.formData` when present.
    - `Saved` shows while `fetcher.state === "idle" && fetcher.data?.ok`, and clears on that field's next edit.
    - The note keeps its textarea open after a failed save, with the typed value.
    - Blur submits through `fetcher.submit` only when the value differs from the last saved value.
    - The hydration flag hides `Save note`, using a `useEffect`-set state.
  - **`EditSection`:** `<details open={defaultOpen || undefined}>` makes it uncontrolled after mount.
  - **Route:**
    - Move the existing creator, series and details forms unchanged into the three `EditSection` children, so their intents and field names are unchanged.
    - Read-view summaries:
      - Creators: one line per credit, `name — roles joined by ", "`.
      - Series: each series link, `#position` or the gap hint.
      - Details: `Title · type · year`.
    - "Editions & history" is plain read-only text.
    - Delete the old `Edit details` and status `Card`s, and the conditional borrow and buy block.
- [ ] **Step 4: Run the render tests and the suite.** Run `npx vitest run tests/work-page-render.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add app/components/YourCopy.tsx app/components/EditSection.tsx app/components/LibraryMaintenance.tsx app/routes/_app.works.$id.tsx tests/work-page-render.test.ts
git commit -m "feat: read-first book page with in-place status, rating and note"
```

### Task 4: Auto-save behaviour in the browser

**Files:**
- Test: `e2e/work-page.spec.ts` (new)
- Modify: `app/components/YourCopy.tsx` only if a test exposes a defect

**Interfaces:**
- Consumes: Task 3's page. The fixture book is "Dune Messiah", which core-loop imports. Reach it as `e2e/creators.spec.ts:46-48` does: `/?q=dune messiah`, then click it in the table.

- [ ] **Step 1: Write the e2e tests** at 1280×800, logged in with `e2e-password`.
  - `"status, rating and note save in place and survive a reload"`:
    - Record `page.url()`.
    - Click `Reading` and expect `role=status` "Saved".
    - Click `4 stars`, then click `Add a note…`, type `e2e note` and press Tab. Expect "Saved" for each.
    - The URL is unchanged, with no navigation.
    - After `page.reload()`, `Reading` has `aria-pressed=true`, `4 stars` is selected, and the note text `e2e note` is visible.
  - `"the last of two quick status clicks wins"`: click `Read`, then immediately `Want to read`, with no wait between. Wait for "Saved", reload, and expect `Want to read` pressed.
  - `"an unchanged note is not saved on blur"`:
    - Count POST requests to `/works/` with `page.on("request")`.
    - Open the note, Tab out with no change, wait 500ms, and expect 0 POSTs.
    - Then open it, type `x`, Tab out, wait for "Saved", and expect 1.
  - `"edit sections open on demand"`:
    - The `Add creator` button is hidden.
    - Clicking `Edit Creators` makes it visible.
    - Clicking `Edit Details` shows the `Title` input.
  - **Cleanup:** in `finally`, restore Dune Messiah's status with the "Read" button, clear the rating by clicking the pressed star, and clear the note (empty it and Tab out). Later specs share the database.
- [ ] **Step 2: Run them.** Run `caffeinate -ims npx playwright test e2e/work-page.spec.ts`. Expected: PASS. For a failure, fix `YourCopy` (not the test) under systematic debugging, then re-run.
- [ ] **Step 3: Mutation check for the blur rule.** Temporarily make the blur handler submit unconditionally, run the "unchanged note" test, and expect it to FAIL. Then revert.
- [ ] **Step 4: Commit**

```bash
git add e2e/work-page.spec.ts app/components/YourCopy.tsx
git commit -m "test: book page auto-save behaviour end to end"
```

### Task 5: Existing e2e, roadmap

**Files:**
- Modify: `e2e/library-maintenance.spec.ts`, `e2e/creators.spec.ts`, `e2e/series-pickers.spec.ts` (open the relevant Edit or ⋯ first; use the new status and rating controls)
- Modify: `ROADMAP.md`

- [ ] **Step 1: Run the full e2e suite.** Run `caffeinate -ims npm run e2e`. Expected: failures only in these three specs, where they drive the old always-visible forms.
- [ ] **Step 2: Update each failing spec to the new controls without weakening what it asserts.**
  - `library-maintenance.spec.ts`:
    - `saveStatus` becomes clicking the status button and waiting for that POST.
    - Rating 4 becomes clicking `4 stars`.
    - Remove and Merge are opened through `Book actions` → the link.
    - The final assertions check `Read` `aria-pressed=true` and `4 stars` selected, instead of the select and input values.
  - `creators.spec.ts`: click `Edit Creators` before the first `fill('input[name="name"]')` on the work page.
  - `series-pickers.spec.ts`: click `Edit Series` before filling `seriesQ`. The GET keeps it open (Review Focus 5).
- [ ] **Step 3: Run all suites.** Run `npm test && npm run typecheck && caffeinate -ims npm run e2e`. Expected: all pass.
- [ ] **Step 4: Visual check.**
  - Run the branch dev server on a scratch copy of the real database: `PORT=3100 DATABASE_PATH=<copy>`, with the e2e `SESSION_SECRET` and `APP_PASSWORD_HASH`, `FIXTURE_PROVIDERS=1`.
  - Open `/works/993` (Shadowed Souls) and a work with no entry, at 1440×900 and 412×900.
  - Compare against the mockup `book-page.html` option A.
- [ ] **Step 5: Roadmap.** In `ROADMAP.md`'s refresh item, note that slice 2 is done. Resolve the "information same weight as edit controls" and "links to more information" ideas from the 2026-11-21 user notes. Also resolve the ratings item's "better affordance than a bare 1-5 number input" clause (stars now). The rating sort it mentions stays open.
- [ ] **Step 6: Commit**

```bash
git add e2e/library-maintenance.spec.ts e2e/creators.spec.ts e2e/series-pickers.spec.ts ROADMAP.md
git commit -m "test: drive the new book page controls in existing specs; roadmap"
```
