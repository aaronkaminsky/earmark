# Releases Collapse and Scroll Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On `/releases`, series/author groups start collapsed with Expand all / Collapse all, the open set survives leaving and returning in the same tab, and adding or dismissing a book no longer jumps the page to the top.

**Architecture:** All UI change is in `app/routes/_app.releases.tsx`: each group becomes a controlled `<details>`, the open set lives in the `Releases` component (mirrored to `sessionStorage`), and the two in-page forms get `preventScrollReset`. A new reserved fixture series gives the e2e spec enough rows to scroll.

**Tech Stack:** React Router 8 (`<Form preventScrollReset>`, `<ScrollRestoration>` in `app/root.tsx`), React 19, Playwright.

**Spec:** No spec file — this is a bounded change; the design was approved in chat on 2026-10-22 and is restated here as Global Constraints.

## Global Constraints

- Groups render collapsed by default; native `<details>`/`<summary>` so the page works without JavaScript.
- Expand all / Collapse all are rendered only after hydration (they cannot work without JS).
- Open groups are kept in component state (so an add/dismiss on the page keeps its group open) and mirrored to `sessionStorage` key `releases:open-groups` as a JSON array of `followId`s. Every `sessionStorage` access is wrapped in try/catch; with storage unavailable the page still works and just forgets.
- During hydration the component must render exactly what the server rendered (all collapsed), then read storage in an effect. A component mounting *after* hydration (client-side Back navigation) reads storage during render, so `<ScrollRestoration>` restores against the already-expanded page.
- Ids of groups that no longer exist are dropped from what is written.
- `preventScrollReset` goes on the bulk-dismiss `<Form>` and the per-row add `<Form>` only. "Check for new releases" is unchanged.
- No loader/action changes. `tests/routes.releases.test.ts` must still pass untouched.
- Baseline: `npm test` 48 files / 621 tests; `npm run e2e` 12 tests. e2e takes ~20s; run it with `npm run e2e` (it builds and starts its own server on `data/e2e.db`).

---

### Task 1: Collapsible groups with Expand all / Collapse all, remembered per tab

**Files:**
- Modify: `app/routes/_app.releases.tsx`
- Modify: `app/providers/fixture.server.ts` (new reserved fixture series)
- Modify: `e2e/releases.spec.ts` (existing tests expand before acting)
- Create: `e2e/releases-groups.spec.ts`

**Interfaces:**
- Produces: `GroupBlock` props become `{ group: InboxGroup; open: boolean; onOpenChange: (open: boolean) => void }`. Each group is `<section><details>…</details></section>`; its `<summary>` holds the name link and a `<span>` reading `(N)`. Task 2 adds `preventScrollReset` to the two `<Form>`s inside `GroupBlock` and a scroll test that uses the "Shelf Saga" fixture and the "Expand all" button.

- [ ] **Step 1: Add the reserved fixture series** — in `app/providers/fixture.server.ts`, after `triageBooks`, add:

```ts
// Reserved for e2e/releases-groups.spec.ts: one book is imported and the other five arrive as
// candidates — enough rows to make a short viewport scroll, independent of other specs' data.
const shelfBooks: WorkCandidate[] = ["One", "Two", "Three", "Four", "Five", "Six"].map((n, i) => ({
  provider: "fixture", externalId: `F-SH${i + 1}`, title: `Shelf ${n}`, authors: ["Shelf Testauthor"],
  isbns: [], seriesName: "Shelf Saga", seriesPosition: i + 1,
}));
```

and in `searchWorks`, after the `Triage Testauthor` line:

```ts
      if (author === "Shelf Testauthor") return shelfBooks;
```

and after the `triageMatch` lines:

```ts
      const shelfMatch = shelfBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (shelfMatch) return [shelfMatch];
```

- [ ] **Step 2: Write the failing e2e spec** — create `e2e/releases-groups.spec.ts`:

