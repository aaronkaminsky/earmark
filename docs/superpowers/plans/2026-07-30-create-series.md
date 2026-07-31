# Create a Series Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user create a series by naming it and ticking which of their own books belong to it, found by searching their library by author.

**Architecture:** Two new pure functions in `app/lib/series.server.ts` (`createSeries`, `worksByAuthorSearch`) plus one new route `app/routes/_app.series_.new.tsx`. The route holds two sibling HTML forms: a GET form that puts the series name, media type and author query into the URL, and a POST form that reads those three values back from the loader as hidden inputs and submits the ticked works. All filtering happens server-side in the loader, so every branch is testable by calling `loader`/`action` directly — this repo has no jsdom and no testing-library, and never renders components in tests.

**Tech Stack:** React Router 8 (flat file routes), Drizzle ORM over better-sqlite3, Vitest, Tailwind v4.

## Global Constraints

- **Never touch `data/app.db`.** The acceptance task (Task 6) works on a copy in the scratchpad and deletes it afterwards.
- **No jsdom, no testing-library, no component rendering in tests.** Route tests import the route module and call `loader`/`action` with a hand-built `Request`. This absence is deliberate — do not add these dependencies.
- **All SQL is parameterized.** Never string-interpolate a user value into SQL. Raw SQL goes through `db.$client.prepare(...).all(...)` with `?` placeholders, matching the rest of `series.server.ts`.
- **Media types are exactly `["book", "movie", "tv", "podcast"]`.** Declare this as a local `MEDIA_TYPES` const in the new route file, mirroring `app/routes/_app.works.$id.tsx:19`. Do not create a shared export — that refactor is not part of this work.
- **Duplicate detection uses `normalizeSeriesName`, not the raw unique index.** The `series` table's unique index is on raw `(name, media_type)`, but the whole app dedups on the normalized name (`app/lib/catalog.server.ts:73-75`, `mergeDuplicateSeries`). Use the normalized rule.
- **Positions are `real`, not integers.** `series_work.position` is a `real` column and the existing set-position action validates with `Number.isFinite` (`app/routes/_app.series_.$id.tsx:88`) so decimals like `1.5` work. *This deviates from the spec's phrase "non-integer … position → 400": follow the existing tested convention (`Number.isFinite` for positions, `Number.isInteger` for work ids) and flag the deviation at review.*
- **Tailwind classes come from the existing components** (`Button`, `Input`, `Select`, `Card`, `PageHeader`). Do not invent a new design language.
- Run the full suite with `npx vitest run`; a single file with `npx vitest run tests/<file>`.

---

## File Structure

| File | Responsibility |
|---|---|
| `app/lib/series.server.ts` (modify) | Add `createSeries` and `worksByAuthorSearch`. Pure data functions, no HTTP. |
| `app/routes/_app.series_.new.tsx` (create) | Loader (parse URL → author search → position prefill), action (validate → transaction → redirect or inline error), and the two-form UI. |
| `app/routes/_app.series.tsx` (modify) | "New series" entry point beside the existing search form. |
| `app/routes/_app.add.tsx` (modify) | Second entry point, a link across to `/series/new`. |
| `tests/series.test.ts` (modify) | Unit tests for the two new lib functions. |
| `tests/routes.series-new.test.ts` (create) | Loader, action, and route-precedence tests for the new route. |

The route filename `_app.series_.new.tsx` matters: the trailing underscore on `series_` opts the route out of nesting under `_app.series.tsx` (the series list), exactly like the existing `_app.series_.$id.tsx`. `_app.series.tsx` renders no `<Outlet />`, so a nested route would render nothing.

---

## Task 1: `createSeries`

**Files:**
- Modify: `app/lib/series.server.ts` (add function at end of file)
- Test: `tests/series.test.ts` (append tests at end of file)

**Interfaces:**
- Consumes: `normalizeSeriesName` from `app/lib/normalize.ts` (already imported at `series.server.ts:4`), the `series` table from `app/db/schema.ts` (already imported).
- Produces: `createSeries(db: Db, { name, mediaType }: { name: string; mediaType: "book" | "movie" | "tv" | "podcast" }): { seriesId: number; created: boolean }` — used by Task 4.

**Context you need:** `ingestCandidate` already contains this exact dedup rule inline at `app/lib/catalog.server.ts:71-85`. `createSeries` is that rule extracted as a named, reusable function. It returns `{ seriesId, created }` rather than throwing, so the route can re-render with a fixable error message. `created: false` means a series matching the normalized name already existed and `seriesId` points at it — **nothing was inserted**.

Note `createSeries` deliberately does **not** open its own transaction: Task 4's action wraps it in one, and nesting `db.transaction` calls is not something this codebase does anywhere.

- [ ] **Step 1: Write the failing tests**

Append to `tests/series.test.ts`:

