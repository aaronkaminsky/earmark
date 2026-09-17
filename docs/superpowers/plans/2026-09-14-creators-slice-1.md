# Creators Slice 1 — Reachable Creators Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make creators navigable — an index at `/creators`, a detail page at `/creators/:id` with rename and a guarded delete, and a nav link — so that later slices have somewhere to put per-work editing and merge, and author follows have somewhere to put a Follow button.

**Architecture:** A new `app/lib/creators.server.ts` mirroring `app/lib/series.server.ts`, plus two routes mirroring `/series` and `/series/:id`. No schema change: `creator`, `work_creator` and the `creator_fts_*` triggers already exist. Nothing in this slice writes `work_creator`.

**Tech Stack:** React Router 8 (file routes, loader/action), Drizzle ORM + better-sqlite3, Vitest, Playwright, Tailwind 4.

**Spec:** `docs/superpowers/specs/2026-09-12-creators-first-class-design.md` (amended 2026-09-14)

## Global Constraints

- **Slice 1 only.** This plan builds `listAllCreators`, `creatorDetail`, `renameCreator`, `deleteCreator`, the two routes and the nav link. It does **not** build `creatorsNotOnWork`, `addCreatorToWork`, `removeCreatorFromWork`, `setWorkCreatorRole` or `mergeCreators`; it does not touch `app/routes/_app.works.$id.tsx`; and it does not relax the `role = 'author'` filters. Those are slices 2 and 3.
- **No migration.** `creator` (unique index on `name`), `work_creator` (with `role` in its primary key) and the FTS triggers `creator_fts_ai`/`au`/`ad` all exist (`drizzle/0001_fts.sql:16-28`).
- **`deleteCreator` refuses a creator that has any works** — 400. The UI hides the button; the action guards independently.
- **`renameCreator` refuses a name another creator already uses** rather than silently merging, so a 40-work operation cannot happen as a side effect of a typo fix.
- Route errors follow the existing `throw new Response(..., { status })` style.
- Commit messages use the repo's lowercase conventional style (`feat:`, `test:`). No Co-Authored-By or session trailers.
- Run `npm run typecheck` before every commit.
- **Do not run the e2e suite in a subagent.** It has taken ~15 minutes in this environment while the agent watchdog kills at 600s. Implementers run unit tests only; the controller runs e2e.

## Two decisions this plan makes, which the spec left open

**1. "Works grouped by series" is delivered as an ordering, not as nested groups.** A work can belong to several series or none, so true nesting would either duplicate works across groups or need an "ungrouped" bucket. `creatorDetail` instead returns one row per `work_creator` link carrying a `seriesNames` string, ordered by series name then title, which reads as grouped without inventing a data shape. If a reviewer thinks nested groups are required, that is a finding worth raising.

**2. The rename-collision error must not promise merge.** The spec's wording points the user at merge ("the correct path is merge, and the error says so"), but merge does not exist until slice 3. Until then the error names the conflict without promising a feature the user cannot reach. Slice 3 should reword it.

---

### Task 1: `listAllCreators`

**Files:**
- Create: `app/lib/creators.server.ts`
- Test: `tests/creators.server.test.ts` (new)

**Interfaces:**
- Consumes: nothing.
- Produces:

```ts
export function listAllCreators(
  db: Db,
  opts: { q?: string; works?: "any" | "none"; sort?: "name" | "workCount"; dir?: "asc" | "desc" } = {},
): { id: number; name: string; workCount: number }[];
```

- [ ] **Step 1: Write the failing test**

Create `tests/creators.server.test.ts`:

```ts
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, work, workCreator } from "../app/db/schema";
import { listAllCreators } from "../app/lib/creators.server";

function seed(db: ReturnType<typeof createTestDb>) {
  const [mignola] = db.insert(creator).values({ name: "Mike Mignola" }).returning().all();
  const [brust] = db.insert(creator).values({ name: "Steven Brust" }).returning().all();
  const [orphan] = db.insert(creator).values({ name: "Zed Nobody" }).returning().all();
  const [w1] = db.insert(work).values({ title: "Hellboy" }).returning().all();
  const [w2] = db.insert(work).values({ title: "Jhereg" }).returning().all();
  const [w3] = db.insert(work).values({ title: "Yendi" }).returning().all();
  db.insert(workCreator).values({ workId: w1.id, creatorId: mignola.id }).run();
  db.insert(workCreator).values({ workId: w2.id, creatorId: brust.id }).run();
  db.insert(workCreator).values({ workId: w3.id, creatorId: brust.id }).run();
  return { mignola, brust, orphan };
}

test("listAllCreators counts works and includes creators with none", () => {
  const db = createTestDb();
  const { orphan } = seed(db);
  const rows = listAllCreators(db);
  expect(rows.map((r) => [r.name, r.workCount])).toEqual([
    ["Mike Mignola", 1], ["Steven Brust", 2], ["Zed Nobody", 0],
  ]);
  expect(rows.find((r) => r.id === orphan.id)?.workCount).toBe(0);
});

test("listAllCreators filters by name, escaping LIKE wildcards", () => {
  const db = createTestDb();
  seed(db);
  db.insert(creator).values({ name: "100% Cotton" }).run();
  expect(listAllCreators(db, { q: "brust" }).map((r) => r.name)).toEqual(["Steven Brust"]);
  // A bare % must not match every row — see likeContains in series.server.ts.
  expect(listAllCreators(db, { q: "%" }).map((r) => r.name)).toEqual(["100% Cotton"]);
});

test("listAllCreators can show only creators with no works", () => {
  const db = createTestDb();
  seed(db);
  expect(listAllCreators(db, { works: "none" }).map((r) => r.name)).toEqual(["Zed Nobody"]);
});

test("listAllCreators sorts by work count descending", () => {
  const db = createTestDb();
  seed(db);
  expect(listAllCreators(db, { sort: "workCount", dir: "desc" }).map((r) => r.name))
    .toEqual(["Steven Brust", "Mike Mignola", "Zed Nobody"]);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/creators.server.test.ts`
Expected: FAIL — `Cannot find module '../app/lib/creators.server'`.

- [ ] **Step 3: Implement**

Create `app/lib/creators.server.ts`:

```ts
import type { Db } from "../db/client.server";

// SQLite LIKE treats % and _ as wildcards, so an unescaped user term like "%" matches
// every row. Pair with `LIKE ? ESCAPE '\'`. Mirrors likeContains in series.server.ts.
function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

export function listAllCreators(
  db: Db,
  opts: { q?: string; works?: "any" | "none"; sort?: "name" | "workCount"; dir?: "asc" | "desc" } = {},
): { id: number; name: string; workCount: number }[] {
  const params: unknown[] = [];
  let qFilter = "";
  if (opts.q?.trim()) {
    qFilter = `AND c.name LIKE ? ESCAPE '\\'`;
    params.push(likeContains(opts.q.trim()));
  }
  const havingNone = opts.works === "none" ? "HAVING workCount = 0" : "";
  const sortCol = opts.sort === "workCount" ? "workCount" : "c.name COLLATE NOCASE";
  const dir = opts.dir === "desc" ? "DESC" : "ASC";
  return db.$client.prepare(
    `SELECT c.id, c.name, count(wc.work_id) workCount
     FROM creator c
     LEFT JOIN work_creator wc ON wc.creator_id = c.id
     WHERE 1=1 ${qFilter}
     GROUP BY c.id
     ${havingNone}
     ORDER BY ${sortCol} ${dir}, c.name COLLATE NOCASE`,
  ).all(...params) as { id: number; name: string; workCount: number }[];
}
```

The `likeContains` duplication is deliberate: `series.server.ts`'s copy is module-private, and this slice does not refactor that file. If a reviewer prefers it exported and shared, that is a reasonable finding — say so rather than reaching into `series.server.ts` unasked.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/creators.server.test.ts`
Expected: PASS ×4.

- [ ] **Step 5: Full suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: green. Baseline before this plan is 489 tests.

- [ ] **Step 6: Commit**

```bash
/usr/bin/git add app/lib/creators.server.ts tests/creators.server.test.ts
/usr/bin/git commit -m "feat: list creators with work counts"
```

---

### Task 2: `creatorDetail`, `renameCreator`, `deleteCreator`

**Files:**
- Modify: `app/lib/creators.server.ts`
- Test: `tests/creators.server.test.ts`