```ts
import { expect, test, type Page } from "@playwright/test";

const shelfJsonl = '{"title":"Shelf One / Shelf Testauthor.","authors":["Testauthor, Shelf."],"isbns":[],"series":["Shelf Saga ; bk. 1."]}';

async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}

const shelfGroup = (page: Page) =>
  page.locator("section").filter({ has: page.getByRole("link", { name: "Shelf Saga", exact: true }) });
// Clicking the summary's count, not its link: the link navigates instead of toggling.
const toggleShelf = (page: Page) => shelfGroup(page).locator("summary").getByText(/^\(\d+\)$/).click();

// Serial: the first test imports and follows Shelf Saga; the later ones triage its remaining rows.
test.describe.serial("releases groups", () => {
  test("groups start collapsed; expand all, collapse all, and a group stays open after an add", async ({ page }) => {
    await login(page);
    await page.goto("/import");
    await page.fill('textarea[name="jsonl"]', shelfJsonl);
    await page.click("text=Stage import");
    await page.waitForURL(/\/import\/\d+/);
    const batchId = page.url().match(/\/import\/(\d+)/)![1];
    await page.goBack();
    await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) })
      .getByRole("button", { name: "Process" }).click();
    await page.waitForURL(/\/import\/\d+/);

    await page.goto("/?q=shelf");
    await page.click("table >> text=Shelf Saga");
    await page.click("button:has-text('Follow')");
    await expect(page.locator("button:has-text('Archive')")).toBeVisible();

    await page.goto("/releases");
    await page.click("button:has-text('Check for new releases')");

    const rows = shelfGroup(page).locator("li");
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toBeHidden();

    await page.getByRole("button", { name: "Expand all" }).click();
    await expect(rows.first()).toBeVisible();
    await page.getByRole("button", { name: "Collapse all" }).click();
    await expect(rows.first()).toBeHidden();

    await toggleShelf(page);
    await expect(rows.first()).toBeVisible();
    await shelfGroup(page).locator("li", { hasText: "Shelf Two" }).getByRole("button", { name: "Library only" }).click();
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toBeVisible();
  });

  test("an expanded group is still open after Other series… and Back", async ({ page }) => {
    await login(page);
    await page.goto("/releases");
    const rows = shelfGroup(page).locator("li");
    await expect(rows.first()).toBeHidden();
    await toggleShelf(page);
    await expect(rows.first()).toBeVisible();

    await shelfGroup(page).locator("li", { hasText: "Shelf Three" }).getByRole("button", { name: "Other series…" }).click();
    await page.waitForURL(/\/works\/\d+/);
    await page.goBack();
    await page.waitForURL(/\/releases$/);
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toBeVisible();
  });
});
```

- [ ] **Step 3: Run to verify failure**

Run: `npm run e2e -- e2e/releases-groups.spec.ts`
Expected: FAIL — `rows.first()` is visible where `toBeHidden` is expected (groups are not collapsible yet). If it instead fails earlier (import/follow), fix the setup before going on.

- [ ] **Step 4: Implement** — in `app/routes/_app.releases.tsx`:

Change the react import to `import { useEffect, useState } from "react";`.

Add after the `InboxGroup` type:

```ts
const OPEN_KEY = "releases:open-groups";

// False until the first client render has hydrated. A Releases mounting during hydration must
// render exactly what the server did (all collapsed), so it reads storage in an effect; one
// mounting later -- a client-side Back to this page -- reads it during render, so that
// <ScrollRestoration> restores against a page whose groups are already open.
let hydrated = false;

function readOpen(): Set<number> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((n): n is number => Number.isInteger(n)) : []);
  } catch {
    return new Set();
  }
}

function writeOpen(ids: number[]) {
  try {
    sessionStorage.setItem(OPEN_KEY, JSON.stringify(ids));
  } catch {
    // Storage unavailable: the page still works, it just forgets which groups were open.
  }
}
```

Change `GroupBlock`'s signature to:

```tsx
function GroupBlock({ group, open, onOpenChange }: {
  group: InboxGroup; open: boolean; onOpenChange: (open: boolean) => void;
}) {
```

Replace its returned JSX's opening, from `<section className="mb-6">` through the closing `</h2>`, with:

```tsx
    <section className="mb-6">
      <details open={open} onToggle={(e) => onOpenChange(e.currentTarget.open)}>
        <summary className="mb-2 cursor-pointer text-sm font-semibold text-gray-900 dark:text-gray-100">
          <h2 className="inline">
            <Link
              to={group.targetType === "creator" ? `/creators/${group.targetId}` : `/series/${group.targetId}`}
              className="hover:text-orange-600 dark:hover:text-orange-400"
            >
              {group.targetName}
            </Link>{" "}
            <span className="font-normal text-gray-500 dark:text-gray-400">({group.rows.length})</span>
          </h2>
        </summary>
```

and its closing `</section>` with:

```tsx
      </details>
    </section>
```

(The `<Form id={bulkId}>` bar and the `<ul>` stay unchanged, now inside `<details>`. Re-indent them one level.)

In `Releases`, after the `useLoaderData` line, add:

```tsx
  const groupIds = groups.map((g) => g.followId);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => (hydrated ? readOpen() : new Set()));
  const [scripted, setScripted] = useState(hydrated);
  useEffect(() => {
    if (hydrated) return;
    hydrated = true;
    setOpen(readOpen());
    setScripted(true);
  }, []);
  useEffect(() => {
    if (scripted) writeOpen([...open].filter((id) => groupIds.includes(id)));
  }, [open, scripted, groupIds.join(",")]);
  const setGroupOpen = (id: number, isOpen: boolean) => setOpen((prev) => {
    if (prev.has(id) === isOpen) return prev;
    const next = new Set(prev);
    if (isOpen) next.add(id);
    else next.delete(id);
    return next;
  });
```

Replace `{groups.map((g) => <GroupBlock key={g.followId} group={g} />)}` with:

```tsx
      {scripted && groups.length > 0 ? (
        <div className="mb-3 flex gap-2">
          <Button
            type="button" variant="secondary" size="sm"
            disabled={groupIds.every((id) => open.has(id))}
            onClick={() => setOpen(new Set(groupIds))}
          >
            Expand all
          </Button>
          <Button
            type="button" variant="secondary" size="sm"
            disabled={!groupIds.some((id) => open.has(id))}
            onClick={() => setOpen(new Set())}
          >
            Collapse all
          </Button>
        </div>
      ) : null}
      {groups.map((g) => (
        <GroupBlock
          key={g.followId} group={g}
          open={open.has(g.followId)} onOpenChange={(isOpen) => setGroupOpen(g.followId, isOpen)}
        />
      ))}
```

- [ ] **Step 5: Update the existing e2e spec for collapsed groups** — in `e2e/releases.spec.ts`, in both tests, immediately after `await page.click("button:has-text('Check for new releases')");` add:

```ts
  await page.getByRole("button", { name: "Expand all" }).click();
```

- [ ] **Step 6: Run to verify pass**

Run: `npm run e2e -- e2e/releases-groups.spec.ts e2e/releases.spec.ts`, then the full `npm run e2e`.
Expected: all pass (14 tests in the full run). Then `npm test` (48 files / 621) and `npm run typecheck` (exit 0).

If `react-hooks/exhaustive-deps`-style lint is not configured (it is not — there is no eslint in this repo), the `groupIds.join(",")` dependency is deliberate: it re-runs the write when the set of groups changes without depending on a new array identity every render.

- [ ] **Step 7: Commit**

```bash
git add app/routes/_app.releases.tsx app/providers/fixture.server.ts e2e/releases.spec.ts e2e/releases-groups.spec.ts
git commit -m "feat: collapsible release groups, remembered for the tab"
```

---

### Task 2: Keep the scroll position after adding or dismissing

**Files:**
- Modify: `app/routes/_app.releases.tsx` (two `<Form>`s in `GroupBlock`)
- Modify: `e2e/releases-groups.spec.ts` (append one test inside the `describe.serial` block)

**Interfaces:**
- Consumes: Task 1's `GroupBlock` markup, the "Shelf Saga" fixture (3 rows left after Task 1's tests), the "Expand all" button.

- [ ] **Step 1: Write the failing test** — append inside `test.describe.serial("releases groups", …)`, after the last test:

```ts
  test("adding a book further down the page keeps the scroll position", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 400 });
    await login(page);
    await page.goto("/releases");
    await page.getByRole("button", { name: "Expand all" }).click();

    const rows = shelfGroup(page).locator("li");
    await expect(rows).toHaveCount(3);
    const last = rows.last();
    await last.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);

    await last.getByRole("button", { name: "Library only" }).click();
    await expect(rows).toHaveCount(2);
    // Not "equal": the page is one row shorter, so the browser may clamp the offset. The bug
    // being fixed is a jump to 0.
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  });
```

- [ ] **Step 2: Run to verify failure**

Run: `npm run e2e -- e2e/releases-groups.spec.ts`
Expected: the new test FAILS on the final assertion (scrollY is 0 after the redirect). If `before` is 0, the page is not tall enough at this viewport — lower the height to 300 and re-run before changing app code.

- [ ] **Step 3: Implement** — in `GroupBlock`, add `preventScrollReset` to both forms:

```tsx
        <Form method="post" id={bulkId} preventScrollReset className="mb-2 flex flex-wrap items-center gap-3">
```

```tsx
                <Form method="post" preventScrollReset className="flex flex-wrap items-center gap-2">
```

- [ ] **Step 4: Run to verify pass**

Run: `npm run e2e` (expect 15 tests passing), `npm test` (48 / 621), `npm run typecheck` (exit 0).

- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.releases.tsx e2e/releases-groups.spec.ts
git commit -m "fix: keep the scroll position after adding or dismissing a release"
```

---

### Task 3: Strike the two ROADMAP lines

**Files:**
- Modify: `ROADMAP.md` — the two lines starting `- after adding a book to a series from the Releases page` and `- the Releases page should allow accordian`.

- [ ] **Step 1: Replace both lines with one resolved entry:**

```markdown
- **(Resolved 2026-10-22) The Releases page keeps your place.** Adding or dismissing a book no longer jumps to the top: both in-page forms on `/releases` use `preventScrollReset`, since every action redirects back to the page and `<ScrollRestoration>` otherwise treats that as a fresh navigation. Groups are now native `<details>`, collapsed by default, with Expand all / Collapse all (shown only once JavaScript has loaded). The open set is kept in `sessionStorage` for the tab, so "Other series…" and Back returns you to the same groups and the same scroll position. A full reload shows them collapsed for a moment, because storage is read only after hydration.
```

- [ ] **Step 2: Commit**

```bash
git add ROADMAP.md
git commit -m "docs: strike the two Releases-page backlog lines"
```