```ts
test("createSeries inserts a new series and reports created", () => {
  const db = createTestDb();
  const { seriesId, created } = createSeries(db, { name: "Dungeon Crawler Carl", mediaType: "book" });
  expect(created).toBe(true);
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  expect(s.name).toBe("Dungeon Crawler Carl");
  expect(s.mediaType).toBe("book");
});

test("createSeries reuses an existing series matching on the normalized name", () => {
  const db = createTestDb();
  const first = createSeries(db, { name: "Dungeon Crawler Carl", mediaType: "book" });
  const second = createSeries(db, { name: "The Dungeon Crawler Carl!", mediaType: "book" });
  expect(second.created).toBe(false);
  expect(second.seriesId).toBe(first.seriesId);
  expect(db.select().from(series).all()).toHaveLength(1);
});

test("createSeries keeps the same name under a different media type distinct", () => {
  const db = createTestDb();
  const book = createSeries(db, { name: "Dungeon Crawler Carl", mediaType: "book" });
  const tv = createSeries(db, { name: "Dungeon Crawler Carl", mediaType: "tv" });
  expect(tv.created).toBe(true);
  expect(tv.seriesId).not.toBe(book.seriesId);
});
```

Add `createSeries` to the existing import block at the top of `tests/series.test.ts` (it is an alphabetised list starting `addWorkToSeries,` at line 8) — insert it between `addWorkToSeries,` and `deleteSeries,`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — `createSeries is not a function` / import error on `createSeries`.

- [ ] **Step 3: Write the implementation**

Append to `app/lib/series.server.ts`:

```ts
export function createSeries(
  db: Db,
  { name, mediaType }: { name: string; mediaType: "book" | "movie" | "tv" | "podcast" },
): { seriesId: number; created: boolean } {
  const wanted = normalizeSeriesName(name);
  const match = db.select().from(series).all()
    .find((s) => s.mediaType === mediaType && normalizeSeriesName(s.name) === wanted);
  if (match) return { seriesId: match.id, created: false };
  const [s] = db.insert(series).values({ name, mediaType }).returning().all();
  return { seriesId: s.id, created: true };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/series.test.ts`
Expected: PASS, all tests in the file green.

- [ ] **Step 5: Commit**

```bash
git add app/lib/series.server.ts tests/series.test.ts
git commit -m "feat: add createSeries with normalized-name dedup"
```

---

## Task 2: `worksByAuthorSearch`

**Files:**
- Modify: `app/lib/series.server.ts` (add function at end of file)
- Test: `tests/series.test.ts` (append tests at end of file)

**Interfaces:**
- Consumes: the `work`, `work_creator`, `creator` tables (raw SQL — no Drizzle imports needed).
- Produces: `worksByAuthorSearch(db: Db, q: string, mediaType: string): { id: number; title: string; firstPublicationYear: number | null; authorName: string }[]` — used by Task 3's loader.

**Context you need:**

- The library has ~805 works and 678 authors, so this must never return everything: **an empty or whitespace-only query returns `[]`.** Landing on `/series/new` with nothing typed must render zero checkboxes, not 805.
- `ingestCandidate` writes `work_creator` rows with the default `role = 'author'` (`app/lib/catalog.server.ts:56-58`), so filtering on `wc.role = 'author'` is correct and excludes future non-author roles.
- SQLite's `LIKE` is case-insensitive for ASCII by default. `listAllSeries` (`series.server.ts:245`) already relies on this for the series search — same approach here, no `LOWER()` needed.
- A work can have several authors, so join + `GROUP BY w.id` to avoid duplicate rows. `MIN(c.name)` is safe as `authorName` because the `WHERE` clause has already restricted the joined creators to ones matching the query.
- **The `ORDER BY` is the position-prefill order**: `first_publication_year` ascending with NULLs last, then title. Task 3's loader turns this order into `1, 2, 3…`. The `x IS NULL, x` idiom for nulls-last is the same one used in `seriesProgress` (`series.server.ts:157-159`).
- `mediaType` scopes on `work.media_type` so a book series cannot pick up a movie.

- [ ] **Step 1: Write the failing tests**

Append to `tests/series.test.ts`:

```ts
test("worksByAuthorSearch matches authors case-insensitively by substring", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "DCC1", title: "Dungeon Crawler Carl",
    authors: ["Matt Dinniman"], isbns: [], firstPublicationYear: 2020,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "DCC2", title: "Carl's Doomsday Scenario",
    authors: ["Matt Dinniman"], isbns: [], firstPublicationYear: 2021,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "OTHER", title: "Unrelated Book",
    authors: ["Someone Else"], isbns: [], firstPublicationYear: 1999,
  });

  const rows = worksByAuthorSearch(db, "dinniman", "book");
  expect(rows.map((r) => r.title)).toEqual(["Dungeon Crawler Carl", "Carl's Doomsday Scenario"]);
  expect(rows[0].authorName).toBe("Matt Dinniman");
  expect(rows[0].firstPublicationYear).toBe(2020);
});

test("worksByAuthorSearch returns nothing for a blank query", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "BLANK1", title: "Some Book", authors: ["An Author"], isbns: [],
  });
  expect(worksByAuthorSearch(db, "", "book")).toEqual([]);
  expect(worksByAuthorSearch(db, "   ", "book")).toEqual([]);
});

test("worksByAuthorSearch scopes results to the given media type", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "MT1", title: "A Book", authors: ["Same Person"], isbns: [], mediaType: "book",
  });
  ingestCandidate(db, {
    provider: "t", externalId: "MT2", title: "A Movie", authors: ["Same Person"], isbns: [], mediaType: "movie",
  });
  expect(worksByAuthorSearch(db, "Same Person", "book").map((r) => r.title)).toEqual(["A Book"]);
  expect(worksByAuthorSearch(db, "Same Person", "movie").map((r) => r.title)).toEqual(["A Movie"]);
});

test("worksByAuthorSearch sorts works with no publication year last", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "Y0", title: "Undated Book", authors: ["Yearless Author"], isbns: [],
  });
  ingestCandidate(db, {
    provider: "t", externalId: "Y2", title: "Second Book",
    authors: ["Yearless Author"], isbns: [], firstPublicationYear: 2005,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "Y1", title: "First Book",
    authors: ["Yearless Author"], isbns: [], firstPublicationYear: 2001,
  });
  expect(worksByAuthorSearch(db, "Yearless", "book").map((r) => r.title))
    .toEqual(["First Book", "Second Book", "Undated Book"]);
});
```