**Interfaces:**
- Consumes: `listAllCreators` from Task 1.
- Produces:

```ts
export type CreatorWork = {
  workId: number; title: string; mediaType: string; role: string; seriesNames: string | null;
};
export function creatorDetail(db: Db, id: number): { id: number; name: string; works: CreatorWork[] } | null;
export function renameCreator(db: Db, id: number, name: string): void;  // throws Error on empty / missing / collision
export function deleteCreator(db: Db, id: number): void;                // throws Error if the creator has works
```

The three mutators throw plain `Error`s with distinguishable messages; the route turns them into `Response`s. This matches `deleteSeries`, which throws and lets `_app.series_.$id.tsx` map it to a 404.

- [ ] **Step 1: Write the failing tests**

Append to `tests/creators.server.test.ts`, and extend the import to
`import { creatorDetail, deleteCreator, listAllCreators, renameCreator } from "../app/lib/creators.server";`
plus `import { series, seriesWork } from "../app/db/schema";`:

```ts
test("creatorDetail returns the creator with their works and series names", () => {
  const db = createTestDb();
  const { brust } = seed(db);
  const [s] = db.insert(series).values({ name: "Dragaera", mediaType: "book" }).returning().all();
  const jhereg = db.select().from(work).all().find((w) => w.title === "Jhereg")!;
  db.insert(seriesWork).values({ seriesId: s.id, workId: jhereg.id }).run();

  const detail = creatorDetail(db, brust.id)!;
  expect(detail.name).toBe("Steven Brust");
  expect(detail.works.map((w) => w.title)).toEqual(["Jhereg", "Yendi"]);
  expect(detail.works.find((w) => w.title === "Jhereg")?.seriesNames).toBe("Dragaera");
  expect(detail.works.find((w) => w.title === "Yendi")?.seriesNames).toBeNull();
  expect(detail.works[0].role).toBe("author");
});

test("creatorDetail returns null for an unknown id", () => {
  const db = createTestDb();
  expect(creatorDetail(db, 999999)).toBeNull();
});

test("renameCreator renames, and refuses a name another creator already uses", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);
  renameCreator(db, mignola.id, "  Michael   Mignola  ");
  expect(creatorDetail(db, mignola.id)?.name).toBe("Michael Mignola");

  expect(() => renameCreator(db, brust.id, "michael mignola")).toThrow(/already/i);
  expect(() => renameCreator(db, brust.id, "   ")).toThrow(/name/i);
  expect(() => renameCreator(db, 999999, "Nobody")).toThrow(/not found/i);
  expect(creatorDetail(db, brust.id)?.name).toBe("Steven Brust");
});

test("renameCreator allows a creator to keep its own name with different spacing", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  renameCreator(db, mignola.id, "Mike  Mignola");
  expect(creatorDetail(db, mignola.id)?.name).toBe("Mike Mignola");
});

test("deleteCreator removes a creator with no works and refuses one with works", () => {
  const db = createTestDb();
  const { brust, orphan } = seed(db);
  deleteCreator(db, orphan.id);
  expect(creatorDetail(db, orphan.id)).toBeNull();

  expect(() => deleteCreator(db, brust.id)).toThrow(/works/i);
  expect(creatorDetail(db, brust.id)).not.toBeNull();
  expect(() => deleteCreator(db, 999999)).toThrow(/not found/i);
});
```

Note the third test's collision check is **case-insensitive and whitespace-collapsed**, which is stricter than the database's `uniqueIndex("creator_name")` (an exact match). That is deliberate: it is the same comparison slice 2's find-or-create will use, so the two cannot disagree about whether two names are "the same person".

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/creators.server.test.ts`
Expected: FAIL — `creatorDetail is not a function` (and the same for the other two).

- [ ] **Step 3: Implement**

Add these two lines to the **import block at the top** of `app/lib/creators.server.ts` (not mid-file), then append the rest below `listAllCreators`:

```ts
import { eq, ne } from "drizzle-orm";
import { creator, workCreator } from "../db/schema";
```

```ts

/**
 * How two creator names are compared for "is this the same person": trimmed, internal
 * whitespace collapsed, case-insensitive. Deliberately NOT normalizeSeriesName, which also
 * strips punctuation and a leading article — punctuation matters in names, and stripping it
 * would relate "Romita, John" to "John Romita" only by accident.
 */
