# Batch Multi-Select Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the series page's "Add a book to this series" picker add several works at once, with the search term surviving the redirect.

**Architecture:** A new `addWorksToSeries` helper wraps the existing single-work insert in one transaction. A new `add_works` route intent validates the whole batch before writing anything. The picker's per-row `Add` buttons become checkboxes inside one POST form, with a small `useState` set driving only the live count and select-all.

**Tech Stack:** React Router 7 (SSR, framework mode), React 19, Drizzle ORM over better-sqlite3, Vitest for unit/route tests, Playwright for e2e, Tailwind for styling.

Spec: `docs/superpowers/specs/2026-07-31-batch-multi-select-design.md`

## Global Constraints

- **All-or-nothing.** A batch containing any invalid work id writes zero rows. Validate everything, then insert inside one `db.transaction`.
- **No positions.** Every work in a bulk add is linked with `position = null`, matching the current single-add path on this page.
- **Works without JavaScript.** Checkboxes are real `<input type="checkbox" name="workId">` inside the POST form. Client state drives only the count label and select-all. Never add `disabled` to the submit button — without hydration the count is always 0 and the button would be permanently dead.
- **Style.** Match the surrounding code: no comments on code you did not change, no type annotations beyond what the file already uses, `Button`/`Input`/`Select` components rather than raw elements, dark-mode classes on every colour.
- **Commands.** `npm test` (vitest), `npm run typecheck`, `npm run e2e` (playwright). Run from the worktree root.

---

### Task 1: `addWorksToSeries` helper

**Files:**
- Modify: `app/lib/series.server.ts` (add after `addWorkToSeries`, line 113)
- Test: `tests/series.test.ts`

**Interfaces:**
- Consumes: `addWorkToSeries(db, seriesId, workId, position?)` — already exists at `app/lib/series.server.ts:111`, already does `onConflictDoNothing`.
- Produces: `addWorksToSeries(db: Db, seriesId: number, workIds: number[]): void` — used by Task 2.

- [ ] **Step 1: Write the failing tests**

Add to `tests/series.test.ts`. Add `addWorksToSeries` to the existing import block from `../app/lib/series.server` (keep the list alphabetical — it goes immediately after `addWorkToSeries`).

```ts
test("addWorksToSeries links every work in one call", () => {
  const db = createTestDb();
  const { seriesId } = createSeries(db, { name: "Batch Series", mediaType: "book" });
  const ids = ["Alpha", "Beta", "Gamma"].map(
    (title) => db.insert(work).values({ title, mediaType: "book" }).returning().all()[0].id,
  );

  addWorksToSeries(db, seriesId, ids);

  const linked = db.select().from(seriesWork).where(eq(seriesWork.seriesId, seriesId)).all();
  expect(linked.map((r) => r.workId).sort()).toEqual([...ids].sort());
  expect(linked.every((r) => r.position === null)).toBe(true);
});

test("addWorksToSeries is a no-op for a work already in the series", () => {
  const db = createTestDb();
  const { seriesId } = createSeries(db, { name: "Rebatch Series", mediaType: "book" });
  const [w] = db.insert(work).values({ title: "Already Here", mediaType: "book" }).returning().all();
  addWorkToSeries(db, seriesId, w.id, 3);

  addWorksToSeries(db, seriesId, [w.id]);

  const linked = db.select().from(seriesWork).where(eq(seriesWork.seriesId, seriesId)).all();
  expect(linked).toHaveLength(1);
  expect(linked[0].position).toBe(3);
});

test("addWorksToSeries writes nothing when one id is not a real work", () => {
  const db = createTestDb();
  const { seriesId } = createSeries(db, { name: "Partial Series", mediaType: "book" });
  const [good] = db.insert(work).values({ title: "Real Book", mediaType: "book" }).returning().all();

  expect(() => addWorksToSeries(db, seriesId, [good.id, 999999])).toThrow();

  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, seriesId)).all()).toHaveLength(0);
});
```

The third test is the one that matters: it proves the transaction rolls the first insert back when a later one hits the `series_work.work_id` foreign key. The route validates ids before calling this, so in practice it should never fire — which is exactly why it needs a test.

- [ ] **Step 2: Run the tests to verify they fail**

```bash
npm test -- tests/series.test.ts
```

Expected: FAIL — `addWorksToSeries is not a function` (or a TypeScript/import error naming `addWorksToSeries`).

- [ ] **Step 3: Write the implementation**