Add `worksByAuthorSearch` to the import block at the top of `tests/series.test.ts` — insert it after `worksNotInSeries,` (line 19).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — `worksByAuthorSearch is not a function`.

- [ ] **Step 3: Write the implementation**

Append to `app/lib/series.server.ts`:

```ts
export function worksByAuthorSearch(
  db: Db,
  q: string,
  mediaType: string,
): { id: number; title: string; firstPublicationYear: number | null; authorName: string }[] {
  const term = q.trim();
  if (!term) return [];
  return db.$client.prepare(
    `SELECT w.id, w.title, w.first_publication_year firstPublicationYear, MIN(c.name) authorName
     FROM work w
     JOIN work_creator wc ON wc.work_id = w.id AND wc.role = 'author'
     JOIN creator c ON c.id = wc.creator_id
     WHERE w.media_type = ? AND c.name LIKE ?
     GROUP BY w.id
     ORDER BY w.first_publication_year IS NULL, w.first_publication_year, w.title COLLATE NOCASE`,
  ).all(mediaType, `%${term}%`) as {
    id: number; title: string; firstPublicationYear: number | null; authorName: string;
  }[];
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/series.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/series.server.ts tests/series.test.ts
git commit -m "feat: add worksByAuthorSearch for author-scoped work picking"
```

---

## Task 3: `/series/new` loader, search form, and route precedence

**Files:**
- Create: `app/routes/_app.series_.new.tsx`
- Create: `tests/routes.series-new.test.ts`

**Interfaces:**
- Consumes: `worksByAuthorSearch` from Task 2.
- Produces: the route module's `loader`, returning
  `{ name: string; mediaType: "book" | "movie" | "tv" | "podcast"; author: string; works: { id: number; title: string; firstPublicationYear: number | null; authorName: string; defaultPosition: number }[] }`
  — consumed by Task 4's component.

**Context you need:**

- Route tests in this repo build a signed session cookie and call the exported `loader` directly. Copy the `beforeAll` + `authedRequest` preamble from `tests/routes.series-list.test.ts:1-16` verbatim; every route test file has it.
- `DATABASE_PATH=":memory:"` plus `getDb()` gives one shared in-memory DB for the whole test file, so use distinct series/author names per test to avoid cross-test collisions.
- **The loader is tolerant of bad query params; the action is strict.** An unknown `?mediaType=` in the URL falls back to `"book"` (matching how `_app.series.tsx:19-21` sanitises `sort`/`dir` rather than 400ing). Task 4's action *does* throw 400 for an unknown media type, because that arrives from a `<Select>` the user cannot legitimately break.
- **Route precedence must be pinned by a test.** `/series/new` has to resolve to this file, not to `_app.series_.$id.tsx` (whose loader does `Number(params.id)` and would render "(unknown)" for `"new"`). React Router ranks static segments above dynamic ones, so it should hold — the test guards against a future filename change silently breaking it. `flatRoutes()` reads `globalThis.__reactRouterAppDirectory`, which the dev server normally sets; the test sets it explicitly. This approach was verified to work against this repo's exact versions before writing this plan.

- [ ] **Step 1: Write the failing tests**

Create `tests/routes.series-new.test.ts`:

```ts
import path from "node:path";
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { flatRoutes } from "@react-router/fs-routes";
import { matchRoutes } from "react-router";
import { getDb } from "../app/db/client.server";
import { ingestCandidate } from "../app/lib/catalog.server";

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

test("/series/new resolves to the new-series route, not /series/:id", async () => {
  (globalThis as any).__reactRouterAppDirectory = path.resolve("app");
  const routes = await flatRoutes();
  const matched = matchRoutes(routes as any, "/series/new");
  expect(matched?.map((m: any) => m.route.file)).toEqual([
    "routes/_app.tsx",
    "routes/_app.series_.new.tsx",
  ]);
});

test("new-series loader returns no works without an author query", async () => {
  const db = getDb();
  ingestCandidate(db, {
    provider: "t", externalId: "NL1", title: "Nobody Searched For This",
    authors: ["Unqueried Author"], isbns: [],
  });
  const { loader } = await import("../app/routes/_app.series_.new");
  const data = await (loader as any)({ request: await authedRequest("http://x/series/new") });
  expect(data.works).toEqual([]);
  expect(data.name).toBe("");
  expect(data.author).toBe("");
  expect(data.mediaType).toBe("book");
});

test("new-series loader prefills positions by year with nulls last", async () => {
  const db = getDb();
  ingestCandidate(db, {
    provider: "t", externalId: "NP0", title: "No Year At All",
    authors: ["Prefill Author"], isbns: [],
  });
  ingestCandidate(db, {
    provider: "t", externalId: "NP2", title: "Later Book",
    authors: ["Prefill Author"], isbns: [], firstPublicationYear: 2021,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "NP1", title: "Earlier Book",
    authors: ["Prefill Author"], isbns: [], firstPublicationYear: 2020,
  });

  const { loader } = await import("../app/routes/_app.series_.new");
  const data = await (loader as any)({
    request: await authedRequest("http://x/series/new?name=Prefill+Series&mediaType=book&author=Prefill"),
  });
  expect(data.name).toBe("Prefill Series");
  expect(data.author).toBe("Prefill");
  expect(data.works.map((w: any) => [w.title, w.defaultPosition])).toEqual([
    ["Earlier Book", 1],
    ["Later Book", 2],
    ["No Year At All", 3],
  ]);
  expect(data.works[0].authorName).toBe("Prefill Author");
});

test("new-series loader falls back to book for an unknown media type", async () => {
  const { loader } = await import("../app/routes/_app.series_.new");
  const data = await (loader as any)({
    request: await authedRequest("http://x/series/new?mediaType=vinyl&author=Prefill"),
  });
  expect(data.mediaType).toBe("book");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/routes.series-new.test.ts`