function sameName(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  return norm(a) === norm(b);
}

export type CreatorWork = {
  workId: number; title: string; mediaType: string; role: string; seriesNames: string | null;
};

export function creatorDetail(
  db: Db, id: number,
): { id: number; name: string; works: CreatorWork[] } | null {
  const [row] = db.select().from(creator).where(eq(creator.id, id)).all();
  if (!row) return null;
  const works = db.$client.prepare(
    `SELECT w.id workId, w.title, w.media_type mediaType, wc.role,
            (SELECT group_concat(s.name, ' · ')
             FROM series_work sw JOIN series s ON s.id = sw.series_id
             WHERE sw.work_id = w.id) seriesNames
     FROM work_creator wc
     JOIN work w ON w.id = wc.work_id
     WHERE wc.creator_id = ?
     ORDER BY seriesNames IS NULL, seriesNames COLLATE NOCASE, w.title COLLATE NOCASE`,
  ).all(id) as CreatorWork[];
  return { id: row.id, name: row.name, works };
}

export function renameCreator(db: Db, id: number, name: string): void {
  const next = name.trim().replace(/\s+/g, " ");
  if (!next) throw new Error("a creator needs a name");
  const [row] = db.select().from(creator).where(eq(creator.id, id)).all();
  if (!row) throw new Error("creator not found");
  const collision = db.select().from(creator).where(ne(creator.id, id)).all()
    .find((c) => sameName(c.name, next));
  if (collision) throw new Error(`another creator already uses the name "${collision.name}"`);
  db.update(creator).set({ name: next, updatedAt: new Date().toISOString() })
    .where(eq(creator.id, id)).run();
}

export function deleteCreator(db: Db, id: number): void {
  const [row] = db.select().from(creator).where(eq(creator.id, id)).all();
  if (!row) throw new Error("creator not found");
  const links = db.select().from(workCreator).where(eq(workCreator.creatorId, id)).all();
  if (links.length) throw new Error("this creator still has works");
  db.delete(creator).where(eq(creator.id, id)).run();
}
```

The collision check scans all creators in JS rather than in SQL. At 682 creators that is fine, and it keeps `sameName` as the single definition of name equality that slice 2's find-or-create will reuse. Do not replace it with a SQL `lower()` comparison, which would diverge on the whitespace-collapse rule.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/creators.server.test.ts`
Expected: PASS, all tests in the file.

- [ ] **Step 5: Full suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: green.

- [ ] **Step 6: Commit**

```bash
/usr/bin/git add app/lib/creators.server.ts tests/creators.server.test.ts
/usr/bin/git commit -m "feat: read, rename and delete a creator"
```

---

### Task 3: `/creators` index route and the nav link

**Files:**
- Create: `app/routes/_app.creators.tsx`
- Modify: `app/components/AppShell.tsx:6-13`
- Test: `tests/routes.creators.test.ts` (new)

**Interfaces:**
- Consumes: `listAllCreators(db, { q, works, sort, dir })` from Task 1.
- Produces: the route `/creators`. Task 4 links to `/creators/:id` from its rows.

- [ ] **Step 1: Write the failing test**

Create `tests/routes.creators.test.ts`:

```ts
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { creator, work, workCreator } from "../app/db/schema";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

test("creators loader lists creators and honours q, works and sort", async () => {
  const db = getDb();
  const [a] = db.insert(creator).values({ name: "Alpha Author" }).returning().all();
  db.insert(creator).values({ name: "Beta Blank" }).run();
  const [w] = db.insert(work).values({ title: "Alpha Book" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: a.id }).run();

  const { loader } = await import("../app/routes/_app.creators");
  const all = await (loader as any)({ request: await authedRequest("http://x/creators") });
  expect(all.rows.map((r: any) => r.name)).toContain("Alpha Author");
  expect(all.rows.find((r: any) => r.name === "Alpha Author").workCount).toBe(1);

  const filtered = await (loader as any)({ request: await authedRequest("http://x/creators?q=beta") });
  expect(filtered.rows.map((r: any) => r.name)).toEqual(["Beta Blank"]);

  const none = await (loader as any)({ request: await authedRequest("http://x/creators?works=none") });
  expect(none.rows.map((r: any) => r.name)).toContain("Beta Blank");
  expect(none.rows.map((r: any) => r.name)).not.toContain("Alpha Author");
});

test("creators loader ignores a sort it does not offer", async () => {
  const { loader } = await import("../app/routes/_app.creators");
  const data = await (loader as any)({ request: await authedRequest("http://x/creators?sort=nonsense") });
  expect(Array.isArray(data.rows)).toBe(true);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/routes.creators.test.ts`