In `app/lib/series.server.ts`, directly after `addWorkToSeries` (ends line 113):

```ts
export function addWorksToSeries(db: Db, seriesId: number, workIds: number[]): void {
  db.transaction(() => {
    for (const workId of workIds) addWorkToSeries(db, seriesId, workId);
  });
}
```

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npm test -- tests/series.test.ts
```

Expected: PASS, all tests in the file green.

If the third test fails because nothing threw, foreign keys are off for that connection — check `app/db/client.server.ts` for a `PRAGMA foreign_keys` line and report it rather than deleting the test.

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add app/lib/series.server.ts tests/series.test.ts
git commit -m "feat: add addWorksToSeries for transactional batch linking"
```

---

### Task 2: `add_works` route intent and search-preserving redirects

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` (imports line 1 and 15-18; action lines 75-102)
- Test: `tests/routes.series.test.ts`

**Interfaces:**
- Consumes: `addWorksToSeries(db, seriesId, workIds)` from Task 1.
- Produces: an `add_works` POST intent reading repeated `workId` fields plus optional `addAuthor` and `mergeQ` fields. Task 3 renders the form that submits it.

- [ ] **Step 1: Write the failing tests**

Add to `tests/routes.series.test.ts`. The file already imports `series`, `seriesWork` and `work` from `../app/db/schema`, `eq` from `drizzle-orm`, and defines the `authedRequest` helper — reuse them.

```ts
function batchSeriesFixture(name: string, titles: string[]) {
  const db = getDb();
  const [s] = db.insert(series).values({ name, mediaType: "book" }).returning().all();
  const ids = titles.map(
    (title) => db.insert(work).values({ title, mediaType: "book" }).returning().all()[0].id,
  );
  return { db, s, ids };
}

test("add_works links every selected work and keeps the search in the redirect", async () => {
  const { db, s, ids } = batchSeriesFixture("Batch Add Series", ["Batch One", "Batch Two"]);
  const form = new FormData();
  form.set("intent", "add_works");
  for (const id of ids) form.append("workId", String(id));
  form.set("addAuthor", "Kusaka");

  const { action } = await import("../app/routes/_app.series_.$id");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}?addAuthor=Kusaka`);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, s.id)).all()).toHaveLength(2);
});

test("add_works rejects a batch containing a different media type and writes nothing", async () => {
  const { db, s, ids } = batchSeriesFixture("Batch Mixed Series", ["Good Book"]);
  const [film] = db.insert(work).values({ title: "Batch Film", mediaType: "movie" }).returning().all();

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_works");
  form.append("workId", String(ids[0]));
  form.append("workId", String(film.id));
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    });
  } catch (e) { caught = e; }

  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, s.id)).all()).toHaveLength(0);
});

test("add_works 404s when one selected work does not exist", async () => {
  const { db, s, ids } = batchSeriesFixture("Batch Ghost Series", ["Extant Book"]);

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_works");
  form.append("workId", String(ids[0]));
  form.append("workId", "999999");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    });
  } catch (e) { caught = e; }

  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, s.id)).all()).toHaveLength(0);
});

test("add_works rejects a non-integer work id", async () => {
  const { s } = batchSeriesFixture("Batch Junk Series", []);

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_works");
  form.append("workId", "not-a-number");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    });
  } catch (e) { caught = e; }

  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("add_works with nothing selected redirects back without changing anything", async () => {
  const { db, s } = batchSeriesFixture("Batch Empty Series", []);

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_works");
  form.set("addAuthor", "Lemire");
  form.set("mergeQ", "Descender");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}?addAuthor=Lemire&mergeQ=Descender`);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, s.id)).all()).toHaveLength(0);
});