Expected: FAIL — the precedence test reports `"routes/_app.series_.$id.tsx"` instead of `"routes/_app.series_.new.tsx"`, and the loader tests fail to resolve `../app/routes/_app.series_.new`.

- [ ] **Step 3: Write the route with its loader and search form**

Create `app/routes/_app.series_.new.tsx`:

```tsx
import { Form, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.series_.new";
import { Button } from "../components/Button";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { worksByAuthorSearch } from "../lib/series.server";

const MEDIA_TYPES = ["book", "movie", "tv", "podcast"] as const;
type MediaType = (typeof MEDIA_TYPES)[number];

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const name = url.searchParams.get("name")?.trim() ?? "";
  const rawType = url.searchParams.get("mediaType") ?? "";
  const mediaType: MediaType = MEDIA_TYPES.includes(rawType as MediaType)
    ? (rawType as MediaType) : "book";
  const author = url.searchParams.get("author")?.trim() ?? "";
  const works = worksByAuthorSearch(getDb(), author, mediaType)
    .map((w, i) => ({ ...w, defaultPosition: i + 1 }));
  return { name, mediaType, author, works };
}

export default function NewSeriesPage() {
  const { name, mediaType, author, works } = useLoaderData<typeof loader>();
  return (
    <div>
      <PageHeader title="New series" />
      <Form method="get" action="/series/new" className="mb-6 flex flex-wrap gap-2">
        <Input name="name" defaultValue={name} placeholder="Series name" className="min-w-48 flex-1" />
        <Select name="mediaType" defaultValue={mediaType}>
          {MEDIA_TYPES.map((t) => <option key={t}>{t}</option>)}
        </Select>
        <Input name="author" defaultValue={author} placeholder="Author" className="min-w-48 flex-1" />
        <Button type="submit">Find books</Button>
      </Form>
      <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
        Name the series, then search your library by author to find the books that belong in it.
      </p>
      <ul className="space-y-2 text-sm">
        {works.map((w) => (
          <li
            key={w.id}
            className="flex items-center gap-3 rounded-xl bg-white p-3 shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
          >
            <span className="w-8 tabular-nums text-gray-500 dark:text-gray-400">{w.defaultPosition}</span>
            <span className="flex-1">
              {w.title} — {w.authorName}
              {w.firstPublicationYear ? ` (${w.firstPublicationYear})` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/routes.series-new.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`
Expected: exit 0, no output. (The script runs `react-router typegen` first, which generates `./+types/_app.series_.new`.)

- [ ] **Step 6: Commit**

```bash
git add app/routes/_app.series_.new.tsx tests/routes.series-new.test.ts
git commit -m "feat: add /series/new loader with author search and position prefill"
```

---

## Task 4: `/series/new` create action and form

**Files:**
- Modify: `app/routes/_app.series_.new.tsx` (add `action`, rewrite the component)
- Test: `tests/routes.series-new.test.ts` (append tests)

**Interfaces:**
- Consumes: `createSeries` (Task 1), `addWorkToSeries` and `seriesProgress` from `app/lib/series.server.ts`, `setSeriesFollowStatus` from `app/lib/follows.server.ts`, the loader from Task 3.
- Produces: the route's `action`, returning either a `redirect` to `/series/:id` on success, or `{ error: string; existingSeriesId: number | null }` for a user-fixable problem.

**Context you need — form encoding:**

HTML forms cannot nest, so the create form is a **sibling** of the GET search form, and carries `name` and `mediaType` as hidden inputs sourced from the loader (i.e. from the URL). The user therefore searches first, which is also what puts the name into the URL.

Each result row contributes:
- a checkbox `name="workId" value={w.id}` — ticking it is what includes the work; `form.getAll("workId")` yields exactly the ticked ids
- a number input `name={"position_" + w.id}` — read only for ticked works, so an unticked row's position is ignored for free

The follow checkbox is `name="follow"` and defaults to checked, per the spec: creating a series you are actively reading almost always means you want release checks on it.

**Context you need — behaviour:**