Expected: FAIL — cannot resolve `../app/routes/_app.creators`.

- [ ] **Step 3: Create the route**

Create `app/routes/_app.creators.tsx`:

```tsx
import { Users } from "lucide-react";
import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.creators";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { SortLink } from "../components/SortLink";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { listAllCreators } from "../lib/creators.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const sort = ["name", "workCount"].includes(sortParam ?? "")
    ? (sortParam as "name" | "workCount") : undefined;
  const dir = url.searchParams.get("dir") === "desc" ? "desc" : "asc";
  const works = url.searchParams.get("works") === "none" ? "none" : undefined;
  const rows = listAllCreators(getDb(), { q: url.searchParams.get("q") ?? undefined, works, sort, dir });
  return { rows };
}

export default function CreatorsList() {
  const { rows } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <PageHeader title="Creators" />
      <Form method="get" action="/creators" className="mb-6 flex flex-wrap gap-2">
        <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search creators" className="min-w-48 flex-1" />
        <Select name="works" defaultValue={sp.get("works") ?? ""} aria-label="Filter by works">
          <option value="">any</option>
          <option value="none">no works</option>
        </Select>
        <Button type="submit">Search</Button>
      </Form>
      <div className="overflow-x-auto rounded-xl bg-white shadow-card dark:bg-gray-900 dark:shadow-card-dark">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <th className="px-4 py-3"><SortLink col="name" label="Name" basePath="/creators" /></th>
              <th className="px-4 py-3"><SortLink col="workCount" label="Works" basePath="/creators" /></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                <td className="px-4 py-2">
                  <Link to={`/creators/${r.id}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.name}</Link>
                </td>
                <td className="px-4 py-2 tabular-nums">{r.workCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === 0 ? <EmptyState icon={Users} message="No creators found." className="mt-4" /> : null}
    </div>
  );
}
```

- [ ] **Step 4: Add the nav link**

In `app/components/AppShell.tsx`, add `Users` to the `lucide-react` import on line 2 and insert a link after Series in the `LINKS` array:

```ts
  { to: "/creators", label: "Creators", icon: Users, end: false },
```

This makes seven top-level nav links. The ROADMAP already carries an item about moving Import and Export into an overflow menu, gated on the UX/UI refresh brainstorm — do not act on it here.

- [ ] **Step 5: Run the tests**

Run: `npx vitest run tests/routes.creators.test.ts`
Expected: PASS ×2.

- [ ] **Step 6: Full suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: green. `react-router typegen` generates `./+types/_app.creators` from the file's existence, so typecheck is what proves the route is wired.

- [ ] **Step 7: Commit**

```bash
/usr/bin/git add app/routes/_app.creators.tsx app/components/AppShell.tsx tests/routes.creators.test.ts
/usr/bin/git commit -m "feat: add a creators index page"
```

---

### Task 4: `/creators/:id` detail route

**Files:**
- Create: `app/routes/_app.creators_.$id.tsx`
- Test: `tests/routes.creators-detail.test.ts` (new)

**Interfaces:**
- Consumes: `creatorDetail`, `renameCreator`, `deleteCreator` from Task 2.
- Produces: the route `/creators/:id`, with intents `rename` and `delete_creator`.

- [ ] **Step 1: Write the failing test**

Create `tests/routes.creators-detail.test.ts`:

```ts
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { creator, work, workCreator } from "../app/db/schema";
import { creatorDetail } from "../app/lib/creators.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

async function post(id: number, fields: Record<string, string>) {
  const { action } = await import("../app/routes/_app.creators_.$id");
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return (await (action as any)({
    request: await authedRequest(`http://x/creators/${id}`, { method: "POST", body: form }),
    params: { id: String(id) },
  })) as Response;
}

