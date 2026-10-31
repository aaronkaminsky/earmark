# Hardcover Series Comparison 2a Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a Hardcover-matched series, the series page shows Hardcover's canonical list next to the user's books: owned, assumed, duplicate, missing, dismissed, plus extras. It offers per-row Add, Dismiss, Link, "Same as…", "Use X" and Remove. Adding a book as read records a dated read event, from both this page and the inbox.

**Architecture:**
- A pure pairing function, `app/lib/series-compare.ts`.
- A cache-only loader and the action functions, `app/lib/series-compare.server.ts`.
- `cacheOnly` support threaded through `cachedPostJson` and `SeriesSource`.
- A `SeriesComparison` component that replaces the series page's `<ol>` for matched or manual series.
- A shared `recordManualRead` used by both add paths.

**Tech Stack:** TypeScript, React Router 8, better-sqlite3 + drizzle, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-10-31-hardcover-series-compare-design.md` (binding). This plan covers **2a only**: everything marked 2a there, plus the read-event fix. Slice 1's spec, `docs/superpowers/specs/2026-10-25-hardcover-series-source-design.md`, describes the infrastructure it builds on.

## Global Constraints

- **No network on page load.** The series loader calls `loadComparison(…, { cacheOnly: true })` only. Network happens only in the `compare_load` action and in the action functions, which may fetch an expired member list.
- **Never trust the form.** Every action re-reads the series' Hardcover member list and validates that `bookId` is a member and `workId` is in this series. Forged or invalid input is a `400 Response`; user-facing refusals ("already linked to …") redirect back with `?compareError=`.
- **Positions:** only a work **identity-linked** (`external_id` provider `hardcover`) to a member is ever re-positioned. Pairings found by title or position are never rewritten.
- **Dismiss** exists only on a followed series (a `400` otherwise). **Adding a dismissed member is the restore.**
- **Read events:** status `read` or `in_progress` from `addSeriesMember` or `addReleaseToLibrary` records one `consumption_event` with `source: "manual"`, `occurredAt: new Date().toISOString()`. This does not apply when `addReleaseToLibrary` preserved an existing entry.
- **Unchanged:** unmatched series render the existing list exactly as today. Creator follows, the inbox UI and slice 1's release check are untouched, apart from the read-event addition.
- **Tests:** every expect-empty assertion gets a positive control; every ordering test uses out-of-order input. Existing test files stay unmodified unless a task says otherwise.
- **Baseline:** `npm test` 55 files / 714 tests; `npm run e2e` 16 tests.
- **This Mac sleeps mid-run.** Prefix e2e (and long unit) runs with `caffeinate -i`. If an untouched spec fails, check `pmset -g log | rg ' Sleep ' | tail -3` against the run time and re-run once.
- **Secrets:** never print a token, and never call the live Hardcover API in tests.

---

### Task 1: Cache-only reads through `cachedPostJson` and `SeriesSource`

**Files:**
- Modify: `app/providers/http.server.ts`, `app/providers/types.ts`, `app/providers/hardcover.server.ts`, `app/providers/fixture.server.ts`, `app/lib/releases.server.ts` (one null check)
- Test: `tests/provider-http.test.ts` (append), `tests/hardcover.test.ts` (insert; see Step 1)

**Interfaces:**
- Produces:
  - `cachedPostJson(…, { cacheOnly?: boolean })`, which returns `null` on a cache miss when `cacheOnly`, without fetching or checking cooldown;
  - `type CacheOpts = { cacheOnly?: boolean }`;
  - `SeriesSource.booksByIsbn(isbns, opts?: CacheOpts)`;
  - `SeriesSource.listMembers(seriesId, opts?: CacheOpts): Promise<SeriesMember[] | null | undefined>`, where `undefined` means only "cacheOnly and not cached".

- [ ] **Step 1: Failing tests.** Append to `tests/provider-http.test.ts` (use a new provider name):

```ts
test("POST cacheOnly returns null on a miss without fetching, and the payload on a hit", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ data: 7 })));
  vi.stubGlobal("fetch", fetchMock);
  expect(await cachedPostJson(db, "post-cacheonly", "https://x/gql", { q: 1 }, { minIntervalMs: 0, cacheOnly: true })).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  await cachedPostJson(db, "post-cacheonly", "https://x/gql", { q: 1 }, { minIntervalMs: 0 });
  expect(await cachedPostJson(db, "post-cacheonly", "https://x/gql", { q: 1 }, { minIntervalMs: 0, cacheOnly: true }))
    .toEqual({ data: 7 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
```

In `tests/hardcover.test.ts`, insert this test **before the first test that sets up a 401**, because the module-level cooldown from that test would otherwise apply. Give it the file's `15_000` timeout:

```ts
test("cacheOnly: listMembers is undefined and booksByIsbn empty until a normal call caches them", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(ok({ series_by_pk: { id: 4242, book_series: [
      { position: 1, book: { id: 1, title: "Only", release_year: 2001, release_date: null, compilation: false,
        users_count: 9, contributions: [{ contribution: null, author: { name: "A" } }] } },
    ] } }))
    .mockResolvedValueOnce(ok({ editions: [{ book: { id: 1, book_series: [] } }] }));
  vi.stubGlobal("fetch", fetchMock);
  const db = createTestDb();
  const src = hardcoverSeriesSource(db);
  expect(await src.listMembers("4242", { cacheOnly: true })).toBeUndefined();
  expect((await src.booksByIsbn(["9781111111111"], { cacheOnly: true })).size).toBe(0);
  expect(fetchMock).not.toHaveBeenCalled();
  expect((await src.listMembers("4242"))?.map((m) => m.title)).toEqual(["Only"]);
  await src.booksByIsbn(["9781111111111"]);
  expect((await src.listMembers("4242", { cacheOnly: true }))?.map((m) => m.title)).toEqual(["Only"]);
  expect([...(await src.booksByIsbn(["9781111111111"], { cacheOnly: true })).keys()]).toEqual(["9781111111111"]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
}, 15_000);
```

- [ ] **Step 2: Run** `npx vitest run tests/provider-http.test.ts tests/hardcover.test.ts` and expect the two new tests to FAIL.

- [ ] **Step 3: Implement.**
  - `http.server.ts`:
    - Add `cacheOnly?: boolean` to `cachedRequestJson`'s opts object type and destructure it.
    - Directly after the `if (hit) return JSON.parse(hit.payload);` line, add `if (cacheOnly) return null;`, with the comment `// Cache-only callers (page loads) never wait on the network or trip a cooldown.`
    - `cachedPostJson`'s opts type gains `cacheOnly?: boolean`; it already spreads `opts` through.
    - Leave `cachedFetchJson` untouched.
  - `types.ts`: add `export type CacheOpts = { cacheOnly?: boolean };` and change the two `SeriesSource` methods:

```ts
  /** Keyed by the ISBN passed in; ISBNs the source does not know (or, with cacheOnly, has not cached) are absent. */
  booksByIsbn(isbns: string[], opts?: CacheOpts): Promise<Map<string, IsbnBook>>;
  /** Canonical members only — see canonicalMembers. null: the series does not exist.
   *  undefined: only with cacheOnly, when the list is not cached. */
  listMembers(seriesId: string, opts?: CacheOpts): Promise<SeriesMember[] | null | undefined>;
```

  - `hardcover.server.ts`:
    - Rename the body of `gql` into `async function request<T>(db, query, variables, ttlSeconds, cacheOnly: boolean): Promise<T | undefined>`. It passes `cacheOnly` to `cachedPostJson`, and right after the call does `if (json === null) return undefined;` before the auth-flag line.
    - Define `async function gql<T>(db, query, variables, ttlSeconds): Promise<T> { return (await request<T>(db, query, variables, ttlSeconds, false))!; }`, commenting that a non-cache-only request never returns undefined.
    - `booksByIsbn(isbns, opts = {})` uses `request` with `!!opts.cacheOnly` and `continue`s when the result is `undefined`.
    - `listMembers(seriesId, opts = {})` uses `request` with `!!opts.cacheOnly` and returns `undefined` when the result is `undefined`.
    - `findSeries` keeps `gql`.
  - `fixture.server.ts`: the fixture source's `booksByIsbn` and `listMembers` accept and ignore an `opts` argument. The fixture is always "cached".
  - `releases.server.ts`: in `checkViaSeriesSource`, change the null test on `listMembers`' result from `=== null` to `== null`. `undefined` can't occur there, because no `cacheOnly` is passed, but the type now allows it.

- [ ] **Step 4: Run** the two files (PASS), `npm run typecheck` (exit 0), and the full `caffeinate -i npm test`.

- [ ] **Step 5: Commit** `feat: cache-only reads for the Hardcover series source`.

---

### Task 2: The pure comparison

**Files:**
- Create: `app/lib/series-compare.ts`
- Modify: `app/lib/normalize.ts` (export `stripParentheticals`), `app/lib/releases.server.ts` (import it instead of its private copy)
- Test: `tests/series-compare.test.ts`

**Interfaces:**
- Produces `LibraryWork`, `ReleaseRef`, `CompareRow`, `Comparison`, and `compareSeries(members, works, releases): Comparison`, exactly as below.
- Also produces `stripParentheticals(title: string): string` from `normalize.ts`.

- [ ] **Step 1: Move `stripParentheticals`.**
  - Cut `function stripParentheticals` (`app/lib/releases.server.ts:39`) and paste it into `app/lib/normalize.ts` as an `export function`, with the identical body.
  - Import it in `releases.server.ts` from `./normalize`.
  - Run `npx vitest run tests/releases.test.ts tests/releases-hardcover.test.ts`; expect a PASS, with no behaviour change.

- [ ] **Step 2: Failing tests.** Create `tests/series-compare.test.ts`:

```ts
import { expect, test } from "vitest";
import { matchKey } from "../app/lib/normalize";
import { compareSeries, type LibraryWork, type ReleaseRef } from "../app/lib/series-compare";
import type { SeriesMember } from "../app/providers/types";

const m = (pos: number | null, title: string, id = `B${pos ?? title}`): SeriesMember =>
  ({ externalId: id, title, authors: ["Ann Author"], position: pos, releaseDate: null, releaseYear: 2000 });
let nextId = 1;
const w = (title: string, o: Partial<LibraryWork> = {}): LibraryWork =>
  ({ workId: nextId++, title, author: "Ann Author", position: null, status: "read", linkedBookId: null, isbnBookId: null, ...o });
const shape = (c: ReturnType<typeof compareSeries>) =>
  c.rows.map((r) => [r.member.title, r.kind, "via" in r ? r.via : null]);
const rel = (title: string, state: ReleaseRef["state"], id: number): ReleaseRef =>
  ({ id, matchKey: matchKey(title, "Ann Author"), state });

test("owned via link, with positionDiffers only when the positions differ", () => {
  const c = compareSeries([m(1, "One"), m(2, "Two")],
    [w("One", { linkedBookId: "B1", position: 1 }), w("Two", { linkedBookId: "B2", position: 3 })], []);
  expect(c.rows).toMatchObject([{ kind: "owned", positionDiffers: false }, { kind: "owned", positionDiffers: true }]);
});

test("assumed via isbn, title, stripped title and position; a positive control stays missing", () => {
  const c = compareSeries([m(1, "One"), m(2, "Two"), m(3, "Three"), m(4, "Four"), m(5, "Five")], [
    w("Anything", { isbnBookId: "B1" }), w("Two"), w("Three (Deluxe)"), w("Volume Four", { position: 4 }),
  ], []);
  expect(shape(c)).toEqual([
    ["One", "assumed", "isbn"], ["Two", "assumed", "title"], ["Three", "assumed", "title"],
    ["Four", "assumed", "position"], ["Five", "missing", null],
  ]);
});

test("a work with an identity never pairs by position, so it cannot hide a missing book", () => {
  const c = compareSeries([m(4, "Four"), m(5, "Five")], [w("Book Four", { linkedBookId: "B4", position: 5 })], []);
  expect(shape(c)).toEqual([["Four", "owned", "link"], ["Five", "missing", null]]);
});

test("a link beats an ISBN that points at another member", () => {
  const c = compareSeries([m(1, "One"), m(2, "Two")], [w("X", { linkedBookId: "B2", isbnBookId: "B1" })], []);
  expect(shape(c)).toEqual([["One", "missing", null], ["Two", "owned", "link"]]);
});

test("two works on one member are a duplicate, by any mix of routes", () => {
  const c = compareSeries([m(1, "One"), m(2, "Two")],
    [w("One", { linkedBookId: "B1" }), w("One Omnibus", { isbnBookId: "B1" }), w("Two")], []);
  expect(c.rows[0]).toMatchObject({ kind: "duplicate" });
  expect(c.rows[0].kind === "duplicate" && c.rows[0].works.map((x) => x.title)).toEqual(["One", "One Omnibus"]);
  expect(c.rows[1]).toMatchObject({ kind: "assumed", via: "title" });
});

test("missing carries a pending release; dismissed is its own kind; an added release is not a pending one", () => {
  const c = compareSeries([m(1, "One"), m(2, "Two"), m(3, "Three"), m(4, "Four")], [],
    [rel("One", "new", 10), rel("Two", "dismissed", 11), rel("Three", "added", 12)]);
  expect(c.rows).toMatchObject([
    { kind: "missing", release: { id: 10 } }, { kind: "dismissed", release: { id: 11 } },
    { kind: "missing", release: null }, { kind: "missing", release: null },
  ]);
});

test("extras are the unclaimed works, ordered by position then title, unpositioned last", () => {
  const c = compareSeries([m(1, "One")],
    [w("Zed Omnibus", { position: 9 }), w("One"), w("Gamma Extra"), w("Beta Extra", { position: 2 }), w("Alpha Extra")], []);
  expect(c.extras.map((x) => x.title)).toEqual(["Beta Extra", "Zed Omnibus", "Alpha Extra", "Gamma Extra"]);
  expect(shape(c)).toEqual([["One", "assumed", "title"]]);
});

test("a work pairs once: the first member in canonical order wins a shared title", () => {
  const c = compareSeries([m(2, "Same Title", "B2"), m(1, "Same Title", "B1")], [w("Same Title")], []);
  expect(c.rows.map((r) => [r.member.externalId, r.kind])).toEqual([["B1", "assumed"], ["B2", "missing"]]);
});

test("rows follow canonical order whatever the input order, unpositioned last", () => {
  const c = compareSeries([m(3, "Three"), m(null, "Loose"), m(1, "One"), m(2, "Two")], [], []);
  expect(c.rows.map((r) => r.member.title)).toEqual(["One", "Two", "Three", "Loose"]);
});
```

- [ ] **Step 3: Run** `npx vitest run tests/series-compare.test.ts` and expect a FAIL, because the module is missing.

- [ ] **Step 4: Implement** `app/lib/series-compare.ts`:

```ts
import type { SeriesMember } from "../providers/types";
import { matchKey, stripParentheticals } from "./normalize";

export type LibraryWork = {
  workId: number; title: string; author: string | null; position: number | null; status: string | null;
  /** The work's identity link (external_id provider 'hardcover'). */
  linkedBookId: string | null;
  /** The Hardcover book this work's first ISBN resolved to, from the cached lookup. */
  isbnBookId: string | null;
};
export type ReleaseRef = { id: number; matchKey: string; state: "new" | "seen" | "added" | "dismissed" };

export type CompareRow =
  | { kind: "owned"; member: SeriesMember; work: LibraryWork; via: "link"; positionDiffers: boolean }
  | { kind: "assumed"; member: SeriesMember; work: LibraryWork; via: "isbn" | "title" | "position" }
  | { kind: "duplicate"; member: SeriesMember; works: LibraryWork[] }
  | { kind: "missing"; member: SeriesMember; release: ReleaseRef | null }
  | { kind: "dismissed"; member: SeriesMember; release: ReleaseRef };

export type Comparison = { rows: CompareRow[]; extras: LibraryWork[] };

type Via = "link" | "isbn" | "title" | "position";

// Unpositioned last; two nulls give Infinity - Infinity = NaN, which is falsy, so the title decides.
function byPositionThenTitle<T>(pos: (x: T) => number | null, title: (x: T) => string) {
  return (a: T, b: T) => (pos(a) ?? Infinity) - (pos(b) ?? Infinity) || title(a).localeCompare(title(b));
}

function titleKeys(title: string, author: string | null): Set<string> {
  const keys = new Set([matchKey(title, author ?? undefined)]);
  const stripped = stripParentheticals(title);
  if (stripped !== title) keys.add(matchKey(stripped, author ?? undefined));
  return keys;
}

/**
 * Pairs a series' library works with Hardcover's canonical members. A work pairs with at most one
 * member: by identity first (its link, else its ISBN's book), then by title to the first member in
 * canonical order, and by position only as a last resort for a work with no identity at all. A
 * work with an identity never claims a position, so a mis-positioned book cannot hide a missing one.
 */
export function compareSeries(members: SeriesMember[], works: LibraryWork[], releases: ReleaseRef[]): Comparison {
  const ordered = [...members].sort(byPositionThenTitle((x) => x.position, (x) => x.title));
  const memberIds = new Set(ordered.map((x) => x.externalId));
  const claims = new Map<string, { work: LibraryWork; via: Via }[]>(ordered.map((x) => [x.externalId, []]));
  const claimed = new Set<number>();
  const claim = (memberId: string, work: LibraryWork, via: Via) => {
    claims.get(memberId)!.push({ work, via });
    claimed.add(work.workId);
  };

  for (const work of works) {
    const linked = work.linkedBookId && memberIds.has(work.linkedBookId) ? work.linkedBookId : null;
    const byIsbn = !linked && work.isbnBookId && memberIds.has(work.isbnBookId) ? work.isbnBookId : null;
    if (linked) claim(linked, work, "link");
    else if (byIsbn) claim(byIsbn, work, "isbn");
  }
  for (const work of works) {
    if (claimed.has(work.workId)) continue;
    const keys = titleKeys(work.title, work.author);
    const member = ordered.find((x) => [...titleKeys(x.title, x.authors[0] ?? null)].some((k) => keys.has(k)));
    if (member) claim(member.externalId, work, "title");
  }
  for (const member of ordered) {
    if (member.position == null || claims.get(member.externalId)!.length) continue;
    const work = works.find((x) => !claimed.has(x.workId) && !x.linkedBookId && !x.isbnBookId && x.position === member.position);
    if (work) claim(member.externalId, work, "position");
  }

  const releaseByKey = new Map(releases.map((r) => [r.matchKey, r]));
  const rows: CompareRow[] = ordered.map((member) => {
    const hits = claims.get(member.externalId)!;
    if (hits.length > 1) return { kind: "duplicate", member, works: hits.map((h) => h.work) };
    if (hits.length === 1) {
      const { work, via } = hits[0];
      return via === "link"
        ? { kind: "owned", member, work, via, positionDiffers: member.position != null && work.position !== member.position }
        : { kind: "assumed", member, work, via };
    }
    const release = releaseByKey.get(matchKey(member.title, member.authors[0]));
    if (release?.state === "dismissed") return { kind: "dismissed", member, release };
    return { kind: "missing", member, release: release && (release.state === "new" || release.state === "seen") ? release : null };
  });
  const extras = works.filter((x) => !claimed.has(x.workId))
    .sort(byPositionThenTitle((x) => x.position, (x) => x.title));
  return { rows, extras };
}
```

- [ ] **Step 5: Run** `npx vitest run tests/series-compare.test.ts` (PASS) and `npm run typecheck` (0). For RED evidence, comment out the `!x.linkedBookId && !x.isbnBookId` condition in the position pass and confirm the "never pairs by position" test fails, then restore it. Record this in the report.

- [ ] **Step 6: Commit** `feat: pair a series' works with Hardcover's canonical list`.

---

### Task 3: `loadComparison`

**Files:**
- Create: `app/lib/series-compare.server.ts`
- Test: `tests/series-compare-load.test.ts`

**Interfaces:**
- Consumes `compareSeries`, `SeriesSource` with `CacheOpts`, and `getSeriesFollow`.
- Produces `loadComparison(db, source, seriesId, opts: { cacheOnly: boolean }): Promise<Comparison | null>`.

- [ ] **Step 1: Failing tests.** Create `tests/series-compare-load.test.ts`:

```ts
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, release, series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";
import { matchKey } from "../app/lib/normalize";
import { loadComparison } from "../app/lib/series-compare.server";
import type { CacheOpts, SeriesMember, SeriesSource } from "../app/providers/types";

const member = (pos: number, title: string): SeriesMember =>
  ({ externalId: `HB${pos}`, title, authors: ["Load Author"], position: pos, releaseDate: null, releaseYear: 2001 });

function stub(members: SeriesMember[] | undefined, isbnBooks: Record<string, string> = {}) {
  const seen: CacheOpts[] = [];
  const source: SeriesSource = {
    name: "stub",
    async booksByIsbn(isbns, opts = {}) {
      seen.push(opts);
      return new Map(isbns.filter((i) => isbnBooks[i]).map((i) => [i, { bookId: isbnBooks[i], series: [] }]));
    },
    async listMembers(_id, opts = {}) { seen.push(opts); return members; },
    async findSeries() { return null; },
  };
  return { source, seen };
}

function seed(db: ReturnType<typeof createTestDb>, books: { title: string; isbn: string; pos: number | null }[]) {
  for (const b of books) {
    const { workId } = ingestCandidate(db, { provider: "t", externalId: b.title, title: b.title, authors: ["Load Author"],
      isbns: [b.isbn], seriesName: "Load Saga", seriesPosition: b.pos ?? undefined });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const id = db.select().from(series).all().find((s) => s.name === "Load Saga")!.id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 77, hardcoverName: "Load Saga", hardcoverSlug: "load-saga" })
    .where(eq(series.id, id)).run();
  return id;
}

test("an unmatched series is null without asking the source", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Load One", isbn: "9780000000400", pos: 1 }]);
  db.update(series).set({ hardcoverStatus: "unmatched", hardcoverSeriesId: null }).where(eq(series.id, id)).run();
  const { source, seen } = stub([member(1, "Load One")]);
  expect(await loadComparison(db, source, id, { cacheOnly: true })).toBeNull();
  expect(seen).toEqual([]);
});

test("cacheOnly is passed through, and uncached members give null", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Load One", isbn: "9780000000400", pos: 1 }]);
  const { source, seen } = stub(undefined);
  expect(await loadComparison(db, source, id, { cacheOnly: true })).toBeNull();
  expect(seen).toEqual([{ cacheOnly: true }]);
});

test("works carry their link, ISBN book and the follow's release states", async () => {
  const db = createTestDb();
  const id = seed(db, [
    { title: "Load One", isbn: "9780000000400", pos: 1 },
    { title: "Load Two Special", isbn: "9780000000401", pos: null },
    { title: "Load Stray", isbn: "9780000000402", pos: 7 },
  ]);
  const one = db.select().from(externalId).all().find((x) => x.value === "Load One")!.entityId;
  db.insert(externalId).values({ entityType: "work", entityId: one, provider: "hardcover", value: "HB1" }).run();
  setSeriesFollowStatus(db, id, "active");
  db.insert(release).values({ followId: getSeriesFollow(db, id)!.id, title: "Load Three", provider: "hardcover",
    providerRef: "HB3", matchKey: matchKey("Load Three", "Load Author"), state: "dismissed" }).run();
  const { source, seen } = stub([member(1, "Load One"), member(2, "Load Two"), member(3, "Load Three"), member(4, "Load Four")],
    { "9780000000401": "HB2" });
  const c = (await loadComparison(db, source, id, { cacheOnly: false }))!;
  expect(c.rows.map((r) => [r.member.title, r.kind])).toEqual([
    ["Load One", "owned"], ["Load Two", "assumed"], ["Load Three", "dismissed"], ["Load Four", "missing"],
  ]);
  expect(c.extras.map((x) => x.title)).toEqual(["Load Stray"]);
  expect(seen.every((o) => o.cacheOnly === false)).toBe(true);
});
```

- [ ] **Step 2: Run** the file and expect a FAIL.

- [ ] **Step 3: Implement.** Create `app/lib/series-compare.server.ts`:

```ts
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { release, series } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import { getSeriesFollow } from "./follows.server";
import { compareSeries, type Comparison, type LibraryWork, type ReleaseRef } from "./series-compare";

function matchedSeries(db: Db, seriesId: number) {
  const s = db.select().from(series).where(eq(series.id, seriesId)).get();
  if (!s || (s.hardcoverStatus !== "matched" && s.hardcoverStatus !== "manual") || s.hardcoverSeriesId == null) return null;
  return s;
}

/**
 * The series compared with its Hardcover list, or null when the series is not matched or (with
 * cacheOnly) the list is not cached. With cacheOnly, an uncached ISBN simply has no isbnBookId.
 */
export async function loadComparison(
  db: Db, source: SeriesSource, seriesId: number, opts: { cacheOnly: boolean },
): Promise<Comparison | null> {
  const s = matchedSeries(db, seriesId);
  if (!s) return null;
  const members = await source.listMembers(String(s.hardcoverSeriesId), { cacheOnly: opts.cacheOnly });
  if (!members) return null;
  const rows = db.$client.prepare(
    `SELECT w.id workId, w.title, sw.position, le.status,
            (SELECT c.name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id
             WHERE wc.work_id = w.id ORDER BY wc.rowid LIMIT 1) author,
            (SELECT x.value FROM external_id x
             WHERE x.entity_type = 'work' AND x.entity_id = w.id AND x.provider = 'hardcover' ORDER BY x.id LIMIT 1) linkedBookId,
            (SELECT COALESCE(e.isbn_13, e.isbn_10) FROM edition e
             WHERE e.work_id = w.id AND COALESCE(e.isbn_13, e.isbn_10) IS NOT NULL ORDER BY e.id LIMIT 1) isbn
     FROM series_work sw
     JOIN work w ON w.id = sw.work_id
     LEFT JOIN library_entry le ON le.work_id = w.id
     WHERE sw.series_id = ?`,
  ).all(seriesId) as (Omit<LibraryWork, "isbnBookId"> & { isbn: string | null })[];
  const isbns = [...new Set(rows.map((r) => r.isbn).filter((i): i is string => !!i))];
  const books = isbns.length ? await source.booksByIsbn(isbns, { cacheOnly: opts.cacheOnly }) : new Map();
  const works: LibraryWork[] = rows.map(({ isbn, ...r }) => ({ ...r, isbnBookId: isbn ? books.get(isbn)?.bookId ?? null : null }));
  const f = getSeriesFollow(db, seriesId);
  const releases: ReleaseRef[] = f
    ? db.select({ id: release.id, matchKey: release.matchKey, state: release.state }).from(release)
      .where(eq(release.followId, f.id)).all()
    : [];
  return compareSeries(members, works, releases);
}
```

- [ ] **Step 4: Run** the file (PASS) and typecheck (0).

- [ ] **Step 5: Commit** `feat: load a series' Hardcover comparison from the cache`.

---

### Task 4: Per-row action functions and `recordManualRead`

**Files:**
- Modify: `app/lib/series-compare.server.ts` (append), `app/lib/catalog.server.ts` (append `recordManualRead`)
- Test: `tests/series-compare-actions.test.ts`

**Interfaces:**
- Produces:
  - `CompareError(message, userFacing: boolean)`;
  - `addSeriesMember(db, source, seriesId, bookId, status: LibraryStatus): Promise<number>`;
  - `dismissSeriesMember(db, source, seriesId, bookId): Promise<void>`;
  - `linkWorkToMember(db, source, seriesId, workId, bookId): Promise<void>`;
  - `applyMemberPosition(db, source, seriesId, workId): Promise<void>`;
  - `recordManualRead(db, workId, status)` (in `catalog.server.ts`).

- [ ] **Step 1: Failing tests.** Create `tests/series-compare-actions.test.ts`:

```ts
import { and, eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, externalId, libraryEntry, release, series, seriesWork, work } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";
import { matchKey } from "../app/lib/normalize";
import {
  addSeriesMember, applyMemberPosition, CompareError, dismissSeriesMember, linkWorkToMember,
} from "../app/lib/series-compare.server";
import type { SeriesMember, SeriesSource } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;
const member = (pos: number, title: string): SeriesMember =>
  ({ externalId: `HB${pos}`, title, authors: ["Act Author"], position: pos, releaseDate: null, releaseYear: 2002 });
const MEMBERS = [member(1, "Act One"), member(2, "Act Two"), member(3, "Act Three")];
const source: SeriesSource = {
  name: "stub",
  async booksByIsbn() { return new Map(); },
  async listMembers() { return MEMBERS; },
  async findSeries() { return null; },
};

function seed(db: Db, books: { title: string; pos: number | null }[] = [{ title: "Act One", pos: 1 }]) {
  for (const b of books) {
    ingestCandidate(db, { provider: "t", externalId: b.title, title: b.title, authors: ["Act Author"], isbns: [],
      seriesName: "Act Saga", seriesPosition: b.pos ?? undefined });
  }
  const id = db.select().from(series).all().find((s) => s.name === "Act Saga")!.id;
  db.update(series).set({ hardcoverStatus: "matched", hardcoverSeriesId: 88, hardcoverName: "Act Saga", hardcoverSlug: "act-saga" })
    .where(eq(series.id, id)).run();
  return id;
}
const workIdOf = (db: Db, title: string) => db.select().from(work).where(eq(work.title, title)).get()!.id;
const links = (db: Db) => db.select().from(externalId).where(eq(externalId.provider, "hardcover")).all()
  .map((x) => [x.entityId, x.value]);

test("addSeriesMember as read: new work, identity link, position, entry and a dated read event", async () => {
  const db = createTestDb();
  const id = seed(db);
  const workId = await addSeriesMember(db, source, id, "HB2", "read");
  expect(db.select().from(work).where(eq(work.id, workId)).get()!.title).toBe("Act Two");
  expect(links(db)).toEqual([[workId, "HB2"]]);
  expect(db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, id), eq(seriesWork.workId, workId))).get()!.position).toBe(2);
  expect(db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get()!.status).toBe("read");
  const events = db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).all();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ source: "manual" });
  expect(events[0].occurredAt).not.toBeNull();
});

test("addSeriesMember as want_to_read records no read event, and marks a pending release added", async () => {
  const db = createTestDb();
  const id = seed(db);
  setSeriesFollowStatus(db, id, "active");
  const f = getSeriesFollow(db, id)!;
  db.insert(release).values({ followId: f.id, title: "Act Three", provider: "hardcover", providerRef: "HB3",
    matchKey: matchKey("Act Three", "Act Author"), state: "new" }).run();
  const workId = await addSeriesMember(db, source, id, "HB3", "want_to_read");
  expect(db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).all()).toEqual([]);
  expect(db.select().from(release).get()!.state).toBe("added");
});

test("addSeriesMember refuses a book that is not in the list, without writing", async () => {
  const db = createTestDb();
  const id = seed(db);
  const before = db.select().from(work).all().length;
  await expect(addSeriesMember(db, source, id, "HB99", "read")).rejects.toMatchObject({ userFacing: false });
  expect(db.select().from(work).all()).toHaveLength(before);
});

test("dismissSeriesMember stores a dismissal on a followed series and refuses an unfollowed one", async () => {
  const db = createTestDb();
  const id = seed(db);
  await expect(dismissSeriesMember(db, source, id, "HB2")).rejects.toBeInstanceOf(CompareError);
  setSeriesFollowStatus(db, id, "active");
  await dismissSeriesMember(db, source, id, "HB2");
  expect(db.select().from(release).all().map((r) => [r.title, r.state, r.provider])).toEqual([["Act Two", "dismissed", "hardcover"]]);
  await dismissSeriesMember(db, source, id, "HB2"); // idempotent: still one row
  expect(db.select().from(release).all()).toHaveLength(1);
});

test("linkWorkToMember links, re-points a wrong link, and refuses a book already linked elsewhere", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Act One", pos: 1 }, { title: "Act Two Deluxe", pos: 9 }, { title: "Act Stray", pos: null }]);
  const deluxe = workIdOf(db, "Act Two Deluxe");
  const stray = workIdOf(db, "Act Stray");
  await linkWorkToMember(db, source, id, deluxe, "HB3");
  await linkWorkToMember(db, source, id, deluxe, "HB2"); // re-point: one link, to HB2
  expect(links(db)).toEqual([[deluxe, "HB2"]]);
  await expect(linkWorkToMember(db, source, id, stray, "HB2")).rejects.toMatchObject({ userFacing: true });
  expect(links(db)).toEqual([[deluxe, "HB2"]]);
});

test("linkWorkToMember refuses a work outside the series", async () => {
  const db = createTestDb();
  const id = seed(db);
  const { workId: outsider } = ingestCandidate(db, { provider: "t", externalId: "out", title: "Outsider", authors: ["X"], isbns: [] });
  await expect(linkWorkToMember(db, source, id, outsider, "HB2")).rejects.toMatchObject({ userFacing: false });
  expect(links(db)).toEqual([]);
});

test("applyMemberPosition moves only a linked work, to its member's position", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Act Two Deluxe", pos: 9 }, { title: "Act Stray", pos: 5 }]);
  const deluxe = workIdOf(db, "Act Two Deluxe");
  await linkWorkToMember(db, source, id, deluxe, "HB2");
  await applyMemberPosition(db, source, id, deluxe);
  const pos = (wid: number) => db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, id), eq(seriesWork.workId, wid))).get()!.position;
  expect(pos(deluxe)).toBe(2);
  await expect(applyMemberPosition(db, source, id, workIdOf(db, "Act Stray"))).rejects.toBeInstanceOf(CompareError);
  expect(pos(workIdOf(db, "Act Stray"))).toBe(5);
});
```

- [ ] **Step 2: Run** the file and expect a FAIL.

- [ ] **Step 3: Implement.** Append to `app/lib/catalog.server.ts`:

```ts
/**
 * Marking a book read (or in progress) is a statement about now, so the manual event is dated now;
 * seriesProgress orders "last read" by occurred_at, and an undated event never moves it.
 */
export function recordManualRead(db: Db, workId: number, status: string): void {
  if (status !== "read" && status !== "in_progress") return;
  addConsumptionEvent(db, workId, { source: "manual", occurredAt: new Date().toISOString() });
}
```

Append to `app/lib/series-compare.server.ts`, merging these imports into the existing ones:

```ts
import { and, eq, ne } from "drizzle-orm";
import { externalId, release, series, seriesWork, work } from "../db/schema";
import type { SeriesMember, WorkCandidate } from "../providers/types";
import { ingestCandidate, recordManualRead, upsertLibraryEntry } from "./catalog.server";
import type { LibraryStatus } from "./import.server";
import { matchKey } from "./normalize";

/** userFacing: shown back on the page. Otherwise the input was invalid or forged: a 400. */
export class CompareError extends Error {
  constructor(message: string, readonly userFacing: boolean) {
    super(message);
    this.name = "CompareError";
  }
}

async function memberOf(db: Db, source: SeriesSource, seriesId: number, bookId: string) {
  const s = matchedSeries(db, seriesId);
  if (!s) throw new CompareError("This series is not matched on Hardcover.", true);
  const members = await source.listMembers(String(s.hardcoverSeriesId));
  const member = members?.find((m) => m.externalId === bookId);
  if (!member) throw new CompareError("That book is not in this series' Hardcover list.", false);
  return { s, member };
}

const memberKey = (m: SeriesMember) => matchKey(m.title, m.authors[0]);

function markRelease(db: Db, seriesId: number, member: SeriesMember, state: "added" | "dismissed") {
  const f = getSeriesFollow(db, seriesId);
  if (!f) return;
  db.update(release).set({ state, updatedAt: new Date().toISOString() })
    .where(and(eq(release.followId, f.id), eq(release.matchKey, memberKey(member)))).run();
}

function inSeries(db: Db, seriesId: number, workId: number): boolean {
  return !!db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, seriesId), eq(seriesWork.workId, workId))).get();
}

export async function addSeriesMember(
  db: Db, source: SeriesSource, seriesId: number, bookId: string, status: LibraryStatus,
): Promise<number> {
  const { s, member } = await memberOf(db, source, seriesId, bookId);
  const candidate: WorkCandidate = {
    provider: "hardcover", externalId: member.externalId, title: member.title, authors: member.authors,
    isbns: [], firstPublicationYear: member.releaseYear ?? undefined,
  };
  return db.transaction(() => {
    // ingestCandidate finds an existing work by link, ISBN or title before creating one, and writes
    // the identity link either way.
    const { workId } = ingestCandidate(db, candidate);
    db.insert(seriesWork).values({ seriesId: s.id, workId, position: member.position }).onConflictDoNothing().run();
    upsertLibraryEntry(db, workId, { status });
    recordManualRead(db, workId, status);
    markRelease(db, s.id, member, "added");
    return workId;
  });
}

export async function dismissSeriesMember(db: Db, source: SeriesSource, seriesId: number, bookId: string): Promise<void> {
  const { s, member } = await memberOf(db, source, seriesId, bookId);
  const f = getSeriesFollow(db, s.id);
  if (!f) throw new CompareError("Only a followed series can remember a dismissal.", false);
  const candidate: WorkCandidate = {
    provider: "hardcover", externalId: member.externalId, title: member.title, authors: member.authors, isbns: [],
    firstPublicationYear: member.releaseYear ?? undefined, seriesName: s.name, seriesPosition: member.position ?? undefined,
  };
  db.insert(release).values({
    followId: f.id, title: member.title, provider: "hardcover", providerRef: member.externalId, matchKey: memberKey(member),
    origin: "backlist", publicationDate: member.releaseDate ?? (member.releaseYear ? String(member.releaseYear) : null),
    rawData: JSON.stringify(candidate), state: "dismissed",
  }).onConflictDoUpdate({ target: [release.followId, release.matchKey], set: { state: "dismissed", updatedAt: new Date().toISOString() } })
    .run();
}

/** "This work is that book": records the identity link, replacing any other Hardcover link the work had. */
export async function linkWorkToMember(
  db: Db, source: SeriesSource, seriesId: number, workId: number, bookId: string,
): Promise<void> {
  const { s, member } = await memberOf(db, source, seriesId, bookId);
  if (!inSeries(db, s.id, workId)) throw new CompareError("That book is not in this series.", false);
  const holder = db.select().from(externalId).where(and(eq(externalId.provider, "hardcover"),
    eq(externalId.entityType, "work"), eq(externalId.value, member.externalId))).get();
  if (holder && holder.entityId !== workId) {
    const other = db.select({ title: work.title }).from(work).where(eq(work.id, holder.entityId)).get();
    throw new CompareError(`"${member.title}" is already linked to "${other?.title ?? "another book"}".`, true);
  }
  db.transaction(() => {
    db.delete(externalId).where(and(eq(externalId.provider, "hardcover"), eq(externalId.entityType, "work"),
      eq(externalId.entityId, workId), ne(externalId.value, member.externalId))).run();
    if (!holder) {
      db.insert(externalId).values({ entityType: "work", entityId: workId, provider: "hardcover", value: member.externalId }).run();
    }
    markRelease(db, s.id, member, "added");
  });
}

/** Only an identity-linked work takes Hardcover's position; guessed pairings are never rewritten. */
export async function applyMemberPosition(db: Db, source: SeriesSource, seriesId: number, workId: number): Promise<void> {
  const s = matchedSeries(db, seriesId);
  if (!s) throw new CompareError("This series is not matched on Hardcover.", true);
  if (!inSeries(db, s.id, workId)) throw new CompareError("That book is not in this series.", false);
  const link = db.select().from(externalId).where(and(eq(externalId.provider, "hardcover"),
    eq(externalId.entityType, "work"), eq(externalId.entityId, workId))).get();
  if (!link) throw new CompareError("Only a book linked to Hardcover can take Hardcover's position.", false);
  const members = await source.listMembers(String(s.hardcoverSeriesId));
  const member = members?.find((m) => m.externalId === link.value);
  if (!member || member.position == null) throw new CompareError("Hardcover has no position for that book here.", false);
  db.update(seriesWork).set({ position: member.position })
    .where(and(eq(seriesWork.seriesId, s.id), eq(seriesWork.workId, workId))).run();
}
```

- [ ] **Step 4: Run** the file (PASS) and typecheck (0). For RED evidence, delete the `!x.linkedBookId`-style guard in `applyMemberPosition` (the `if (!link)` throw) and confirm the stray-work assertion fails, then restore it.

- [ ] **Step 5: Commit** `feat: add, dismiss, link and re-position series members against Hardcover`.

---

### Task 5: Read event on the inbox add path, plus the backfill script

**Files:**
- Modify: `app/lib/releases.server.ts` (`addReleaseToLibrary`)
- Create: `scripts/backfill-read-events-2026-10.ts`
- Test: `tests/read-events.test.ts`

**Interfaces:**
- Consumes `recordManualRead` (Task 4).

- [ ] **Step 1: Failing tests.** Create `tests/read-events.test.ts`:

```ts
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, release } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";
import { addReleaseToLibrary, addReleasesToSeries } from "../app/lib/releases.server";
import type { WorkCandidate } from "../app/providers/types";
import { series } from "../app/db/schema";

function seedRelease(db: ReturnType<typeof createTestDb>, title: string) {
  ingestCandidate(db, { provider: "t", externalId: "seed", title: "Seed One", authors: ["Ev Author"], isbns: [],
    seriesName: "Ev Saga", seriesPosition: 1 });
  const s = db.select().from(series).all().find((x) => x.name === "Ev Saga")!;
  setSeriesFollowStatus(db, s.id, "active");
  const c: WorkCandidate = { provider: "hardcover", externalId: `HB-${title}`, title, authors: ["Ev Author"], isbns: [] };
  return db.insert(release).values({ followId: getSeriesFollow(db, s.id)!.id, title, provider: "hardcover",
    providerRef: c.externalId, matchKey: title.toLowerCase(), rawData: JSON.stringify(c) }).returning().get().id;
}
const eventsFor = (db: ReturnType<typeof createTestDb>, workId: number) =>
  db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).all();

test("adding a release as read records one dated manual event; want_to_read records none", async () => {
  const db = createTestDb();
  const readId = addReleaseToLibrary(db, seedRelease(db, "Ev Read"), { status: "read", linkSeries: true });
  const wantId = addReleaseToLibrary(db, seedRelease(db, "Ev Want"), { status: "want_to_read", linkSeries: true });
  expect(eventsFor(db, readId).map((e) => e.source)).toEqual(["manual"]);
  expect(eventsFor(db, readId)[0].occurredAt).not.toBeNull();
  expect(eventsFor(db, wantId)).toEqual([]);
});

test("a preserved existing entry records no event (bulk add-to-series)", async () => {
  const db = createTestDb();
  const relId = seedRelease(db, "Ev Kept");
  const { workId } = ingestCandidate(db, { provider: "hardcover", externalId: "HB-Ev Kept", title: "Ev Kept", authors: ["Ev Author"], isbns: [] });
  upsertLibraryEntry(db, workId, { status: "read" });
  addReleasesToSeries(db, [relId]);
  expect(eventsFor(db, workId)).toEqual([]);
});
```

(If `addReleasesToSeries`' signature differs from `(db, ids)`, read it and adapt the call. Keep the assertion.)

- [ ] **Step 2: Run** and confirm the first test fails.

- [ ] **Step 3: Implement.**
  - In `addReleaseToLibrary`, import `recordManualRead` from `./catalog.server`.
  - Directly after the existing `upsertLibraryEntry(db, workId, { status: opts.status });`, inside the same `if (!(opts.preserveExistingStatus && hasExistingEntry))` block, add `recordManualRead(db, workId, opts.status);`.

  Create `scripts/backfill-read-events-2026-10.ts` (a one-off historical record; do not make it idempotent):

```ts
import { getDb } from "../app/db/client.server";

// One-off, 2026-10: books marked read or in progress from the inbox before the read-event fix got no
// consumption event, so "last read" ignored them. Gives each such work one undated manual event (we
// do not know when they were read). Only works that came from a release are touched. Run once, after
// a fresh backup. Kept as a record; it is deliberately not idempotent.
const db = getDb();
const rows = db.$client.prepare(
  `SELECT w.id, w.title, le.status FROM work w
   JOIN library_entry le ON le.work_id = w.id
   WHERE le.status IN ('read', 'in_progress')
     AND NOT EXISTS (SELECT 1 FROM consumption_event ce WHERE ce.work_id = w.id)
     AND EXISTS (SELECT 1 FROM release r JOIN external_id x
                 ON x.provider = r.provider AND x.value = r.provider_ref AND x.entity_type = 'work'
                 WHERE r.state = 'added' AND x.entity_id = w.id)
   ORDER BY w.title`,
).all() as { id: number; title: string; status: string }[];
const insert = db.$client.prepare(`INSERT INTO consumption_event (work_id, source) VALUES (?, 'manual')`);
db.$client.transaction(() => { for (const r of rows) insert.run(r.id); })();
for (const r of rows) console.log(`${r.status}\t${r.title}`);
console.log(`added a read event to ${rows.length} works`);
```

  Do **not** run the script against `data/app.db`; that's the user's step. Instead, confirm it type-checks: `npx tsc --noEmit -p .` covers `scripts/` if the tsconfig includes it. Otherwise report how you checked it.

- [ ] **Step 4: Run** `npx vitest run tests/read-events.test.ts` (PASS), the full `caffeinate -i npm test`, and typecheck.

- [ ] **Step 5: Commit** `fix: record a dated read event when a release is added as read; backfill script`.

---

### Task 6: Series route, the `Compare Saga` fixture, and route tests

**Files:**
- Modify: `app/providers/fixture.server.ts` (second reserved series), `app/routes/_app.series_.$id.tsx` (loader and actions only; the JSX comes in Task 7)
- Test: `tests/routes.series-compare.test.ts`

**Interfaces:**
- Consumes Tasks 3 and 4.
- Produces:
  - loader fields `compare: Comparison | null`, `compareLoadable: boolean`, `compareError: string | null`;
  - intents `compare_load`, `compare_add` (`bookId`, `status`), `compare_dismiss` (`bookId`), `compare_link` / `compare_pair` (`workId`, `bookId`), `compare_position` (`workId`);
  - fixture exports `COMPARE_ISBN = "9780000000301"`, `COMPARE_EXTRA_ISBN = "9780000000318"`, `COMPARE_SERIES_ID = "9002"`, `COMPARE_SLUG = "compare-saga"`.

- [ ] **Step 1: Fixture.** In `app/providers/fixture.server.ts`, add next to the Canon constants:

```ts
// Reserved for e2e/series-compare.spec.ts and tests/routes.series-compare.test.ts: a second series the
// fixture series source knows. Book 1 resolves by ISBN; the "Deluxe" import is really book 2 but
// matches nothing, so it lands in the comparison's extras.
export const COMPARE_ISBN = "9780000000301";
export const COMPARE_EXTRA_ISBN = "9780000000318";
export const COMPARE_SERIES_ID = "9002";
export const COMPARE_SLUG = "compare-saga";
const compareBookOne: WorkCandidate = {
  provider: "fixture", externalId: "F-CP1", title: "Compare Dawn", authors: ["Compare Testauthor"],
  isbns: [COMPARE_ISBN], seriesName: "Compare Saga", seriesPosition: 1,
};
const compareExtra: WorkCandidate = {
  provider: "fixture", externalId: "F-CPX", title: "Compare Rising Deluxe Edition", authors: ["Compare Testauthor"],
  isbns: [COMPARE_EXTRA_ISBN], seriesName: "Compare Saga", seriesPosition: 9,
};
const compareMembers: SeriesMember[] = ["Compare Dawn", "Compare Rising", "Compare Fall", "Compare End"].map((title, i) => ({
  externalId: `HC-CMP-${i + 1}`, title, authors: ["Compare Testauthor"], position: i + 1, releaseDate: null, releaseYear: 2010 + i,
}));
const compareMatch = { externalId: COMPARE_SERIES_ID, name: "Compare Saga", slug: COMPARE_SLUG };
```

  Then extend the existing functions without changing their Canon/Dune/Triage/Shelf behaviour:
  - **`fixtureProvider().searchWorks`:** before the final `return []`, add:

```ts
      if (author === "Compare Testauthor") return [compareBookOne, compareExtra];
      const compareHit = [compareBookOne, compareExtra].find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (compareHit) return [compareHit];
```

  - **`lookupByIsbn`:** return `compareBookOne` for `COMPARE_ISBN` and `compareExtra` for `COMPARE_EXTRA_ISBN`.
  - **`fixtureSeriesSource()`:**
    - `booksByIsbn` also maps `COMPARE_ISBN` to `{ bookId: "HC-CMP-1", series: [compareMatch] }`, and still leaves `COMPARE_EXTRA_ISBN` unknown;
    - `listMembers` returns `[...compareMembers]` for `COMPARE_SERIES_ID`;
    - `findSeries` matches id `9002` or slug `compare-saga`.

- [ ] **Step 2: Failing route tests.** Create `tests/routes.series-compare.test.ts`. Mirror `tests/routes.series-hardcover.test.ts`'s setup (the `beforeAll` env, `authedRequest`, and the `act`/`load` helpers on the shared `getDb()`, with `FIXTURE_PROVIDERS=1`). Seed with a helper:

```ts
function seedCompare(name: string, opts: { follow?: boolean } = {}): number {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: `${name}-1`, title: "Compare Dawn", authors: ["Compare Testauthor"],
    isbns: [], seriesName: name, seriesPosition: 1 });
  ingestCandidate(db, { provider: "t", externalId: `${name}-x`, title: `${name} Rising Deluxe`, authors: ["Compare Testauthor"],
    isbns: [], seriesName: name, seriesPosition: 9 });
  const id = db.select().from(series).all().find((s) => s.name === name)!.id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 9002, hardcoverName: "Compare Saga", hardcoverSlug: "compare-saga" })
    .where(eq(series.id, id)).run();
  if (opts.follow) setSeriesFollowStatus(db, id, "active");
  return id;
}
```

Each test uses its own series name, because the shared db already contains the "Compare Dawn" work from earlier tests. Identity links are global: one Hardcover book links to only one work across the whole db. Tests 5–7 therefore depend on order, since test 7's refusal relies on test 5 having linked `HC-CMP-2`. Keep them in the order below and say so in a comment at the top of the file. Write these tests:
1. **Loader.** Returns `compare.rows` kinds `["assumed", "missing", "missing", "missing"]`: "Compare Dawn" is paired by title, since this seed has no ISBN link. Its extras include the Deluxe work, and `compareLoadable` is false. For an unmatched series, `compare` is null and `compareLoadable` is false.
2. **`compare_add`** with `bookId=HC-CMP-3&status=read` → a 302 to `/series/:id`. A work "Compare Fall" now exists in the series at position 3, with a `consumption_event`.
3. **`compare_add`** with a forged `bookId=HC-NOPE` → a thrown `Response` with status 400, and nothing written.
4. **`compare_dismiss`** on an unfollowed series → status 400. On a followed series → 302, and the next loader shows that row as `dismissed`.
5. **`compare_pair`** with the Deluxe `workId` and `bookId=HC-CMP-2` → 302. The loader then shows row 2 `owned` with `positionDiffers: true`.
6. **`compare_position`** for that work → 302. The loader then shows `positionDiffers: false`.
7. **`compare_link`** of a second work to `HC-CMP-2` → a 302 whose decoded Location contains `compareError=` and "already linked".
8. **`compare_load`** → 302 to `/series/:id`, with no error.

- [ ] **Step 3: Run** the file and expect a FAIL.

- [ ] **Step 4: Implement the route.**
  - **Imports:** `loadComparison`, `addSeriesMember`, `dismissSeriesMember`, `linkWorkToMember`, `applyMemberPosition`, `CompareError` from `../lib/series-compare.server`; `type Comparison` from `../lib/series-compare`; `type LibraryStatus` from `../lib/import.server`.
  - **Loader:** after `row` is read, add:

```ts
  const source = getSeriesSource(db);
  const matched = !!row && (row.hardcoverStatus === "matched" || row.hardcoverStatus === "manual");
  let compare: Comparison | null = null;
  if (source && matched) {
    try {
      compare = await loadComparison(db, source, seriesId, { cacheOnly: true });
    } catch (e) {
      console.error("loading the Hardcover comparison failed:", e);
    }
  }
```

  and return `compare`, `compareLoadable: !!source && matched && compare === null`, and `compareError: url.searchParams.get("compareError")`. Reuse the `source` variable for the existing `hardcover:` field.
  - **Action:** before the final fall-through, add:

```ts
  if (intent.startsWith("compare_")) {
    const seriesId = Number(params.id);
    const db = getDb();
    if (!db.select().from(series).where(eq(series.id, seriesId)).get()) throw new Response("series not found", { status: 404 });
    const source = getSeriesSource(db);
    if (!source) throw new Response("Hardcover is not configured", { status: 400 });
    const back = (error: string | null = null) =>
      redirect(`/series/${seriesId}${error ? `?compareError=${encodeURIComponent(error)}` : ""}`);
    const bookId = String(form.get("bookId") ?? "");
    const workId = Number(form.get("workId"));
    const needWork = () => {
      if (!Number.isInteger(workId) || workId <= 0) throw new Response("bad work", { status: 400 });
    };
    try {
      if (intent === "compare_load") {
        await loadComparison(db, source, seriesId, { cacheOnly: false });
      } else if (intent === "compare_add") {
        const status = String(form.get("status"));
        if (!["want_to_read", "in_progress", "read"].includes(status)) throw new Response("bad status", { status: 400 });
        await addSeriesMember(db, source, seriesId, bookId, status as LibraryStatus);
      } else if (intent === "compare_dismiss") {
        await dismissSeriesMember(db, source, seriesId, bookId);
      } else if (intent === "compare_link" || intent === "compare_pair") {
        needWork();
        await linkWorkToMember(db, source, seriesId, workId, bookId);
      } else if (intent === "compare_position") {
        needWork();
        await applyMemberPosition(db, source, seriesId, workId);
      } else {
        throw new Response("bad intent", { status: 400 });
      }
    } catch (e) {
      if (e instanceof Response) throw e;
      if (e instanceof CompareError) {
        if (e.userFacing) return back(e.message);
        throw new Response(e.message, { status: 400 });
      }
      return back(hardcoverErrorMessage(e));
    }
    return back();
  }
```

- [ ] **Step 5: Run** `npx vitest run tests/routes.series-compare.test.ts tests/routes.series.test.ts tests/routes.series-hardcover.test.ts tests/routes.series-hardcover-errors.test.ts tests/routes.series-outage.test.ts` (PASS), then typecheck and the full `caffeinate -i npm test`.

- [ ] **Step 6: Commit** `feat: series route loads the Hardcover comparison and handles its row actions`.

---

### Task 7: The comparison UI and e2e

**Files:**
- Create: `app/components/SeriesComparison.tsx`, `e2e/series-compare.spec.ts`
- Modify: `app/routes/_app.series_.$id.tsx` (JSX only)

**Interfaces:**
- Consumes the loader fields from Task 6.

- [ ] **Step 1: The component.** Create `app/components/SeriesComparison.tsx`:

```tsx
import { Form, Link } from "react-router";
import type { Comparison, CompareRow, LibraryWork } from "../lib/series-compare";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Select } from "./Select";

function StatusSelect({ label }: { label: string }) {
  return (
    <Select name="status" defaultValue="want_to_read" aria-label={label}>
      <option value="want_to_read">want to read</option>
      <option value="in_progress">in progress</option>
      <option value="read">read</option>
    </Select>
  );
}

function WorkLabel({ work }: { work: LibraryWork }) {
  return (
    <>
      <Link to={`/works/${work.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{work.title}</Link>
      {work.status ? <> <Badge tone={work.status}>{work.status}</Badge></> : null}
    </>
  );
}

function AddForm({ row }: { row: CompareRow }) {
  return (
    <Form method="post" preventScrollReset className="flex flex-wrap items-center gap-1">
      <input type="hidden" name="intent" value="compare_add" />
      <input type="hidden" name="bookId" value={row.member.externalId} />
      <StatusSelect label={`Status for ${row.member.title}`} />
      <Button type="submit" size="sm">Add</Button>
    </Form>
  );
}

function RowCells({ row, followed }: { row: CompareRow; followed: boolean }) {
  switch (row.kind) {
    case "owned":
      return (
        <>
          <td className="py-2">✓ <WorkLabel work={row.work} />
            {row.positionDiffers ? <span className="ml-2 text-xs text-amber-700 dark:text-amber-400">position {row.work.position ?? "—"} → {row.member.position}</span> : null}
          </td>
          <td className="py-2">
            {row.positionDiffers ? (
              <Form method="post" preventScrollReset>
                <input type="hidden" name="intent" value="compare_position" />
                <input type="hidden" name="workId" value={row.work.workId} />
                <Button type="submit" variant="secondary" size="sm">Use {row.member.position}</Button>
              </Form>
            ) : null}
          </td>
        </>
      );
    case "assumed":
      return (
        <>
          <td className="py-2">⚠ <WorkLabel work={row.work} /> <span className="text-xs text-gray-500 dark:text-gray-400">(matched by {row.via})</span></td>
          <td className="py-2">
            <Form method="post" preventScrollReset>
              <input type="hidden" name="intent" value="compare_link" />
              <input type="hidden" name="workId" value={row.work.workId} />
              <input type="hidden" name="bookId" value={row.member.externalId} />
              <Button type="submit" variant="secondary" size="sm">Link</Button>
            </Form>
          </td>
        </>
      );
    case "duplicate":
      return (
        <>
          <td className="py-2">⧉ {row.works.length} copies: {row.works.map((w, i) => <span key={w.workId}>{i ? " · " : ""}<WorkLabel work={w} /></span>)}</td>
          <td className="py-2 text-xs text-gray-500 dark:text-gray-400">merging comes in the next update</td>
        </>
      );
    case "missing":
      return (
        <>
          <td className="py-2 text-gray-500 dark:text-gray-400">— missing</td>
          <td className="py-2">
            <div className="flex flex-wrap items-center gap-2">
              <AddForm row={row} />
              {followed ? (
                <Form method="post" preventScrollReset>
                  <input type="hidden" name="intent" value="compare_dismiss" />
                  <input type="hidden" name="bookId" value={row.member.externalId} />
                  <Button type="submit" variant="secondary" size="sm">Dismiss</Button>
                </Form>
              ) : null}
            </div>
          </td>
        </>
      );
    case "dismissed":
      return (
        <>
          <td className="py-2 text-gray-400 dark:text-gray-500">dismissed</td>
          <td className="py-2"><AddForm row={row} /></td>
        </>
      );
  }
}

export function SeriesComparison({ compare, followed }: { compare: Comparison; followed: boolean }) {
  const pairable = compare.rows.filter((r) => r.kind === "missing" || r.kind === "dismissed").map((r) => r.member);
  return (
    <section className="mb-6" aria-label="Compared with Hardcover">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
              <th className="w-12 py-1">#</th>
              <th className="py-1">Hardcover</th>
              <th className="py-1">Your library</th>
              <th className="py-1"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {compare.rows.map((row) => (
              <tr key={row.member.externalId} className="border-t border-gray-100 align-top dark:border-gray-800">
                <td className="py-2 text-gray-500 dark:text-gray-400">{row.member.position ?? ""}</td>
                <td className="py-2">{row.member.title}</td>
                <RowCells row={row} followed={followed} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {compare.extras.length ? (
        <div className="mt-4">
          <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">Not in Hardcover's list</h3>
          <ul className="space-y-2 text-sm">
            {compare.extras.map((w) => (
              <li key={w.workId} className="flex flex-wrap items-center justify-between gap-2">
                <span><WorkLabel work={w} />{w.position != null ? <span className="text-xs text-gray-500 dark:text-gray-400"> · #{w.position}</span> : null}</span>
                <span className="flex flex-wrap items-center gap-2">
                  {pairable.length ? (
                    <Form method="post" preventScrollReset className="flex items-center gap-1">
                      <input type="hidden" name="intent" value="compare_pair" />
                      <input type="hidden" name="workId" value={w.workId} />
                      <Select name="bookId" aria-label={`Hardcover book that ${w.title} is`}>
                        {pairable.map((m) => <option key={m.externalId} value={m.externalId}>{m.position ?? "—"} · {m.title}</option>)}
                      </Select>
                      <Button type="submit" variant="secondary" size="sm">Same as</Button>
                    </Form>
                  ) : null}
                  <Form method="post" preventScrollReset>
                    <input type="hidden" name="intent" value="remove_work" />
                    <input type="hidden" name="workId" value={w.workId} />
                    <Button type="submit" variant="secondary" size="sm">Remove from series</Button>
                  </Form>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
```

(If `Badge`'s `tone` prop doesn't accept every status string, mirror how the existing `<ol>` renders `Badge tone={w.status}` in the route. That's the same usage.)

- [ ] **Step 2: Wire it in.** In the route JSX, replace `<ol className="mb-6 space-y-2">…</ol>` and the position-help `<p>` after it with:

```tsx
      {p.compareError ? <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">{p.compareError}</p> : null}
      {p.compare ? (
        <SeriesComparison compare={p.compare} followed={p.follow?.status === "active"} />
      ) : (
        <>
          {p.compareLoadable ? (
            <Form method="post" className="mb-3">
              <input type="hidden" name="intent" value="compare_load" />
              <Button type="submit" variant="secondary" size="sm">Load Hardcover comparison</Button>
            </Form>
          ) : null}
          {/* the existing <ol>…</ol> and its position-help <p>, unchanged */}
        </>
      )}
```

Keep the existing `<ol>` and help text byte-for-byte inside the fallback.

- [ ] **Step 3: e2e.** Create `e2e/series-compare.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

// Reserved fixture series (app/providers/fixture.server.ts): Compare Saga, books 1-4 on the fixture
// series source. The import brings in book 1 and a "Deluxe" copy that is really book 2.
const jsonl = [
  '{"title":"Compare Dawn / Compare Testauthor.","authors":["Testauthor, Compare."],"isbns":["9780000000301"],"series":["Compare Saga ; bk. 1."]}',
  '{"title":"Compare Rising Deluxe Edition / Compare Testauthor.","authors":["Testauthor, Compare."],"isbns":["9780000000318"],"series":["Compare Saga ; bk. 9."]}',
].join("\n");

test("compare a series with Hardcover: pair an extra, use its position, add as read, dismiss and restore", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) }).getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=compare");
  await page.click("table >> text=Compare Saga");
  await page.waitForURL(/\/series\/\d+/);
  await page.getByRole("button", { name: "Match now" }).click();

  const table = page.getByRole("region", { name: "Compared with Hardcover" });
  const row = (title: string) => table.locator("tr", { hasText: title });
  await expect(row("Compare Dawn")).toContainText("✓");
  await expect(row("Compare Fall")).toContainText("missing");

  // The Deluxe copy is really book 2: pair it, then take Hardcover's position.
  await page.getByLabel("Hardcover book that Compare Rising Deluxe Edition is").selectOption({ label: "2 · Compare Rising" });
  await page.getByRole("button", { name: "Same as" }).click();
  await expect(row("Compare Rising")).toContainText("Compare Rising Deluxe Edition");
  await row("Compare Rising").getByRole("button", { name: "Use 2" }).click();
  await expect(row("Compare Rising").getByRole("button", { name: "Use 2" })).toHaveCount(0);

  // Add book 3 as read: it becomes the last read.
  await row("Compare Fall").getByLabel("Status for Compare Fall").selectOption("read");
  await row("Compare Fall").getByRole("button", { name: "Add" }).click();
  await expect(row("Compare Fall")).toContainText("✓");
  await expect(page.locator("p", { hasText: "Last read:" })).toContainText("Compare Fall");

  // Dismiss needs a follow; adding a dismissed book is the restore.
  await expect(row("Compare End").getByRole("button", { name: "Dismiss" })).toHaveCount(0);
  await page.click("button:has-text('Follow')");
  await row("Compare End").getByRole("button", { name: "Dismiss" }).click();
  await expect(row("Compare End")).toContainText("dismissed");
  await row("Compare End").getByRole("button", { name: "Add" }).click();
  await expect(row("Compare End")).toContainText("✓");
});
```

If the "Last read:" assertion fails because another read for this series has a later `occurred_at`, stop and report. Do not weaken the assertion.

- [ ] **Step 4: Run.**
  - `caffeinate -i npm run e2e -- e2e/core-loop.spec.ts e2e/hardcover.spec.ts e2e/series-compare.spec.ts`, then the full `caffeinate -i npm run e2e` (expect 17 passed);
  - `caffeinate -i npm test`;
  - `npm run typecheck`.

- [ ] **Step 5: Commit** `feat: show the Hardcover comparison on matched series pages`.

---

### Task 8: Docs

**Files:**
- Modify: `ROADMAP.md`, `README.md`

- [ ] **Step 1: ROADMAP.**
  - Replace the line starting `- **Hardcover series source, slice 2: the per-series comparison view.**` with these two lines:

```markdown
- **(Resolved 2026-10-31, 2a) Hardcover series comparison.** On a matched series the book list is now the comparison with Hardcover's canonical list — owned, assumed (with Link), duplicate (listed), missing (Add / Dismiss), dismissed (Add restores), and extras with "Same as…" to record a missed identity link without creating a duplicate, plus "Use X" to take Hardcover's position for a linked book. Page loads read only the cache. Adding a book as read, from here or the inbox, now records a dated read event so "last read" counts it; `scripts/backfill-read-events-2026-10.ts` gives earlier inbox reads an undated event. Design: `docs/superpowers/specs/2026-10-31-hardcover-series-compare-design.md`.
- **Hardcover series comparison 2b.** In the same spec: merge duplicates through a preview, apply all Hardcover positions with a preview, add all missing as a chosen status, dismiss a matched series' old author-search suggestions (114 sit unreviewed on series pages), rename to Hardcover's name, and a "Needs review" worklist on `/series`.
```

  - Add one new Backlog line directly after them:

```markdown
- **Library maintenance phase.** Gaps found reviewing slice 2 from the user's side, outside series work: merge any two works from the work page (a "Merge into…" picker like Creators); read dates — set or edit when something was read, and record re-reads (manual events from `/add` are still undated); delete a work added by mistake (today only the "excluded" status); add a book no provider can find (manual entry on `/add`); edit a work's ISBN and editions, which identity links depend on; undo for merge and delete. Also a check-in-progress indicator for the long release check that disables Check while one runs — measured 2026-10-26: the first Hardcover check looked finished to the user while it ran another ~1.5 minutes server-side.
```

- [ ] **Step 2: README.** In "Series data from Hardcover", append one sentence: on a matched series, the series page compares your books with Hardcover's list and lets you add, dismiss or link books, and take Hardcover's positions.

- [ ] **Step 3: Commit** `docs: Hardcover series comparison 2a — ROADMAP and README`.