- **Blank name → inline error**, not a 400: the user can fix it in place.
- **Duplicate normalized name → inline error with a link** to the existing series. `createSeries` returning `created: false` is the signal, and it means nothing was written.
- **Zero works checked is allowed**, not an error — it is the reasonable fallback when the author search finds nothing.
- **A ticked work whose position box was cleared is stored with `position: null`**, not rejected and not renumbered. `series_work.position` is nullable and `seriesProgress` already falls back to publication year for nulls (`series.server.ts:157-159`).
- **400 only for input a normal user cannot produce**: unknown media type, non-integer work id, non-finite position.
- Everything is wrapped in one `db.transaction` so a half-built series can never exist. `createSeries` does not open its own transaction, so there is no nesting. When `created` is false the callback returns before writing anything.

- [ ] **Step 1: Write the failing tests**

Append to `tests/routes.series-new.test.ts`:

```ts
test("new-series action creates the series with links, positions and a follow", async () => {
  const db = getDb();
  const a = ingestCandidate(db, {
    provider: "t", externalId: "CR1", title: "Create Book One",
    authors: ["Create Author"], isbns: [], firstPublicationYear: 2010,
  }).workId;
  const b = ingestCandidate(db, {
    provider: "t", externalId: "CR2", title: "Create Book Two",
    authors: ["Create Author"], isbns: [], firstPublicationYear: 2011,
  }).workId;

  const form = new FormData();
  form.set("name", "Created Series");
  form.set("mediaType", "book");
  form.append("workId", String(a));
  form.set(`position_${a}`, "1");
  form.append("workId", String(b));
  form.set(`position_${b}`, "2");
  form.set("follow", "on");

  const { action } = await import("../app/routes/_app.series_.new");
  const res = (await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  })) as Response;
  expect(res.status).toBe(302);

  const seriesId = Number(res.headers.get("Location")!.split("/").pop());
  const { seriesProgress } = await import("../app/lib/series.server");
  const p = seriesProgress(db, seriesId);
  expect(p.seriesName).toBe("Created Series");
  expect(p.works.map((w) => [w.title, w.position])).toEqual([
    ["Create Book One", 1],
    ["Create Book Two", 2],
  ]);

  const { getSeriesFollow } = await import("../app/lib/follows.server");
  expect(getSeriesFollow(db, seriesId)?.status).toBe("active");
});

test("new-series action stores a null position for a ticked work with a cleared position", async () => {
  const db = getDb();
  const w = ingestCandidate(db, {
    provider: "t", externalId: "NULLP1", title: "Unpositioned Book",
    authors: ["Nullpos Author"], isbns: [],
  }).workId;

  const form = new FormData();
  form.set("name", "Nullpos Series");
  form.set("mediaType", "book");
  form.append("workId", String(w));
  form.set(`position_${w}`, "");

  const { action } = await import("../app/routes/_app.series_.new");
  const res = (await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  })) as Response;
  const seriesId = Number(res.headers.get("Location")!.split("/").pop());
  const { seriesProgress } = await import("../app/lib/series.server");
  expect(seriesProgress(db, seriesId).works.map((x) => x.position)).toEqual([null]);
});

test("new-series action creates a series with zero works and no follow when unticked", async () => {
  const db = getDb();
  const form = new FormData();
  form.set("name", "Empty Series");
  form.set("mediaType", "book");

  const { action } = await import("../app/routes/_app.series_.new");
  const res = (await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  })) as Response;
  expect(res.status).toBe(302);

  const seriesId = Number(res.headers.get("Location")!.split("/").pop());
  const { seriesProgress } = await import("../app/lib/series.server");
  expect(seriesProgress(db, seriesId).works).toEqual([]);
  const { getSeriesFollow } = await import("../app/lib/follows.server");
  expect(getSeriesFollow(db, seriesId)).toBe(null);
});

test("new-series action returns an inline error and a link for a duplicate normalized name", async () => {
  const form = new FormData();
  form.set("name", "Dupe Target Series");
  form.set("mediaType", "book");
  const { action } = await import("../app/routes/_app.series_.new");
  const first = (await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  })) as Response;
  const existingId = Number(first.headers.get("Location")!.split("/").pop());

  const dupe = new FormData();
  dupe.set("name", "The Dupe Target Series!");
  dupe.set("mediaType", "book");
  const result = await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: dupe }),
  });
  expect(result.existingSeriesId).toBe(existingId);
  expect(result.error).toMatch(/already exists/);
});

test("new-series action returns an inline error for a blank name", async () => {
  const form = new FormData();
  form.set("name", "   ");
  form.set("mediaType", "book");
  const { action } = await import("../app/routes/_app.series_.new");
  const result = await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  });
  expect(result.error).toMatch(/name/i);
  expect(result.existingSeriesId).toBe(null);
});

test("new-series action 400s on an unknown media type", async () => {
  const form = new FormData();
  form.set("name", "Bad Type Series");
  form.set("mediaType", "vinyl");
  const { action } = await import("../app/routes/_app.series_.new");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("new-series action 400s on a non-integer work id", async () => {
  const form = new FormData();
  form.set("name", "Bad Work Series");
  form.set("mediaType", "book");
  form.append("workId", "not-a-number");
  const { action } = await import("../app/routes/_app.series_.new");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("new-series action 400s on a non-numeric position", async () => {
  const db = getDb();
  const w = ingestCandidate(db, {
    provider: "t", externalId: "BADPOS1", title: "Badpos Book",
    authors: ["Badpos Author"], isbns: [],
  }).workId;
  const form = new FormData();
  form.set("name", "Bad Position Series");
  form.set("mediaType", "book");
  form.append("workId", String(w));
  form.set(`position_${w}`, "abc");
  const { action } = await import("../app/routes/_app.series_.new");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/routes.series-new.test.ts`