test("creator detail loader returns the creator and their works", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Detail Author" }).returning().all();
  const [w] = db.insert(work).values({ title: "Detail Book" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: c.id }).run();

  const { loader } = await import("../app/routes/_app.creators_.$id");
  const data = await (loader as any)({
    request: await authedRequest(`http://x/creators/${c.id}`), params: { id: String(c.id) },
  });
  expect(data.creator.name).toBe("Detail Author");
  expect(data.creator.works.map((x: any) => x.title)).toEqual(["Detail Book"]);
});

test("creator detail loader 404s on an unknown id", async () => {
  const { loader } = await import("../app/routes/_app.creators_.$id");
  let caught: any;
  try {
    await (loader as any)({ request: await authedRequest("http://x/creators/999999"), params: { id: "999999" } });
  } catch (e) { caught = e; }
  expect(caught.status).toBe(404);
});

test("rename updates the creator and rejects a collision with 400", async () => {
  const db = getDb();
  const [a] = db.insert(creator).values({ name: "Rename Me" }).returning().all();
  db.insert(creator).values({ name: "Taken Name" }).run();

  const ok = await post(a.id, { intent: "rename", name: "Renamed Fine" });
  expect(ok.status).toBe(302);
  expect(creatorDetail(db, a.id)?.name).toBe("Renamed Fine");

  let caught: any;
  try { await post(a.id, { intent: "rename", name: "taken name" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
  expect(creatorDetail(db, a.id)?.name).toBe("Renamed Fine");
});

test("delete_creator removes a creator with no works and refuses one with works", async () => {
  const db = getDb();
  const [empty] = db.insert(creator).values({ name: "Delete Me" }).returning().all();
  const [busy] = db.insert(creator).values({ name: "Busy Person" }).returning().all();
  const [w] = db.insert(work).values({ title: "Busy Book" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: busy.id }).run();

  const ok = await post(empty.id, { intent: "delete_creator" });
  expect(ok.status).toBe(302);
  expect(ok.headers.get("location")).toBe("/creators");
  expect(creatorDetail(db, empty.id)).toBeNull();

  let caught: any;
  try { await post(busy.id, { intent: "delete_creator" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
  expect(creatorDetail(db, busy.id)).not.toBeNull();
});

test("an unknown intent is a 400", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Intent Test" }).returning().all();
  let caught: any;
  try { await post(c.id, { intent: "nonsense" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/routes.creators-detail.test.ts`
Expected: FAIL — cannot resolve `../app/routes/_app.creators_.$id`.

- [ ] **Step 3: Create the route**

Create `app/routes/_app.creators_.$id.tsx`:

```tsx
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.creators_.$id";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { creatorDetail, deleteCreator, renameCreator } from "../lib/creators.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const detail = creatorDetail(getDb(), Number(params.id));
  if (!detail) throw new Response("creator not found", { status: 404 });
  return { creator: detail };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const id = Number(params.id);

  if (intent === "rename") {
    try {
      renameCreator(db, id, String(form.get("name") ?? ""));
    } catch (e) {
      const message = e instanceof Error ? e.message : "rename failed";
      throw new Response(message, { status: message === "creator not found" ? 404 : 400 });
    }
    return redirect(`/creators/${id}`);
  }

  if (intent === "delete_creator") {
    try {
      deleteCreator(db, id);
    } catch (e) {
      const message = e instanceof Error ? e.message : "delete failed";
      throw new Response(message, { status: message === "creator not found" ? 404 : 400 });
    }
    return redirect("/creators");
  }

  throw new Response("bad intent", { status: 400 });
}

export default function CreatorPage() {
  const { creator } = useLoaderData<typeof loader>();
  return (
    <div>
      <PageHeader title={creator.name} />

      <div className="mb-6 flex flex-wrap gap-3">
        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="rename" />
          <Input name="name" defaultValue={creator.name} aria-label="Creator name" />
          <Button type="submit" variant="secondary">Rename</Button>
        </Form>

        {creator.works.length === 0 ? (
          <Form
            method="post"
            onSubmit={(e) => { if (!confirm(`Delete ${creator.name}?`)) e.preventDefault(); }}
          >
            <input type="hidden" name="intent" value="delete_creator" />
            <Button type="submit" variant="secondary">Delete creator</Button>
          </Form>
        ) : null}
      </div>

      <Card>
        <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
          Works ({creator.works.length})
        </h2>
        {creator.works.length ? (
          <ul className="space-y-1.5 text-sm">
            {creator.works.map((w) => (
              <li key={`${w.workId}-${w.role}`}>
                <Link to={`/works/${w.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link>
                {w.seriesNames ? <span className="text-gray-500 dark:text-gray-400"> · {w.seriesNames}</span> : null}
                {w.role !== "author" ? <span className="text-gray-500 dark:text-gray-400"> · {w.role}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            No works. This creator can be deleted.
          </p>
        )}
      </Card>
    </div>
  );
}
```

The `confirm()` on delete mirrors `_app.series_.$id.tsx`'s delete guard — the action guards independently, so a client without JS still cannot delete a creator that has works.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/routes.creators-detail.test.ts`
Expected: PASS ×5.

- [ ] **Step 5: Full suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: green.

- [ ] **Step 6: Commit**

```bash
/usr/bin/git add app/routes/_app.creators_.\$id.tsx tests/routes.creators-detail.test.ts
/usr/bin/git commit -m "feat: add a creator detail page with rename and delete"
```

---

### Task 5: e2e coverage

**Files:**
- Create: `e2e/creators.spec.ts`

**Interfaces:**
- Consumes: both routes and the nav link.
- Produces: nothing.

**Do not run the e2e suite yourself** — it takes ~15 minutes in this environment and the watchdog will kill you. Write the spec, run `npm run typecheck`, commit, and report. The controller runs e2e and will send you the result.

- [ ] **Step 1: Write the spec**

Create `e2e/creators.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("browse creators, open one, rename it", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // Earlier specs import Dune, so Frank Herbert exists by the time this runs. The suite
  // shares one database and runs with workers: 1, so specs depend on earlier specs' data.
  await page.click("nav >> text=Creators");
  await page.waitForURL(/\/creators/);
  await page.fill('input[name="q"]', "Herbert");
  await page.click("button:has-text('Search')");

  const row = page.getByRole("link", { name: "Frank Herbert", exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await page.waitForURL(/\/creators\/\d+/);

  await expect(page.getByRole("heading", { name: "Frank Herbert" })).toBeVisible();
  await expect(page.locator("text=Dune")).toBeVisible();

  await page.fill('input[name="name"]', "Frank Herbert Renamed");
  await page.click("button:has-text('Rename')");
  await expect(page.getByRole("heading", { name: "Frank Herbert Renamed" })).toBeVisible();

  // Rename back. This spec sorts SECOND (core-loop, creators, releases, …) and
  // e2e/releases.spec.ts depends on the creator being named "Frank Herbert" — the fixture
  // provider answers an author search only for that exact string. The suite shares one
  // database with workers: 1, so a rename left in place would break a later spec.
  await page.fill('input[name="name"]', "Frank Herbert");
  await page.click("button:has-text('Rename')");
  await expect(page.getByRole("heading", { name: "Frank Herbert", exact: true })).toBeVisible();
});
```

The rename-and-rename-back is load-bearing, not politeness. `creators.spec.ts` sorts **second**, before `releases.spec.ts`, which references "Frank Herbert" twice and relies on `app/providers/fixture.server.ts` matching that exact author string. Leaving the creator renamed would make the later spec import a *second* creator row under the original name and change what `seriesAuthors` returns. Do not remove the second rename as redundant.

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: clean.

- [ ] **Step 3: Commit**

```bash
/usr/bin/git add e2e/creators.spec.ts
/usr/bin/git commit -m "test: cover the creators pages end to end"
```

---

## Verification after merge

Slice 1 adds no migration and writes nothing except a creator's `name` (rename) and deletion of creators with no works. Against the real database it should show 682 creators, 14 works with no creator row still unreachable from this slice (slice 2 adds the attach UI), and both duplicate pairs visible and openable:

```bash
sqlite3 data/app.db "SELECT id, name FROM creator WHERE name LIKE '%Craig Thompson%' OR name LIKE '%日下秀憲%';"
# expect ids 179, 181, 8, 57 — the two pairs slice 3's merge will fix
```