test("add_works 404s for an unknown series id", async () => {
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_works");
  form.append("workId", "1");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/999999", { method: "POST", body: form }),
      params: { id: "999999" },
    });
  } catch (e) { caught = e; }

  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("add_work keeps the search term in its redirect", async () => {
  const { s, ids } = batchSeriesFixture("Single Add Redirect Series", ["Single Book"]);

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_work");
  form.set("workId", String(ids[0]));
  form.set("addAuthor", "Scalzi");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}?addAuthor=Scalzi`);
});
```

Note the media-type test builds its `movie` work separately: the series is always created as `book`, so the mismatch is deliberate and one-sided.

- [ ] **Step 2: Run the tests to verify they fail**

```bash
npm test -- tests/routes.series.test.ts
```

Expected: FAIL. The `add_works` tests fail with a 400 "bad intent" (the action's final fallthrough), and `add_work keeps the search term` fails on the Location assertion — received `/series/<id>`, expected `/series/<id>?addAuthor=Scalzi`.

- [ ] **Step 3: Add the redirect helper**

In `app/routes/_app.series_.$id.tsx`, add above `export async function loader` (line 20):

```tsx
function backToSeries(seriesId: number, form: FormData): Response {
  const params = new URLSearchParams();
  const addAuthor = String(form.get("addAuthor") ?? "").trim();
  const mergeQ = String(form.get("mergeQ") ?? "").trim();
  if (addAuthor) params.set("addAuthor", addAuthor);
  if (mergeQ) params.set("mergeQ", mergeQ);
  const qs = params.toString();
  return redirect(`/series/${seriesId}${qs ? `?${qs}` : ""}`);
}
```

- [ ] **Step 4: Add the `add_works` branch and switch the existing branch to the helper**

Extend the drizzle import on line 1 to include `inArray`:

```tsx
import { and, eq, inArray, ne } from "drizzle-orm";
```

Add `addWorksToSeries` to the `../lib/series.server` import block (lines 15-18), keeping it alphabetical — immediately after `addWorkToSeries`.

Insert this branch immediately **before** the existing `if (intent === "remove_work" || ...)` block (line 75):

```tsx
  if (intent === "add_works") {
    const seriesId = Number(params.id);
    const db = getDb();
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    const workIds = form.getAll("workId").map((v) => Number(v));
    if (workIds.some((n) => !Number.isInteger(n) || n <= 0)) {
      throw new Response("bad work", { status: 400 });
    }
    if (!workIds.length) return backToSeries(seriesId, form);
    const targets = db.select().from(work).where(inArray(work.id, workIds)).all();
    if (targets.length !== new Set(workIds).size) {
      throw new Response("work not found", { status: 404 });
    }
    if (targets.some((t) => t.mediaType !== s.mediaType)) {
      throw new Response("work is a different media type to this series", { status: 400 });
    }
    addWorksToSeries(db, seriesId, workIds);
    return backToSeries(seriesId, form);
  }
```

Then replace the single redirect on line 101 — `return redirect(`/series/${seriesId}`);`, the shared exit of the `remove_work` / `add_work` / `set_position` branch — with:

```tsx
    return backToSeries(seriesId, form);
```

That branch is shared by three intents. Only the picker form (Task 3) submits `addAuthor`/`mergeQ`, so for `remove_work` and `set_position` the helper produces exactly the bare URL they return today — no behaviour change, and no reason to split the branch.

Leave the other `redirect` calls in the action alone: `follow`, `rename`, `undo_merge`, `delete_series` and `merge` all navigate somewhere the picker's search would be meaningless.

- [ ] **Step 5: Run the tests to verify they pass**

```bash
npm test -- tests/routes.series.test.ts
```

Expected: PASS, including the pre-existing `add_work`, `remove_work` and `set_position` tests — none of them assert a bare `Location`, so the helper must not have disturbed them. If one now fails on a Location assertion, read it before changing anything: it means that test does pin the bare URL and the helper needs to stay off that intent.

- [ ] **Step 6: Typecheck and commit**

```bash
npm run typecheck
git add app/routes/_app.series_.\$id.tsx tests/routes.series.test.ts
git commit -m "feat: add_works intent with all-or-nothing validation and search-preserving redirects"
```

---

### Task 3: Checkbox picker UI

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` (imports line 1-2; picker section lines 217-250)
- Modify: `e2e/series-pickers.spec.ts:51`
- Modify: `ROADMAP.md:39`

**Interfaces:**
- Consumes: the `add_works` intent from Task 2, and `p.addableWorks` from the loader — each entry is `{ id: number; title: string; firstPublicationYear: number | null; authorName: string | null }`.
- Produces: nothing consumed by later tasks.

- [ ] **Step 1: Add the client state**

Add the React import at the top of `app/routes/_app.series_.$id.tsx`:

```tsx
import { useState } from "react";
```

Inside `SeriesPage`, immediately after `const next = ...` (line 129):

```tsx
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const visibleIds = p.addableWorks.map((w) => w.id);
  const checkedCount = visibleIds.filter((id) => selected.has(id)).length;
  const allChecked = visibleIds.length > 0 && checkedCount === visibleIds.length;
  const toggle = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
```

`checkedCount` filters against `visibleIds` on purpose: a GET search or a completed add replaces the result list while the component stays mounted, so a stale id can linger in state. It can never be submitted (only rendered checkboxes are), but it would inflate the count.

- [ ] **Step 2: Replace the picker's result list**

Replace lines 227-242 — the whole `{p.addableWorks.length ? (<ul>…</ul>) : (` block, up to but not including the `<p className="text-xs …">` fallback — with:

```tsx
        {p.addableWorks.length ? (
          <Form method="post">
            <input type="hidden" name="intent" value="add_works" />
            {p.addAuthor ? <input type="hidden" name="addAuthor" value={p.addAuthor} /> : null}
            {p.mergeQ ? <input type="hidden" name="mergeQ" value={p.mergeQ} /> : null}
            <label className="mb-2 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
              <input
                type="checkbox"
                className="h-4 w-4 accent-orange-600"
                ref={(el) => { if (el) el.indeterminate = checkedCount > 0 && !allChecked; }}
                checked={allChecked}
                onChange={() => setSelected(allChecked ? new Set() : new Set(visibleIds))}
              />
              Select all
            </label>
            <ul className="space-y-2 text-sm">
              {p.addableWorks.map((w) => (
                <li key={w.id}>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox" name="workId" value={w.id}
                      className="h-4 w-4 accent-orange-600"
                      checked={selected.has(w.id)}
                      onChange={() => toggle(w.id)}
                      aria-label={`Select ${w.title}`}
                    />
                    <span>
                      {w.title}{w.authorName ? ` — ${w.authorName}` : ""}
                      {w.firstPublicationYear ? ` (${w.firstPublicationYear})` : ""}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <Button type="submit" variant="secondary" size="sm" className="mt-3">
              {checkedCount ? `Add ${checkedCount} selected` : "Add selected"}
            </Button>
          </Form>
        ) : (
```

The per-row `Add` button and its single-work `<Form>` are gone — that is the point of the change. Do **not** add `disabled` to the submit button: without hydration `checkedCount` is always 0 and the button would never work.

The inline ref callback re-runs on every render, which is what keeps `indeterminate` in sync without a `useEffect`.

- [ ] **Step 3: Check it in a browser**

```bash
npm run dev
```

Open a series, search the picker for an author with several books, and confirm: ticking rows updates the button label; "Select all" ticks everything and untickes everything; the box goes indeterminate with a partial selection; clicking Add links all ticked books **and leaves the search term and remaining results on screen**. Stop the dev server when done.

- [ ] **Step 4: Update the e2e spec**

`e2e/series-pickers.spec.ts:51` clicks the per-row `Add` button, which no longer exists. Replace that line:

```ts
  await candidate.getByRole("button", { name: "Add" }).click();
```

with:

```ts
  await candidate.getByRole("checkbox").check();
  await expect(page.getByRole("button", { name: "Add 1 selected" })).toBeVisible();
  await page.getByRole("button", { name: "Add 1 selected" }).click();
```

Then relax the URL wait on line 52 — the redirect now carries a query string:

```ts
  await page.waitForURL(/\/series\/\d+(\?|$)/);
```

And after line 53's `await expect(page.locator("ol")).toContainText("Dune");`, add the assertion this whole slice exists for:

```ts
  // The search survives the add, so the next book is one click away rather than one retype.
  await expect(page.locator('input[name="addAuthor"]')).toHaveValue("Herbert");
```

- [ ] **Step 5: Run the full test suite**

```bash
npm run typecheck && npm test
```

Expected: PASS.

```bash
npm run e2e -- series-pickers
```

Expected: PASS. If Playwright reports missing browsers, run `npx playwright install` first — a fresh worktree needs its own `npm ci` and browser download.

- [ ] **Step 6: Strike the backlog line**

In `ROADMAP.md`, delete line 39 in full:

```
- Batch/multi-select action for updating series membership (e.g. select several books at once and add them all to a series), to make cleaning up a series faster than one book at a time
```

Leave every other backlog line alone, including the author/creator line added directly above it.

- [ ] **Step 7: Commit**

```bash
git add app/routes/_app.series_.\$id.tsx e2e/series-pickers.spec.ts ROADMAP.md
git commit -m "feat: multi-select checkboxes in the series work picker"
```

---

## Verification

Before opening a PR, from the worktree root:

```bash
npm run typecheck && npm test && npm run e2e
```

All three must pass. Paste the actual output — do not summarise it as "tests pass".