Expected: FAIL — `action` is not exported from `../app/routes/_app.series_.new`.

- [ ] **Step 3: Add the action**

In `app/routes/_app.series_.new.tsx`, extend the imports and insert the `action` between `loader` and the default export:

```tsx
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
```

```tsx
import { createSeries, addWorkToSeries, worksByAuthorSearch } from "../lib/series.server";
import { setSeriesFollowStatus } from "../lib/follows.server";
```

```tsx
export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();

  const rawType = String(form.get("mediaType") ?? "book");
  if (!MEDIA_TYPES.includes(rawType as MediaType)) {
    throw new Response("bad media type", { status: 400 });
  }
  const mediaType = rawType as MediaType;

  const picked: { workId: number; position: number | null }[] = [];
  for (const raw of form.getAll("workId")) {
    const workId = Number(raw);
    if (!Number.isInteger(workId)) throw new Response("bad work", { status: 400 });
    const rawPosition = form.get(`position_${workId}`);
    let position: number | null = null;
    if (rawPosition !== null && String(rawPosition).trim() !== "") {
      const n = Number(rawPosition);
      if (!Number.isFinite(n)) throw new Response("bad position", { status: 400 });
      position = n;
    }
    picked.push({ workId, position });
  }

  const name = String(form.get("name") ?? "").trim();
  if (!name) return { error: "Give the series a name.", existingSeriesId: null };
  const shouldFollow = form.get("follow") === "on";

  const db = getDb();
  const result = db.transaction(() => {
    const { seriesId, created } = createSeries(db, { name, mediaType });
    if (!created) return { seriesId, created: false };
    for (const { workId, position } of picked) addWorkToSeries(db, seriesId, workId, position);
    if (shouldFollow) setSeriesFollowStatus(db, seriesId, "active");
    return { seriesId, created: true };
  });

  if (!result.created) {
    return {
      error: `A series named "${name}" already exists.`,
      existingSeriesId: result.seriesId,
    };
  }
  return redirect(`/series/${result.seriesId}`);
}
```

- [ ] **Step 4: Rewrite the component to render the create form**

Replace the default export in `app/routes/_app.series_.new.tsx` with:

```tsx
export default function NewSeriesPage() {
  const { name, mediaType, author, works } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  return (
    <div>
      <PageHeader title="New series" />
      <Form method="get" action="/series/new" className="mb-2 flex flex-wrap gap-2">
        <Input name="name" defaultValue={name} placeholder="Series name" className="min-w-48 flex-1" />
        <Select name="mediaType" defaultValue={mediaType}>
          {MEDIA_TYPES.map((t) => <option key={t}>{t}</option>)}
        </Select>
        <Input name="author" defaultValue={author} placeholder="Author" className="min-w-48 flex-1" />
        <Button type="submit" variant="secondary">Find books</Button>
      </Form>
      <p className="mb-6 text-sm text-gray-500 dark:text-gray-400">
        Name the series, then search your library by author to find the books that belong in it.
        Positions are prefilled by publication year — edit them if the reading order differs.
      </p>

      {actionData?.error ? (
        <p className="mb-4 text-sm text-red-600 dark:text-red-400">
          {actionData.error}{" "}
          {actionData.existingSeriesId ? (
            <Link
              to={`/series/${actionData.existingSeriesId}`}
              className="underline hover:text-orange-600 dark:hover:text-orange-400"
            >
              Open it
            </Link>
          ) : null}
        </p>
      ) : null}

      <Form method="post">
        <input type="hidden" name="name" value={name} />
        <input type="hidden" name="mediaType" value={mediaType} />
        <ul className="mb-4 space-y-2 text-sm">
          {works.map((w) => (
            <li
              key={w.id}
              className="flex items-center gap-3 rounded-xl bg-white p-3 shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
            >
              <input
                type="checkbox" name="workId" value={w.id} defaultChecked
                aria-label={`Include ${w.title}`}
                className="h-4 w-4 accent-orange-600"
              />
              <span className="flex-1">
                {w.title} — {w.authorName}
                {w.firstPublicationYear ? ` (${w.firstPublicationYear})` : ""}
              </span>
              <Input
                name={`position_${w.id}`} type="number" step="any"
                defaultValue={w.defaultPosition} placeholder="#" className="w-16"
                aria-label={`Position of ${w.title}`}
              />
            </li>
          ))}
        </ul>
        <label className="mb-4 flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
          <input type="checkbox" name="follow" defaultChecked className="h-4 w-4 accent-orange-600" />
          Follow this series (check for new releases)
        </label>
        <div>
          <Button type="submit">Create series</Button>
        </div>
      </Form>
    </div>
  );
}
```

Two things to note about this markup:
- The create form always renders, even with zero results — that is how a user creates an empty series when the author search finds nothing, and how the blank-name inline error is reachable.
- `name` and `mediaType` come from the loader (i.e. the URL), so the user must run a search before creating; that is the intended "URL is the single source of truth" flow.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/routes.series-new.test.ts`
Expected: PASS, 12 tests.

- [ ] **Step 6: Run the full suite and typecheck**

Run: `npx vitest run && npm run typecheck`
Expected: all test files pass; typecheck exits 0.

- [ ] **Step 7: Commit**

```bash
git add app/routes/_app.series_.new.tsx tests/routes.series-new.test.ts
git commit -m "feat: create a series with picked works, positions and follow"
```

---

## Task 5: Entry points from `/series` and `/add`

**Files:**
- Modify: `app/routes/_app.series.tsx:32-35` (the search `<Form>` block)
- Modify: `app/routes/_app.add.tsx:87-91` (the search `<Form>` block)

**Interfaces:**
- Consumes: the `/series/new` route from Tasks 3-4. Nothing produces anything new.

**Context you need:** there is no link-styled-as-a-button component in this codebase, so the "New series" control spells out the same Tailwind classes `Button`'s `primary` variant uses (`app/components/Button.tsx:9`, `18`, and the shared classes in its `cn(...)` call). Read `app/components/Button.tsx` first and match it. Do not refactor `Button` to accept an `as`/`asChild` prop — that is a bigger change than this task warrants.

These are presentational changes with no loader/action logic, so they carry no unit test; Step 3 verifies them by eye in the running app.

- [ ] **Step 1: Add the "New series" button to the series list**

In `app/routes/_app.series.tsx`, add `Link` to the existing `react-router` import on line 2:

```tsx
import { Form, Link, useLoaderData, useSearchParams } from "react-router";
```

Replace the search form block (lines 32-35):

```tsx
      <Form method="get" action="/series" className="mb-6 flex gap-2">
        <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search series" className="min-w-48 flex-1" />
        <Button type="submit">Search</Button>
      </Form>
```

with:

```tsx
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Form method="get" action="/series" className="flex flex-1 gap-2">
          <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search series" className="min-w-48 flex-1" />
          <Button type="submit">Search</Button>
        </Form>
        <Link
          to="/series/new"
          className={cn(
            "inline-flex min-h-10 items-center rounded-lg px-3.5 py-2 text-sm font-medium transition-colors",
            "bg-orange-600 text-white hover:bg-orange-700",
          )}
        >
          New series
        </Link>
      </div>
```

Add the `cn` import alongside the other imports in that file:

```tsx
import { cn } from "../lib/cn";
```

- [ ] **Step 2: Add the link from `/add`**

In `app/routes/_app.add.tsx`, add `Link` to the existing `react-router` import on line 2:

```tsx
import { Form, Link, redirect, useLoaderData, useSearchParams } from "react-router";
```

Then, immediately after the closing `</Form>` of the search form (line 91), insert:

```tsx
      <p className="mb-6 -mt-4 text-sm text-gray-500 dark:text-gray-400">
        Grouping books you already have into a series?{" "}
        <Link to="/series/new" className="underline hover:text-orange-600 dark:hover:text-orange-400">
          Create a series
        </Link>
        .
      </p>
```

- [ ] **Step 3: Verify in the running app**

Run: `npm run dev`, then open `/series` and `/add` in a browser.
Expected: `/series` shows a "New series" button to the right of the search box; `/add` shows a "Create a series" link under its search row; both navigate to `/series/new`, which renders the New series page (not a "(unknown)" series detail page).

- [ ] **Step 4: Run the full suite and typecheck**

Run: `npx vitest run && npm run typecheck`
Expected: all green, typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.series.tsx app/routes/_app.add.tsx
git commit -m "feat: link to /series/new from the series list and add page"
```

---

## Task 6: Real-corpus acceptance on a throwaway copy of the database

**Files:**
- Create then delete: `scripts/tmp-accept-create-series.ts`
- Reads: a **copy** of `data/app.db` in the scratchpad

**Interfaces:**
- Consumes: everything built in Tasks 1-4. Produces nothing — this task is a verification gate.

**Context you need:**

- **Never open `data/app.db` itself.** Opening the DB runs `migrate()`, `restampSeriesMediaTypes()` and `mergeDuplicateSeries()` (`app/db/client.server.ts:12-24`), all of which write. Work on a copy.
- The database runs in WAL mode, so `data/app.db-wal` holds uncommitted-to-main-file pages. Copy `app.db`, `app.db-wal` and `app.db-shm` together or the copy will be stale.
- The motivating example, confirmed to exist in the real corpus: work **779** "Dungeon Crawler Carl" (2020) and work **806** "Carl's Doomsday Scenario" (2021), both by Matt Dinniman, with no series row linking them.
- This script lives in `scripts/` only because relative imports (`../app/...`) must resolve; it is deleted in Step 5 and never committed.

- [ ] **Step 1: Copy the database to the scratchpad**

```bash
SCRATCH=/private/tmp/claude-501/-Users-aaronkaminsky-code-did-I-read-that-already/1c46b9d5-8ea1-4ae6-94a7-c88191c36a01/scratchpad
cp data/app.db "$SCRATCH/accept.db"
cp data/app.db-wal "$SCRATCH/accept.db-wal"
cp data/app.db-shm "$SCRATCH/accept.db-shm"
ls -la "$SCRATCH"/accept.db*
```

Expected: three `accept.db*` files listed.

- [ ] **Step 2: Write the acceptance script**

Create `scripts/tmp-accept-create-series.ts`:

```ts
import { getDb } from "../app/db/client.server";
import { seriesProgress, addWorkToSeries, createSeries, worksByAuthorSearch } from "../app/lib/series.server";

const db = getDb();

const rows = worksByAuthorSearch(db, "Dinniman", "book");
console.log("search 'Dinniman':", rows.map((r) => [r.id, r.title, r.firstPublicationYear, r.authorName]));
if (rows.length !== 2) throw new Error(`expected 2 works, got ${rows.length}`);
if (rows[0].id !== 779 || rows[1].id !== 806) throw new Error("unexpected work ids or order");

const { seriesId, created } = createSeries(db, { name: "Dungeon Crawler Carl", mediaType: "book" });
if (!created) throw new Error("series unexpectedly already existed");
rows.forEach((r, i) => addWorkToSeries(db, seriesId, r.id, i + 1));

const p = seriesProgress(db, seriesId);
console.log("series:", p.seriesName);
console.log("works:", p.works.map((w) => [w.position, w.title, w.status]));
console.log("lastReadWorkId:", p.lastReadWorkId, "nextUnreadWorkId:", p.nextUnreadWorkId);
if (p.works.length !== 2) throw new Error("series did not get both works");
console.log("ACCEPTANCE OK");
```

- [ ] **Step 3: Run it against the copy**

```bash
SCRATCH=/private/tmp/claude-501/-Users-aaronkaminsky-code-did-I-read-that-already/1c46b9d5-8ea1-4ae6-94a7-c88191c36a01/scratchpad
DATABASE_PATH="$SCRATCH/accept.db" npx tsx scripts/tmp-accept-create-series.ts
```

Expected output ends with `ACCEPTANCE OK`, and along the way shows the two Dinniman works at positions 1 and 2 with "Dungeon Crawler Carl" first. Record the printed `lastReadWorkId` / `nextUnreadWorkId` in the completion report — before this feature the series did not exist at all, so any non-null "next up" here is the thing that was impossible.

If the script throws, **stop and diagnose** — do not adjust the assertions to match reality without understanding why. A different work-id pair, for instance, would mean the corpus changed since the design was written and the report should say so.

- [ ] **Step 4: Confirm the real database was never touched**

```bash
git status --short data/
```

Expected: no output (`data/` is gitignored or unchanged — either way, `data/app.db` must not appear as modified). Also confirm nothing in `data/` has a modification time from this session:

```bash
ls -la data/app.db
```

- [ ] **Step 5: Clean up**

```bash
SCRATCH=/private/tmp/claude-501/-Users-aaronkaminsky-code-did-I-read-that-already/1c46b9d5-8ea1-4ae6-94a7-c88191c36a01/scratchpad
rm -f scripts/tmp-accept-create-series.ts "$SCRATCH"/accept.db "$SCRATCH"/accept.db-wal "$SCRATCH"/accept.db-shm
git status --short
```

Expected: `git status --short` shows a clean tree (all previous tasks were committed, and the temp script is gone).

- [ ] **Step 6: Final full verification**

Run: `npx vitest run && npm run typecheck`
Expected: all test files pass, typecheck exits 0. Report the actual test counts, not a summary claim.

---

## Out of scope (do not do these)

- Replacing the ~805-item `<select>` on the series detail page (`app/routes/_app.series_.$id.tsx:212`). `worksByAuthorSearch` is directly reusable for it, but that is a separate backlog line (`ROADMAP.md:40`).
- Any provider lookup for series membership — PR #21 established no provider gives reliable book-series membership.
- Bulk editing of an existing series' membership (`ROADMAP.md:41`).
- Refactoring `MEDIA_TYPES` into a shared export, or adding an `as`/`asChild` prop to `Button`.

---

## Amendment (applied during execution)

Task 4's two-form design shipped, then was corrected. Putting the visible "Series name" box in
the GET form while the POST form sent a hidden `name` mirrored from the URL meant the visible box
did not actually drive creation: typing a name and pressing "Create series" without searching first
posted an empty name, and editing the name after searching created the series under the pre-edit
name, silently. The first case is reachable in normal use precisely because zero-works creation is
an allowed path.

The page is now a **single `<Form method="post">`**, with "Find books" as a submit button carrying
`formMethod="get"` / `formAction="/series/new"`, so the browser submits the visible fields on both
paths and the hidden mirrors are gone. The accepted tradeoff is that the GET serialises the
checkbox, position and follow fields into the query string, which the loader ignores.

No Vitest test can reach this — it is form markup, and the route tests build `FormData` by hand —
so it is pinned by `e2e/series-new.spec.ts` in the existing Playwright suite, which was confirmed
to fail against the pre-fix markup.

Also corrected during execution:
- Task 5's literal snippet spelled Tailwind classes that did not match `Button`'s primary variant,
  despite its own prose requiring a match; the link now matches `Button`'s primary/md set exactly.
- Task 6's `cp data/app.db` and `git status --short data/` steps assumed the root checkout. `data/`
  is gitignored and absent from a worktree, so the copy used an absolute source path and the
  "original untouched" check became a sha256 comparison.
- The action now requires a positive integer work id: `Number.isInteger(Number(""))` is `true`, so
  an empty `workId` reached the foreign key as `0` and produced a 500 instead of the intended 400.
