# Phase 2 Slice — Follows & Release Inbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Series follows with an on-demand release check that fills a release inbox, plus want-to-read visibility and dashboard widgets — after fixing the merge/mediaType blockers follows depend on.

**Architecture:** Blockers first: `mergeSeries` repoints `follow` rows, ingest and a startup repair make series `mediaType` consistent. Then a release-check engine (`app/lib/releases.server.ts`) diffs provider `searchWorks` results against known works per active series follow, inserting `release` rows deduped by the existing `(provider, providerRef)` unique index. Routes: `/releases` inbox, `/follows` list, follow controls on the series page, widgets on the dashboard. Everything reuses the existing provider cache/backoff, normalize helpers, and `job_run` tracking.

**Tech Stack:** React Router 8 (fs-routes), Drizzle ORM 0.45 + better-sqlite3, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-07-16-phase-2-releases-design.md`

## Global Constraints

- Node 22 (CI pins it; local may be 24 — don't use >22 APIs).
- Drizzle 0.45 sync driver: `insert(...).returning().all()` — `.returning()` alone does not execute. `.run()` returns better-sqlite3's `{ changes, lastInsertRowid }`.
- Parameterized SQL only; never interpolate user input.
- New migrations via `npx drizzle-kit generate --name=<name>` after editing `app/db/schema.ts` (keeps snapshots true).
- Match existing style: no added comments/docstrings, compact route modules, tests in `tests/*.test.ts` with `createTestDb()` for lib code and the `authedRequest` pattern (see `tests/routes.series.test.ts`) for routes.
- Creator follows are out of scope: every follow this slice touches has `targetType: "series"`, but never assume all rows do — filter on it.
- "Unfollow" is `status: "dropped"`, never row deletion (deleting cascades into `release` rows and loses the never-re-alert guarantee).
- Commit after every task; never push or merge without the user.
- The live DB `data/app.db` at the ROOT checkout (104 series / 777 works) is the acceptance fixture; never launch the app against it before Task 11, which backs it up first.

---

### Task 1: `mergeSeries` repoints follows

**Files:**
- Modify: `app/lib/series.server.ts`
- Test: `tests/series.test.ts`

**Interfaces:**
- Consumes: existing `mergeSeries(db: Db, targetId: number, sourceId: number): void`.
- Produces: same signature; new behavior — a follow on the source series survives the merge. Source-only follow: its `targetId` becomes the target series. Both followed: target's follow wins, the source follow's `release` rows are repointed to the target's follow, the source follow is deleted. (The `(provider, providerRef)` unique index is global, so repointing `followId` can never collide.)

- [ ] **Step 1: Write the failing tests** — append to `tests/series.test.ts`; extend the schema import line to include `follow` and `release`:

```ts
test("mergeSeries repoints a source-only follow", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Target" }).run();
  db.insert(series).values({ name: "Source" }).run();
  const [t] = db.select().from(series).where(eq(series.name, "Target")).all();
  const [s] = db.select().from(series).where(eq(series.name, "Source")).all();
  db.insert(follow).values({ targetType: "series", targetId: s.id }).run();

  mergeSeries(db, t.id, s.id);

  const follows = db.select().from(follow).all();
  expect(follows).toHaveLength(1);
  expect(follows[0].targetType).toBe("series");
  expect(follows[0].targetId).toBe(t.id);
});

test("mergeSeries keeps the target follow and repoints source releases", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Target" }).run();
  db.insert(series).values({ name: "Source" }).run();
  const [t] = db.select().from(series).where(eq(series.name, "Target")).all();
  const [s] = db.select().from(series).where(eq(series.name, "Source")).all();
  const [tf] = db.insert(follow).values({ targetType: "series", targetId: t.id, status: "paused" }).returning().all();
  const [sf] = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().all();
  db.insert(release).values({ followId: sf.id, title: "New Book", provider: "t", providerRef: "R1" }).run();

  mergeSeries(db, t.id, s.id);

  const follows = db.select().from(follow).all();
  expect(follows).toHaveLength(1);
  expect(follows[0].id).toBe(tf.id);
  expect(follows[0].status).toBe("paused");
  const releases = db.select().from(release).all();
  expect(releases).toHaveLength(1);
  expect(releases[0].followId).toBe(tf.id);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — first test finds a follow still pointing at the deleted source id (or a FK error), second finds 2 follows.

- [ ] **Step 3: Implement** — in `app/lib/series.server.ts`, extend the schema import to `import { follow, release, series, seriesWork } from "../db/schema";` and insert into `mergeSeries`, after the `db.delete(seriesWork)...` line and before `db.delete(series)...`:

```ts
    const [targetFollow] = db.select().from(follow)
      .where(and(eq(follow.targetType, "series"), eq(follow.targetId, targetId))).all();
    const [sourceFollow] = db.select().from(follow)
      .where(and(eq(follow.targetType, "series"), eq(follow.targetId, sourceId))).all();
    if (sourceFollow) {
      if (!targetFollow) {
        db.update(follow).set({ targetId }).where(eq(follow.id, sourceFollow.id)).run();
      } else {
        db.update(release).set({ followId: targetFollow.id })
          .where(eq(release.followId, sourceFollow.id)).run();
        db.delete(follow).where(eq(follow.id, sourceFollow.id)).run();
      }
    }
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/series.test.ts`
Expected: PASS (all, including existing merge tests).

- [ ] **Step 5: Commit** (include the spec + this plan file if not yet committed)

```bash
git add app/lib/series.server.ts tests/series.test.ts docs/superpowers
git commit -m "fix: mergeSeries repoints follows and their releases"
```

---

### Task 2: Ingest respects series mediaType

**Files:**
- Modify: `app/lib/catalog.server.ts` (the `if (c.seriesName)` block in `ingestCandidate`)
- Test: `tests/catalog.test.ts`

**Interfaces:**
- Consumes: existing `ingestCandidate(db: Db, c: WorkCandidate): { workId: number; created: boolean }`.
- Produces: same signature; series matching is scoped to the candidate's `mediaType` (default `"book"`), and a newly created series takes that `mediaType`.

- [ ] **Step 1: Write the failing test** — append to `tests/catalog.test.ts` (extend its imports with `series` from `../app/db/schema` and `eq` from `drizzle-orm` if missing):

```ts
test("ingestCandidate keeps book and movie series separate by mediaType", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "MT1", title: "Dune", authors: ["Frank Herbert"],
    isbns: [], seriesName: "Dune",
  });
  ingestCandidate(db, {
    provider: "t", externalId: "MT2", title: "Dune Part Two", authors: [],
    isbns: [], seriesName: "Dune", mediaType: "movie",
  });
  ingestCandidate(db, {
    provider: "t", externalId: "MT3", title: "Dune", authors: [],
    isbns: [], seriesName: "The Dune", mediaType: "movie",
  });
  const rows = db.select().from(series).all().map((s) => s.mediaType).sort();
  expect(rows).toEqual(["book", "movie"]);
});
```

(Third candidate: normalized name matches the movie series → must reuse it, not create a third series. Its title duplicates work "Dune" only in externalId terms — different provider ref, no author match key collision? It has no authors, so `matchKey("Dune")` ≠ `matchKey("Dune", "Frank Herbert")` and a new work is created — fine for this test.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/catalog.test.ts`
Expected: FAIL — all three land in one series (`["book"]`), because matching ignores mediaType.

- [ ] **Step 3: Implement** — replace the series block in `ingestCandidate` with:

```ts
  if (c.seriesName) {
    const mediaType = c.mediaType ?? "book";
    const wanted = normalizeSeriesName(c.seriesName);
    const match = db.select().from(series).all()
      .find((s) => s.mediaType === mediaType && normalizeSeriesName(s.name) === wanted);
    let seriesId: number;
    if (match) {
      seriesId = match.id;
    } else {
      const [s] = db.insert(series).values({ name: c.seriesName, mediaType }).returning().all();
      seriesId = s.id;
    }
    db.insert(seriesWork).values({ seriesId, workId: w.id, position: c.seriesPosition })
      .onConflictDoNothing().run();
  }
```

- [ ] **Step 4: Run the full suite** (this touches the import path)

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/catalog.server.ts tests/catalog.test.ts
git commit -m "fix: series matching and creation at ingest respect mediaType"
```

---

### Task 3: Startup repair restamps series mediaType

**Files:**
- Modify: `app/lib/series.server.ts`, `app/db/client.server.ts`
- Test: `tests/series.test.ts`

**Interfaces:**
- Produces: `restampSeriesMediaTypes(db: Db): number` — for each series whose members' majority `mediaType` differs from the series' own, restamp it; if restamping would collide with an existing `(name, mediaType)` row, merge into that row instead (existing row is the merge target). Ties and empty series are untouched. Returns the number of series changed. Runs at startup before `mergeDuplicateSeries`.

- [ ] **Step 1: Write the failing tests** — append to `tests/series.test.ts` (extend imports: `restampSeriesMediaTypes` from `../app/lib/series.server`, `work` from `../app/db/schema`):

```ts
function mkWork(db: ReturnType<typeof createTestDb>, title: string, mediaType: "book" | "movie", seriesId: number) {
  const [w] = db.insert(work).values({ title, mediaType }).returning().all();
  db.insert(seriesWork).values({ seriesId, workId: w.id }).run();
  return w.id;
}

test("restampSeriesMediaTypes flips a series to its members' majority type", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Mission Impossible" }).returning().all();
  mkWork(db, "MI Fallout", "movie", s.id);
  mkWork(db, "MI Dead Reckoning", "movie", s.id);
  expect(restampSeriesMediaTypes(db)).toBe(1);
  expect(db.select().from(series).all()[0].mediaType).toBe("movie");
  expect(restampSeriesMediaTypes(db)).toBe(0);
});

test("restampSeriesMediaTypes leaves ties and empty series alone", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Mixed" }).returning().all();
  db.insert(series).values({ name: "Empty" }).run();
  mkWork(db, "The Book", "book", s.id);
  mkWork(db, "The Movie", "movie", s.id);
  expect(restampSeriesMediaTypes(db)).toBe(0);
  expect(db.select().from(series).all().map((x) => x.mediaType)).toEqual(["book", "book"]);
});

test("restampSeriesMediaTypes merges into an existing series on name collision", () => {
  const db = createTestDb();
  const [movieSeries] = db.insert(series).values({ name: "Dune", mediaType: "movie" }).returning().all();
  const [bookSeries] = db.insert(series).values({ name: "Dune", mediaType: "book" }).returning().all();
  const wReal = mkWork(db, "Dune Part One", "movie", movieSeries.id);
  const wStray = mkWork(db, "Dune Part Two", "movie", bookSeries.id);
  expect(restampSeriesMediaTypes(db)).toBe(1);
  const remaining = db.select().from(series).all();
  expect(remaining).toHaveLength(1);
  expect(remaining[0].id).toBe(movieSeries.id);
  const linked = db.select().from(seriesWork).where(eq(seriesWork.seriesId, movieSeries.id)).all()
    .map((l) => l.workId).sort();
  expect(linked).toEqual([wReal, wStray].sort());
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — `restampSeriesMediaTypes` is not exported.

- [ ] **Step 3: Implement** — in `app/lib/series.server.ts` (extend the drizzle import with `and` if missing):

```ts
export function restampSeriesMediaTypes(db: Db): number {
  let changed = 0;
  for (const s of db.select().from(series).all()) {
    const counts = db.$client.prepare(
      `SELECT w.media_type t, count(*) n FROM series_work sw
       JOIN work w ON w.id = sw.work_id
       WHERE sw.series_id = ? GROUP BY w.media_type ORDER BY n DESC`,
    ).all(s.id) as { t: "book" | "movie" | "tv" | "podcast"; n: number }[];
    if (!counts.length) continue;
    const top = counts.filter((c) => c.n === counts[0].n);
    if (top.length > 1 || top[0].t === s.mediaType) continue;
    const majority = top[0].t;
    const [collision] = db.select().from(series)
      .where(and(eq(series.name, s.name), eq(series.mediaType, majority))).all();
    if (collision) {
      mergeSeries(db, collision.id, s.id);
    } else {
      db.update(series).set({ mediaType: majority }).where(eq(series.id, s.id)).run();
    }
    changed++;
  }
  return changed;
}
```

In `app/db/client.server.ts`, extend the series import and call it before the duplicate merge in `create()`:

```ts
  const restamped = restampSeriesMediaTypes(db);
  if (restamped > 0) console.log(`restamped ${restamped} series media types`);
  const mergedCount = mergeDuplicateSeries(db);
  if (mergedCount > 0) console.log(`merged ${mergedCount} duplicate series`);
```

(Order matters: restamping first lets `mergeDuplicateSeries` — which keys on normalized-name + mediaType — collapse any normalized-name duplicates the restamp created.)

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/series.server.ts app/db/client.server.ts tests/series.test.ts
git commit -m "feat: startup repair restamps series mediaType from member works"
```

---

### Task 4: Migration 0003 — follow.last_checked_at, release.raw_data

**Files:**
- Modify: `app/db/schema.ts`
- Create (generated): `drizzle/0003_*.sql` + meta snapshot
- Test: `tests/db.test.ts`

**Interfaces:**
- Produces: `follow.lastCheckedAt` (`last_checked_at`, text, nullable) and `release.rawData` (`raw_data`, text, nullable) columns available to later tasks.

- [ ] **Step 1: Write the failing test** — append to `tests/db.test.ts` (extend imports with `follow`, `release` from `../app/db/schema`):

```ts
test("follow.lastCheckedAt and release.rawData round-trip", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "S" }).run();
  const [s] = db.select().from(series).all();
  const [f] = db.insert(follow)
    .values({ targetType: "series", targetId: s.id, lastCheckedAt: "2026-07-16T00:00:00.000Z" })
    .returning().all();
  db.insert(release)
    .values({ followId: f.id, title: "T", provider: "p", providerRef: "r", rawData: "{\"title\":\"T\"}" })
    .run();
  expect(db.select().from(follow).all()[0].lastCheckedAt).toBe("2026-07-16T00:00:00.000Z");
  expect(db.select().from(release).all()[0].rawData).toBe("{\"title\":\"T\"}");
});
```

(If `tests/db.test.ts` doesn't already import `series`/`createTestDb`, add them following the file's existing imports.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/db.test.ts`
Expected: FAIL — TypeScript/runtime error: `lastCheckedAt`/`rawData` unknown.

- [ ] **Step 3: Implement** — in `app/db/schema.ts` add to the `follow` table (after `status`):

```ts
  lastCheckedAt: text("last_checked_at"),
```

and to the `release` table (after `state`):

```ts
  rawData: text("raw_data"),
```

Then generate the migration:

Run: `npx drizzle-kit generate --name=follow_release`
Expected: a new `drizzle/0003_follow_release.sql` containing two `ALTER TABLE ... ADD` statements, plus meta snapshot + journal entry.

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/db.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/db/schema.ts drizzle tests/db.test.ts
git commit -m "feat: add follow.last_checked_at and release.raw_data (migration 0003)"
```

---

### Task 5: Follow helpers + series-page follow UI

**Files:**
- Create: `app/lib/follows.server.ts`
- Modify: `app/routes/_app.series.$id.tsx`
- Test: `tests/follows.test.ts` (new), `tests/routes.series.test.ts`

**Interfaces:**
- Produces (in `app/lib/follows.server.ts`):
  - `type FollowStatus = "active" | "paused" | "dropped"` and `const FOLLOW_STATUSES: readonly FollowStatus[]`
  - `getSeriesFollow(db: Db, seriesId: number)` → the follow row or `null`
  - `setSeriesFollowStatus(db: Db, seriesId: number, status: FollowStatus): void` — upsert keyed on `("series", seriesId)`
  - `suggestedFollows(db: Db, limit = 5): { seriesId: number; name: string; readCount: number }[]` — series with ≥ 2 `read` works and no follow row, most-read first
- Produces (route): series loader returns `follow` (row or `null`); action accepts `intent=follow` with `status` ∈ FOLLOW_STATUSES.

- [ ] **Step 1: Write the failing lib tests** — create `tests/follows.test.ts`:

```ts
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { follow, series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus, suggestedFollows } from "../app/lib/follows.server";

function seed(db: ReturnType<typeof createTestDb>, seriesName: string, readCount: number) {
  for (let i = 1; i <= readCount; i++) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `${seriesName}-${i}`, title: `${seriesName} ${i}`,
      authors: [], isbns: [], seriesName, seriesPosition: i,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  return db.select().from(series).all().find((s) => s.name === seriesName)!.id;
}

test("setSeriesFollowStatus upserts and getSeriesFollow reads back", () => {
  const db = createTestDb();
  const sid = seed(db, "Dresden", 2);
  expect(getSeriesFollow(db, sid)).toBeNull();
  setSeriesFollowStatus(db, sid, "active");
  expect(getSeriesFollow(db, sid)?.status).toBe("active");
  setSeriesFollowStatus(db, sid, "paused");
  expect(getSeriesFollow(db, sid)?.status).toBe("paused");
  expect(db.select().from(follow).all()).toHaveLength(1);
});

test("suggestedFollows needs 2+ read works and no follow row", () => {
  const db = createTestDb();
  seed(db, "OneRead", 1);
  const big = seed(db, "BigSeries", 3);
  const dismissed = seed(db, "Dismissed", 2);
  setSeriesFollowStatus(db, dismissed, "dropped");
  const s = suggestedFollows(db);
  expect(s.map((x) => x.name)).toEqual(["BigSeries"]);
  expect(s[0].seriesId).toBe(big);
  expect(s[0].readCount).toBe(3);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/follows.test.ts`
Expected: FAIL — module `app/lib/follows.server.ts` doesn't exist.

- [ ] **Step 3: Implement** — create `app/lib/follows.server.ts`:

```ts
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { follow } from "../db/schema";

export const FOLLOW_STATUSES = ["active", "paused", "dropped"] as const;
export type FollowStatus = (typeof FOLLOW_STATUSES)[number];

export function getSeriesFollow(db: Db, seriesId: number) {
  const [row] = db.select().from(follow)
    .where(and(eq(follow.targetType, "series"), eq(follow.targetId, seriesId))).all();
  return row ?? null;
}

export function setSeriesFollowStatus(db: Db, seriesId: number, status: FollowStatus): void {
  const existing = getSeriesFollow(db, seriesId);
  if (existing) {
    db.update(follow).set({ status, updatedAt: new Date().toISOString() })
      .where(eq(follow.id, existing.id)).run();
  } else {
    db.insert(follow).values({ targetType: "series", targetId: seriesId, status }).run();
  }
}

export function suggestedFollows(db: Db, limit = 5) {
  return db.$client.prepare(
    `SELECT s.id seriesId, s.name, count(*) readCount
     FROM series s
     JOIN series_work sw ON sw.series_id = s.id
     JOIN library_entry le ON le.work_id = sw.work_id AND le.status = 'read'
     WHERE NOT EXISTS (SELECT 1 FROM follow f WHERE f.target_type = 'series' AND f.target_id = s.id)
     GROUP BY s.id, s.name
     HAVING count(*) >= 2
     ORDER BY count(*) DESC, s.name
     LIMIT ?`,
  ).all(limit) as { seriesId: number; name: string; readCount: number }[];
}
```

- [ ] **Step 4: Run lib tests**

Run: `npx vitest run tests/follows.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing route test** — append to `tests/routes.series.test.ts` (add `import { getSeriesFollow } from "../app/lib/follows.server";` and extend the schema import with `follow` if needed):

```ts
test("follow intent creates and updates a series follow", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "F1", title: "Storm Front", authors: [], isbns: [], seriesName: "Dresden Follow" });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Dresden Follow");
  const { action } = await import("../app/routes/_app.series.$id");
  const post = async (status: string) => {
    const form = new FormData();
    form.set("intent", "follow");
    form.set("status", status);
    return (await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    })) as Response;
  };
  const res = await post("active");
  expect(res.status).toBe(302);
  expect(getSeriesFollow(db, s.id)?.status).toBe("active");
  await post("dropped");
  expect(getSeriesFollow(db, s.id)?.status).toBe("dropped");
  let caught: any;
  try { await post("nonsense"); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});
```

Run: `npx vitest run tests/routes.series.test.ts`
Expected: FAIL — action 400s on `intent=follow`.

- [ ] **Step 6: Implement the route** — in `app/routes/_app.series.$id.tsx`:

Loader: add follow to the returned object —

```ts
  return { ...seriesProgress(db, Number(params.id)), otherSeries, follow: getSeriesFollow(db, Number(params.id)) };
```

Action: replace the single-intent guard with —

```ts
  const intent = String(form.get("intent"));
  if (intent === "follow") {
    const status = String(form.get("status"));
    if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) {
      throw new Response("bad status", { status: 400 });
    }
    const seriesId = Number(params.id);
    const [s] = getDb().select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    setSeriesFollowStatus(getDb(), seriesId, status as FollowStatus);
    return redirect(`/series/${seriesId}`);
  }
  if (intent !== "merge") throw new Response("bad intent", { status: 400 });
```

Imports: `import { eq, ne } from "drizzle-orm";` and `import { FOLLOW_STATUSES, getSeriesFollow, setSeriesFollowStatus, type FollowStatus } from "../lib/follows.server";`

Component: after the `<p>` progress line, add —

```tsx
      <Form method="post">
        <input type="hidden" name="intent" value="follow" />
        {p.follow && p.follow.status !== "dropped" ? (
          <>
            <select name="status" defaultValue={p.follow.status}>
              {["active", "paused", "dropped"].map((s) => <option key={s}>{s}</option>)}
            </select>{" "}
            <button type="submit">Update follow</button>
          </>
        ) : (
          <>
            <input type="hidden" name="status" value="active" />
            <button type="submit">Follow</button>
          </>
        )}
      </Form>
```

- [ ] **Step 7: Run the full suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add app/lib/follows.server.ts app/routes/_app.series.\$id.tsx tests/follows.test.ts tests/routes.series.test.ts
git commit -m "feat: series follows — helpers, suggestions query, series-page UI"
```

---

### Task 6: Release-check engine

**Files:**
- Create: `app/lib/releases.server.ts`
- Test: `tests/releases.test.ts` (new)

**Interfaces:**
- Consumes: `findWorkByMatchKey(db, key)` from catalog.server, `matchKey`/`normalizeSeriesName` from normalize, `MetadataProvider`/`WorkCandidate` from providers/types.
- Produces (all in `app/lib/releases.server.ts`):
  - `type ReleaseCheckStats = { checked: number; found: number; failures: number }`
  - `runReleaseCheck(db: Db, providers: MetadataProvider[]): Promise<ReleaseCheckStats>` — job_run-tracked check of every `active` series follow; per-follow failures isolated.
  - `lastReleaseCheckAt(db: Db): string | null` — finishedAt of the newest successful `release_check` job.
  - `isReleaseCheckStale(db: Db): boolean` — no successful check in the last 7 days.
  - `maybeStartBackgroundReleaseCheck(db: Db, providers: MetadataProvider[]): boolean` — fire-and-forget `runReleaseCheck` when stale and not already running (a `running` job_run younger than 10 minutes counts as running); returns whether it started one.

- [ ] **Step 1: Write the failing tests** — create `tests/releases.test.ts`:

```ts
import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import { follow, jobRun, release, series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import {
  isReleaseCheckStale, lastReleaseCheckAt, maybeStartBackgroundReleaseCheck, runReleaseCheck,
} from "../app/lib/releases.server";
import type { MetadataProvider, WorkCandidate } from "../app/providers/types";

function stub(results: WorkCandidate[]): MetadataProvider {
  return { name: "stub", async searchWorks() { return results; }, async lookupByIsbn() { return null; } };
}

function seedDresden(db: ReturnType<typeof createTestDb>) {
  for (const [i, title] of ["Storm Front", "Fool Moon"].entries()) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `D${i}`, title, authors: ["Jim Butcher"],
      isbns: [], seriesName: "The Dresden Files", seriesPosition: i + 1,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const s = db.select().from(series).all().find((x) => x.name === "The Dresden Files")!;
  setSeriesFollowStatus(db, s.id, "active");
  return s.id;
}

const twelveMonths: WorkCandidate = {
  provider: "stub", externalId: "N1", title: "Twelve Months", authors: ["Jim Butcher"],
  isbns: [], seriesName: "The Dresden Files", firstPublicationYear: 2026,
};

test("runReleaseCheck inserts a release for an unknown series entry", async () => {
  const db = createTestDb();
  seedDresden(db);
  const stats = await runReleaseCheck(db, [stub([twelveMonths])]);
  expect(stats).toEqual({ checked: 1, found: 1, failures: 0 });
  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].title).toBe("Twelve Months");
  expect(rows[0].state).toBe("new");
  expect(rows[0].providerRef).toBe("N1");
  expect(rows[0].publicationDate).toBe("2026");
  expect(JSON.parse(rows[0].rawData!).title).toBe("Twelve Months");
  const [f] = db.select().from(follow).all();
  expect(f.lastCheckedAt).not.toBeNull();
  expect(lastReleaseCheckAt(db)).not.toBeNull();
  expect(isReleaseCheckStale(db)).toBe(false);
});

test("runReleaseCheck filters known works, wrong authors, wrong mediaType, unrelated titles", async () => {
  const db = createTestDb();
  seedDresden(db);
  const noise: WorkCandidate[] = [
    { provider: "stub", externalId: "K1", title: "Storm Front", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
    { provider: "stub", externalId: "K2", title: "Dresden Files Encyclopedia", authors: ["Somebody Else"], isbns: [] },
    { provider: "stub", externalId: "K3", title: "The Dresden Files Movie", authors: ["Jim Butcher"], isbns: [], mediaType: "movie" },
    { provider: "stub", externalId: "K4", title: "Completely Unrelated", authors: ["Jim Butcher"], isbns: [] },
  ];
  const stats = await runReleaseCheck(db, [stub(noise)]);
  expect(stats.found).toBe(0);
  expect(db.select().from(release).all()).toHaveLength(0);
});

test("a second run and dismissed rows never duplicate or re-alert", async () => {
  const db = createTestDb();
  seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  db.update(release).set({ state: "dismissed" }).where(eq(release.title, "Twelve Months")).run();
  const stats = await runReleaseCheck(db, [stub([twelveMonths])]);
  expect(stats.found).toBe(0);
  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].state).toBe("dismissed");
});

test("paused and dropped follows are skipped", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  setSeriesFollowStatus(db, sid, "paused");
  const stats = await runReleaseCheck(db, [stub([twelveMonths])]);
  expect(stats).toEqual({ checked: 0, found: 0, failures: 0 });
});

test("a provider failure on one follow doesn't fail the run", async () => {
  const db = createTestDb();
  seedDresden(db);
  for (let i = 1; i <= 2; i++) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `V${i}`, title: `Vlad ${i}`, authors: ["Steven Brust"],
      isbns: [], seriesName: "Vlad Taltos", seriesPosition: i,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const vlad = db.select().from(series).all().find((x) => x.name === "Vlad Taltos")!;
  setSeriesFollowStatus(db, vlad.id, "active");
  const flaky: MetadataProvider = {
    name: "flaky",
    async searchWorks({ title }) {
      if (title.toLowerCase().includes("vlad")) throw new Error("boom");
      return [twelveMonths];
    },
    async lookupByIsbn() { return null; },
  };
  const stats = await runReleaseCheck(db, [flaky]);
  expect(stats.checked).toBe(1);
  expect(stats.found).toBe(1);
  expect(stats.failures).toBe(1);
  const [run] = db.select().from(jobRun).all();
  expect(run.status).toBe("done");
  expect(JSON.parse(run.summary!)).toEqual({ checked: 1, found: 1, failures: 1 });
});

test("maybeStartBackgroundReleaseCheck starts only when stale and not running", async () => {
  const db = createTestDb();
  seedDresden(db);
  expect(isReleaseCheckStale(db)).toBe(true);
  expect(maybeStartBackgroundReleaseCheck(db, [stub([])])).toBe(true);
  expect(maybeStartBackgroundReleaseCheck(db, [stub([])])).toBe(false);
  await new Promise((r) => setTimeout(r, 10));
  expect(isReleaseCheckStale(db)).toBe(false);
  expect(maybeStartBackgroundReleaseCheck(db, [stub([])])).toBe(false);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/releases.test.ts`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Implement** — create `app/lib/releases.server.ts`:

```ts
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { follow, jobRun, release, series } from "../db/schema";
import type { MetadataProvider, WorkCandidate } from "../providers/types";
import { findWorkByMatchKey } from "./catalog.server";
import { matchKey, normalizeSeriesName } from "./normalize";

export type ReleaseCheckStats = { checked: number; found: number; failures: number };

function seriesAuthors(db: Db, seriesId: number): string[] {
  return (db.$client.prepare(
    `SELECT c.name, count(*) n FROM series_work sw
     JOIN work_creator wc ON wc.work_id = sw.work_id AND wc.role = 'author'
     JOIN creator c ON c.id = wc.creator_id
     WHERE sw.series_id = ? GROUP BY c.name ORDER BY n DESC, c.name LIMIT 3`,
  ).all(seriesId) as { name: string }[]).map((r) => r.name);
}

function isSeriesEntry(
  c: WorkCandidate,
  s: { name: string; mediaType: string },
  authors: string[],
): boolean {
  if ((c.mediaType ?? "book") !== s.mediaType) return false;
  const wanted = new Set(authors.map((a) => normalizeSeriesName(a)));
  if (!c.authors.some((a) => wanted.has(normalizeSeriesName(a)))) return false;
  const sname = normalizeSeriesName(s.name);
  return (!!c.seriesName && normalizeSeriesName(c.seriesName) === sname)
    || normalizeSeriesName(c.title).includes(sname);
}

async function checkFollow(
  db: Db,
  f: { id: number; targetId: number },
  providers: MetadataProvider[],
): Promise<number> {
  const [s] = db.select().from(series).where(eq(series.id, f.targetId)).all();
  if (!s) return 0;
  const authors = seriesAuthors(db, s.id);
  const candidates: WorkCandidate[] = [];
  for (const p of providers) {
    candidates.push(...(await p.searchWorks({ title: s.name, author: authors[0] })));
  }
  let found = 0;
  const seen = new Set<string>();
  for (const c of candidates) {
    const ref = `${c.provider}|${c.externalId}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    if (!isSeriesEntry(c, s, authors)) continue;
    if (findWorkByMatchKey(db, matchKey(c.title, c.authors[0]))) continue;
    const res = db.insert(release).values({
      followId: f.id,
      title: c.title,
      provider: c.provider,
      providerRef: c.externalId,
      publicationDate: c.firstPublicationYear ? String(c.firstPublicationYear) : null,
      rawData: JSON.stringify(c),
    }).onConflictDoNothing().run();
    if (res.changes > 0) found++;
  }
  db.update(follow).set({ lastCheckedAt: new Date().toISOString() }).where(eq(follow.id, f.id)).run();
  return found;
}

export async function runReleaseCheck(db: Db, providers: MetadataProvider[]): Promise<ReleaseCheckStats> {
  const [run] = db.insert(jobRun).values({ type: "release_check" }).returning().all();
  const stats: ReleaseCheckStats = { checked: 0, found: 0, failures: 0 };
  try {
    const active = db.select().from(follow)
      .where(and(eq(follow.targetType, "series"), eq(follow.status, "active"))).all();
    for (const f of active) {
      try {
        stats.found += await checkFollow(db, f, providers);
        stats.checked++;
      } catch {
        stats.failures++;
      }
    }
  } catch (e) {
    db.update(jobRun).set({ status: "failed", summary: String(e), finishedAt: new Date().toISOString() })
      .where(eq(jobRun.id, run.id)).run();
    throw e;
  }
  db.update(jobRun).set({ status: "done", summary: JSON.stringify(stats), finishedAt: new Date().toISOString() })
    .where(eq(jobRun.id, run.id)).run();
  return stats;
}

export function lastReleaseCheckAt(db: Db): string | null {
  const [row] = db.$client.prepare(
    `SELECT finished_at f FROM job_run WHERE type = 'release_check' AND status = 'done'
     ORDER BY finished_at DESC LIMIT 1`,
  ).all() as { f: string }[];
  return row?.f ?? null;
}

export function isReleaseCheckStale(db: Db): boolean {
  const last = lastReleaseCheckAt(db);
  return !last || last < new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
}

function isReleaseCheckRunning(db: Db): boolean {
  const [row] = db.$client.prepare(
    `SELECT 1 x FROM job_run WHERE type = 'release_check' AND status = 'running'
     AND started_at > datetime('now', '-10 minutes') LIMIT 1`,
  ).all() as { x: number }[];
  return !!row;
}

export function maybeStartBackgroundReleaseCheck(db: Db, providers: MetadataProvider[]): boolean {
  if (!isReleaseCheckStale(db) || isReleaseCheckRunning(db)) return false;
  void runReleaseCheck(db, providers).catch((e) => console.error("release check failed:", e));
  return true;
}
```

(No double-start race: `runReleaseCheck` inserts its `running` job_run row synchronously — better-sqlite3 — before its first `await`.)

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/releases.server.ts tests/releases.test.ts
git commit -m "feat: release-check engine with conservative filters and job tracking"
```

---

### Task 7: Release inbox route + add-to-library

**Files:**
- Modify: `app/lib/releases.server.ts`
- Create: `app/routes/_app.releases.tsx`
- Test: `tests/releases.test.ts`, `tests/routes.releases.test.ts` (new)

**Interfaces:**
- Consumes: `ingestCandidate`, `upsertLibraryEntry` from catalog.server; `runReleaseCheck`, `lastReleaseCheckAt` from Task 6; `getProviders` from providers/index.server.
- Produces:
  - `addReleaseToLibrary(db: Db, releaseId: number): number` (in releases.server.ts) — ingests the stored candidate **without its seriesName** (avoids forking a provider-named series), links the work to the followed series, creates a `want_to_read` entry only if none exists, marks the release `added`, returns the workId. Throws `Error` on missing release/payload.
  - `listReleases(db: Db)` (in releases.server.ts) — releases joined to series, `new` first then seen/added/dismissed, newest first within state: `{ id, title, publicationDate, provider, state, seriesId, seriesName }[]`.
  - Route `/releases` with actions: `intent=check`; `intent=seen|dismiss|add` + `releaseId`; `intent=seen_all`.

- [ ] **Step 1: Write the failing lib tests** — append to `tests/releases.test.ts` (extend imports with `addReleaseToLibrary`, `listReleases`, and `libraryEntry`, `seriesWork`, `work` from schema):

```ts
test("addReleaseToLibrary creates work, series link, want_to_read entry", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const [r] = db.select().from(release).all();
  const workId = addReleaseToLibrary(db, r.id);
  const [w] = db.select().from(work).where(eq(work.id, workId)).all();
  expect(w.title).toBe("Twelve Months");
  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, workId)).all())
    .toEqual([expect.objectContaining({ seriesId: sid })]);
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
  expect(entry.status).toBe("want_to_read");
  expect(db.select().from(release).all()[0].state).toBe("added");
  expect(db.select().from(series).all()).toHaveLength(1);
});

test("addReleaseToLibrary links an existing work without downgrading its status", async () => {
  const db = createTestDb();
  seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const { workId } = ingestCandidate(db, {
    provider: "other", externalId: "X9", title: "Twelve Months", authors: ["Jim Butcher"], isbns: [],
  });
  upsertLibraryEntry(db, workId, { status: "read" });
  const [r] = db.select().from(release).all();
  expect(addReleaseToLibrary(db, r.id)).toBe(workId);
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
  expect(entry.status).toBe("read");
});

test("listReleases orders new first", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [f] = db.select().from(follow).all();
  db.insert(release).values({ followId: f.id, title: "Old", provider: "s", providerRef: "a", state: "dismissed" }).run();
  db.insert(release).values({ followId: f.id, title: "Fresh", provider: "s", providerRef: "b" }).run();
  const rows = listReleases(db);
  expect(rows.map((r) => r.title)).toEqual(["Fresh", "Old"]);
  expect(rows[0].seriesName).toBe("The Dresden Files");
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/releases.test.ts`
Expected: FAIL — `addReleaseToLibrary`/`listReleases` not exported.

- [ ] **Step 3: Implement lib additions** — in `app/lib/releases.server.ts`, extend schema imports with `libraryEntry`, `seriesWork` and catalog imports with `ingestCandidate`, `upsertLibraryEntry`:

```ts
export function addReleaseToLibrary(db: Db, releaseId: number): number {
  const [r] = db.select().from(release).where(eq(release.id, releaseId)).all();
  if (!r) throw new Error("release not found");
  if (!r.rawData) throw new Error("release has no payload");
  const [f] = db.select().from(follow).where(eq(follow.id, r.followId)).all();
  if (!f) throw new Error("release not found");
  const { seriesName: _sn, seriesPosition, ...bare } = JSON.parse(r.rawData) as WorkCandidate;
  return db.transaction(() => {
    const { workId } = ingestCandidate(db, bare as WorkCandidate);
    db.insert(seriesWork).values({ seriesId: f.targetId, workId, position: seriesPosition ?? null })
      .onConflictDoNothing().run();
    const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
    if (!entry) upsertLibraryEntry(db, workId, { status: "want_to_read" });
    db.update(release).set({ state: "added", updatedAt: new Date().toISOString() })
      .where(eq(release.id, releaseId)).run();
    return workId;
  });
}

export function listReleases(db: Db) {
  return db.$client.prepare(
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.state,
            s.id seriesId, s.name seriesName
     FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'series'
     JOIN series s ON s.id = f.target_id
     ORDER BY CASE r.state WHEN 'new' THEN 0 WHEN 'seen' THEN 1 WHEN 'added' THEN 2 ELSE 3 END,
              r.created_at DESC, r.id DESC`,
  ).all() as {
    id: number; title: string; publicationDate: string | null; provider: string;
    state: "new" | "seen" | "added" | "dismissed"; seriesId: number; seriesName: string;
  }[];
}
```

Run: `npx vitest run tests/releases.test.ts` — Expected: PASS.

- [ ] **Step 4: Write the failing route test** — create `tests/routes.releases.test.ts`:

```ts
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { libraryEntry, release, series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

function seedFollowedDune() {
  const db = getDb();
  for (const [i, title] of ["Dune", "Dune Messiah"].entries()) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `E${i}`, title, authors: ["Frank Herbert"],
      isbns: [], seriesName: "Dune Chronicles", seriesPosition: i + 1,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const s = db.select().from(series).all().find((x) => x.name === "Dune Chronicles")!;
  setSeriesFollowStatus(db, s.id, "active");
  return s.id;
}

async function post(form: Record<string, string>) {
  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  for (const [k, v] of Object.entries(form)) fd.set(k, v);
  return (await (action as any)({
    request: await authedRequest("http://x/releases", { method: "POST", body: fd }),
  })) as Response;
}

test("check → loader lists new releases → seen/dismiss/add lifecycle", async () => {
  const db = getDb();
  seedFollowedDune();
  const res = await post({ intent: "check" });
  expect(res.status).toBe(302);
  const { loader } = await import("../app/routes/_app.releases");
  const data = await (loader as any)({ request: await authedRequest("http://x/releases") });
  const titles = data.rows.map((r: any) => r.title);
  expect(titles).toContain("Children of Dune");
  const target = data.rows.find((r: any) => r.title === "Children of Dune");

  await post({ intent: "seen", releaseId: String(target.id) });
  expect(db.select().from(release).where(eq(release.id, target.id)).all()[0].state).toBe("seen");

  await post({ intent: "add", releaseId: String(target.id) });
  const [r] = db.select().from(release).where(eq(release.id, target.id)).all();
  expect(r.state).toBe("added");
  const entries = db.select().from(libraryEntry).all();
  expect(entries.some((e) => e.status === "want_to_read")).toBe(true);

  const other = data.rows.find((row: any) => row.title !== "Children of Dune");
  if (other) {
    await post({ intent: "dismiss", releaseId: String(other.id) });
    expect(db.select().from(release).where(eq(release.id, other.id)).all()[0].state).toBe("dismissed");
  }

  let caught: any;
  try { await post({ intent: "add", releaseId: "abc" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
  try { await post({ intent: "nonsense" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});
```

(The fixture provider returns the three Dune books for any "dune" search; `Dune`/`Dune Messiah` are known works, so `Children of Dune` — and after Task 10 also `God Emperor of Dune` — become releases.)

Run: `npx vitest run tests/routes.releases.test.ts`
Expected: FAIL — route module doesn't exist.

- [ ] **Step 5: Implement the route** — create `app/routes/_app.releases.tsx`:

```tsx
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.releases";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.server";
import { release } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import {
  addReleaseToLibrary, lastReleaseCheckAt, listReleases, runReleaseCheck,
} from "../lib/releases.server";
import { getProviders } from "../providers/index.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  return { rows: listReleases(db), lastCheckedAt: lastReleaseCheckAt(db) };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  if (intent === "check") {
    await runReleaseCheck(db, getProviders(db));
    return redirect("/releases");
  }
  if (intent === "seen_all") {
    db.update(release).set({ state: "seen", updatedAt: new Date().toISOString() })
      .where(eq(release.state, "new")).run();
    return redirect("/releases");
  }
  const releaseId = Number(form.get("releaseId"));
  if (!Number.isInteger(releaseId)) throw new Response("bad release", { status: 400 });
  if (intent === "seen" || intent === "dismiss") {
    const state = intent === "seen" ? "seen" : "dismissed";
    db.update(release).set({ state, updatedAt: new Date().toISOString() })
      .where(eq(release.id, releaseId)).run();
    return redirect("/releases");
  }
  if (intent === "add") {
    try {
      addReleaseToLibrary(db, releaseId);
    } catch {
      throw new Response("release not found", { status: 404 });
    }
    return redirect("/releases");
  }
  throw new Response("bad intent", { status: 400 });
}

export default function Releases() {
  const { rows, lastCheckedAt } = useLoaderData<typeof loader>();
  return (
    <div>
      <h1>Releases</h1>
      <Form method="post">
        <input type="hidden" name="intent" value="check" />
        <button type="submit">Check for new releases</button>{" "}
        <span>{lastCheckedAt ? `last checked ${lastCheckedAt.slice(0, 10)}` : "never checked"}</span>
      </Form>
      {rows.some((r) => r.state === "new") ? (
        <Form method="post">
          <input type="hidden" name="intent" value="seen_all" />
          <button type="submit">Mark all seen</button>
        </Form>
      ) : null}
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <strong>{r.title}</strong> — <Link to={`/series/${r.seriesId}`}>{r.seriesName}</Link>
            {r.publicationDate ? ` (${r.publicationDate})` : ""} · {r.provider} · {r.state}
            {r.state === "new" || r.state === "seen" ? (
              <Form method="post" style={{ display: "inline" }}>
                <input type="hidden" name="releaseId" value={r.id} />
                {r.state === "new" ? <button name="intent" value="seen" type="submit">Seen</button> : null}{" "}
                <button name="intent" value="add" type="submit">Add</button>{" "}
                <button name="intent" value="dismiss" type="submit">Dismiss</button>
              </Form>
            ) : null}
          </li>
        ))}
      </ul>
      {rows.length === 0 ? <p>No releases yet. Follow some series, then check.</p> : null}
    </div>
  );
}
```

- [ ] **Step 6: Run the full suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add app/lib/releases.server.ts app/routes/_app.releases.tsx tests/releases.test.ts tests/routes.releases.test.ts
git commit -m "feat: release inbox route with seen/dismiss/add lifecycle"
```

---

### Task 8: `/follows` page + nav links with new-release badge

**Files:**
- Create: `app/routes/_app.follows.tsx`
- Modify: `app/routes/_app.tsx`, `app/lib/follows.server.ts`
- Test: `tests/routes.follows.test.ts` (new)

**Interfaces:**
- Consumes: `FOLLOW_STATUSES`, `suggestedFollows` (unused here but same module), `lastReleaseCheckAt`, `runReleaseCheck`, `getProviders`.
- Produces:
  - `listSeriesFollows(db: Db): { id: number; status: string; lastCheckedAt: string | null; seriesId: number; seriesName: string }[]` in follows.server.ts (active first, then paused, then dropped; alphabetical within status).
  - `newReleaseCount(db: Db): number` in `app/lib/releases.server.ts`.
  - Route `/follows`: loader `{ rows, lastCheckedAt }`; action `intent=status` (followId + status) and `intent=check`.
  - `_app.tsx` loader returns `{ newReleases: number }`; nav gains Follows and Releases links, Releases showing the count when > 0.

- [ ] **Step 1: Write the failing tests** — create `tests/routes.follows.test.ts`:

```ts
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { follow, series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

test("follows loader lists follows; status action updates them", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "FL1", title: "Book A", authors: [], isbns: [], seriesName: "Series A" });
  ingestCandidate(db, { provider: "t", externalId: "FL2", title: "Book B", authors: [], isbns: [], seriesName: "Series B" });
  const all = db.select().from(series).all();
  const a = all.find((s) => s.name === "Series A")!;
  const b = all.find((s) => s.name === "Series B")!;
  setSeriesFollowStatus(db, a.id, "active");
  setSeriesFollowStatus(db, b.id, "paused");

  const { loader, action } = await import("../app/routes/_app.follows");
  const data = await (loader as any)({ request: await authedRequest("http://x/follows") });
  expect(data.rows.map((r: any) => r.seriesName)).toEqual(["Series A", "Series B"]);

  const [bf] = db.select().from(follow).all().filter((f) => f.targetId === b.id);
  const fd = new FormData();
  fd.set("intent", "status");
  fd.set("followId", String(bf.id));
  fd.set("status", "active");
  const res = (await (action as any)({
    request: await authedRequest("http://x/follows", { method: "POST", body: fd }),
  })) as Response;
  expect(res.status).toBe(302);
  expect(db.select().from(follow).all().find((f) => f.id === bf.id)?.status).toBe("active");

  const bad = new FormData();
  bad.set("intent", "status");
  bad.set("followId", String(bf.id));
  bad.set("status", "nope");
  let caught: any;
  try {
    await (action as any)({ request: await authedRequest("http://x/follows", { method: "POST", body: bad }) });
  } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});

test("app layout loader exposes new-release count", async () => {
  const { loader } = await import("../app/routes/_app");
  const data = await (loader as any)({ request: await authedRequest("http://x/") });
  expect(typeof data.newReleases).toBe("number");
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/routes.follows.test.ts`
Expected: FAIL — `_app.follows` doesn't exist; `_app` loader returns null.

- [ ] **Step 3: Implement** —

`app/lib/follows.server.ts`, add:

```ts
export function listSeriesFollows(db: Db) {
  return db.$client.prepare(
    `SELECT f.id, f.status, f.last_checked_at lastCheckedAt, s.id seriesId, s.name seriesName
     FROM follow f JOIN series s ON s.id = f.target_id
     WHERE f.target_type = 'series'
     ORDER BY CASE f.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, s.name`,
  ).all() as { id: number; status: string; lastCheckedAt: string | null; seriesId: number; seriesName: string }[];
}
```

`app/lib/releases.server.ts`, add:

```ts
export function newReleaseCount(db: Db): number {
  const [row] = db.$client.prepare(`SELECT count(*) n FROM release WHERE state = 'new'`).all() as { n: number }[];
  return row.n;
}
```

Create `app/routes/_app.follows.tsx`:

```tsx
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.follows";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.server";
import { follow } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { FOLLOW_STATUSES, listSeriesFollows, type FollowStatus } from "../lib/follows.server";
import { lastReleaseCheckAt, runReleaseCheck } from "../lib/releases.server";
import { getProviders } from "../providers/index.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  return { rows: listSeriesFollows(db), lastCheckedAt: lastReleaseCheckAt(db) };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  if (intent === "check") {
    await runReleaseCheck(db, getProviders(db));
    return redirect("/releases");
  }
  if (intent !== "status") throw new Response("bad intent", { status: 400 });
  const followId = Number(form.get("followId"));
  const status = String(form.get("status"));
  if (!Number.isInteger(followId)) throw new Response("bad follow", { status: 400 });
  if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) {
    throw new Response("bad status", { status: 400 });
  }
  db.update(follow).set({ status: status as FollowStatus, updatedAt: new Date().toISOString() })
    .where(eq(follow.id, followId)).run();
  return redirect("/follows");
}

export default function Follows() {
  const { rows, lastCheckedAt } = useLoaderData<typeof loader>();
  return (
    <div>
      <h1>Follows</h1>
      <Form method="post">
        <input type="hidden" name="intent" value="check" />
        <button type="submit">Check for new releases</button>{" "}
        <span>{lastCheckedAt ? `last checked ${lastCheckedAt.slice(0, 10)}` : "never checked"}</span>
      </Form>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <Link to={`/series/${r.seriesId}`}>{r.seriesName}</Link>
            {r.lastCheckedAt ? ` · checked ${r.lastCheckedAt.slice(0, 10)}` : ""}{" "}
            <Form method="post" style={{ display: "inline" }}>
              <input type="hidden" name="intent" value="status" />
              <input type="hidden" name="followId" value={r.id} />
              <select name="status" defaultValue={r.status}>
                {["active", "paused", "dropped"].map((s) => <option key={s}>{s}</option>)}
              </select>{" "}
              <button type="submit">Update</button>
            </Form>
          </li>
        ))}
      </ul>
      {rows.length === 0 ? <p>No follows yet. Follow a series from its page.</p> : null}
    </div>
  );
}
```

Modify `app/routes/_app.tsx`:

```tsx
import { Link, Outlet, useLoaderData } from "react-router";
import type { Route } from "./+types/_app";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { newReleaseCount } from "../lib/releases.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  return { newReleases: newReleaseCount(getDb()) };
}

export default function AppLayout() {
  const { newReleases } = useLoaderData<typeof loader>();
  return (
    <div>
      <nav>
        <Link to="/">Library</Link> <Link to="/add">Add</Link>{" "}
        <Link to="/import">Import</Link> <Link to="/follows">Follows</Link>{" "}
        <Link to="/releases">Releases{newReleases > 0 ? ` (${newReleases})` : ""}</Link>{" "}
        <a href="/export?format=json">Export</a>
      </nav>
      <Outlet />
    </div>
  );
}
```

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/follows.server.ts app/lib/releases.server.ts app/routes/_app.follows.tsx app/routes/_app.tsx tests/routes.follows.test.ts
git commit -m "feat: follows page and nav with new-release badge"
```

---

### Task 9: Dashboard widgets + staleness auto-check

**Files:**
- Create: `app/lib/dashboard.server.ts`
- Modify: `app/routes/_app._index.tsx`
- Test: `tests/dashboard.test.ts` (new)

**Interfaces:**
- Consumes: `seriesProgress` (series.server), `suggestedFollows`/`setSeriesFollowStatus` (follows.server), `latestNewReleases`/`newReleaseCount`/`lastReleaseCheckAt`/`maybeStartBackgroundReleaseCheck` (releases.server, `latestNewReleases` added here), `getProviders`.
- Produces (in `app/lib/dashboard.server.ts`):
  - `nextUpWidget(db: Db, limit = 5): { seriesId: number; seriesName: string; workId: number; title: string }[]` — next unread work per active series follow, most recently read series first.
  - `recentWantToRead(db: Db, limit = 5): { workId: number; title: string; updatedAt: string }[]`
- Produces (in `app/lib/releases.server.ts`): `latestNewReleases(db: Db, limit = 5): { id: number; title: string; seriesName: string }[]`
- Dashboard loader returns `widgets: { nextUp, releases: { count, latest, lastCheckedAt }, suggestions, wantToRead }` alongside existing `rows`; dashboard action handles `intent=follow|dismiss` + `seriesId` from the suggestions widget; loader fire-and-forgets `maybeStartBackgroundReleaseCheck`.

- [ ] **Step 1: Write the failing tests** — create `tests/dashboard.test.ts`:

```ts
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { createTestDb, getDb } from "../app/db/client.server";
import { follow, release, series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { nextUpWidget, recentWantToRead } from "../app/lib/dashboard.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { latestNewReleases, runReleaseCheck } from "../app/lib/releases.server";
import type { WorkCandidate } from "../app/providers/types";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

function seedSeries(db: ReturnType<typeof createTestDb>, name: string, titles: string[], readUpTo: number) {
  for (const [i, title] of titles.entries()) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `${name}-${i}`, title, authors: [], isbns: [],
      seriesName: name, seriesPosition: i + 1,
    });
    if (i < readUpTo) upsertLibraryEntry(db, workId, { status: "read" });
  }
  return db.select().from(series).all().find((s) => s.name === name)!.id;
}

test("nextUpWidget returns next unread per active follow only", () => {
  const db = createTestDb();
  const a = seedSeries(db, "Alpha", ["A1", "A2"], 1);
  const b = seedSeries(db, "Beta", ["B1", "B2"], 2);
  const c = seedSeries(db, "Gamma", ["G1", "G2"], 1);
  setSeriesFollowStatus(db, a, "active");
  setSeriesFollowStatus(db, b, "active");
  setSeriesFollowStatus(db, c, "paused");
  const rows = nextUpWidget(db);
  expect(rows).toEqual([{ seriesId: a, seriesName: "Alpha", workId: expect.any(Number), title: "A2" }]);
});

test("recentWantToRead lists newest want_to_read entries", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "W1", title: "Wanted", authors: [], isbns: [] });
  upsertLibraryEntry(db, workId, { status: "want_to_read" });
  const rows = recentWantToRead(db);
  expect(rows.map((r) => r.title)).toEqual(["Wanted"]);
});

test("latestNewReleases returns new-state releases with series names", async () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Dresden", ["Storm Front", "Fool Moon"], 2);
  setSeriesFollowStatus(db, sid, "active");
  const candidate: WorkCandidate = {
    provider: "stub", externalId: "N1", title: "Dresden Twelve Months", authors: [], isbns: [], seriesName: "Dresden",
  };
  await runReleaseCheck(db, [{
    name: "stub",
    async searchWorks() { return [candidate]; },
    async lookupByIsbn() { return null; },
  }]);
  const rows = latestNewReleases(db);
  expect(rows).toEqual([]);
});

test("dashboard loader returns widgets and existing rows", async () => {
  const db = getDb();
  const sid = seedSeries(db, "LoaderSeries", ["L1", "L2"], 1);
  setSeriesFollowStatus(db, sid, "active");
  const { loader } = await import("../app/routes/_app._index");
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  const data = await (loader as any)({
    request: new Request("http://x/", { headers: { Cookie: cookie } }),
  });
  expect(Array.isArray(data.rows)).toBe(true);
  expect(data.widgets.nextUp.map((n: any) => n.title)).toContain("L2");
  expect(typeof data.widgets.releases.count).toBe("number");
  expect(Array.isArray(data.widgets.suggestions)).toBe(true);
  expect(Array.isArray(data.widgets.wantToRead)).toBe(true);
});
```

Note the third test: the stub candidate has **no authors**, and the series' works have no authors either — author overlap fails, so no release is inserted and `latestNewReleases` is empty. That pins the conservative-filter behavior from the widget's perspective. Also add the positive case:

```ts
test("latestNewReleases surfaces directly inserted new releases", () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Direct", ["D1", "D2"], 2);
  setSeriesFollowStatus(db, sid, "active");
  const [f] = db.select().from(follow).all();
  db.insert(release).values({ followId: f.id, title: "D3", provider: "s", providerRef: "d3" }).run();
  expect(latestNewReleases(db).map((r) => r.title)).toEqual(["D3"]);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/dashboard.test.ts`
Expected: FAIL — `app/lib/dashboard.server.ts` doesn't exist.

- [ ] **Step 3: Implement** —

Create `app/lib/dashboard.server.ts`:

```ts
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { follow } from "../db/schema";
import { seriesProgress } from "./series.server";

export function nextUpWidget(db: Db, limit = 5) {
  const active = db.select().from(follow)
    .where(and(eq(follow.targetType, "series"), eq(follow.status, "active"))).all();
  const rows: { seriesId: number; seriesName: string; workId: number; title: string; sortKey: string }[] = [];
  for (const f of active) {
    const p = seriesProgress(db, f.targetId);
    if (!p.nextUnreadWorkId) continue;
    const next = p.works.find((w) => w.workId === p.nextUnreadWorkId)!;
    const last = p.works.find((w) => w.workId === p.lastReadWorkId);
    rows.push({
      seriesId: f.targetId, seriesName: p.seriesName, workId: next.workId, title: next.title,
      sortKey: last ? `${last.lastReadAt ?? ""}|${String(last.lastOrdinal ?? "").padStart(12, "0")}` : "",
    });
  }
  rows.sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : a.seriesName.localeCompare(b.seriesName)));
  return rows.slice(0, limit).map(({ sortKey: _sk, ...r }) => r);
}

export function recentWantToRead(db: Db, limit = 5) {
  return db.$client.prepare(
    `SELECT w.id workId, w.title, le.updated_at updatedAt
     FROM library_entry le JOIN work w ON w.id = le.work_id
     WHERE le.status = 'want_to_read'
     ORDER BY le.updated_at DESC, le.id DESC LIMIT ?`,
  ).all(limit) as { workId: number; title: string; updatedAt: string }[];
}
```

Add to `app/lib/releases.server.ts`:

```ts
export function latestNewReleases(db: Db, limit = 5) {
  return db.$client.prepare(
    `SELECT r.id, r.title, s.name seriesName
     FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'series'
     JOIN series s ON s.id = f.target_id
     WHERE r.state = 'new'
     ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
  ).all(limit) as { id: number; title: string; seriesName: string }[];
}
```

Modify `app/routes/_app._index.tsx` — loader becomes:

```ts
export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  maybeStartBackgroundReleaseCheck(db, getProviders(db));
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const dirParam = url.searchParams.get("dir");
  const sort = ["title", "author", "series", "updated"].includes(sortParam ?? "") ? (sortParam as "title" | "author" | "series" | "updated") : undefined;
  const dir = dirParam === "asc" || dirParam === "desc" ? dirParam : undefined;
  const rows = searchLibrary(db, {
    q: url.searchParams.get("q") ?? undefined,
    status: url.searchParams.get("status") ?? undefined,
    mediaType: url.searchParams.get("type") ?? undefined,
    sort,
    dir,
  });
  return {
    rows,
    widgets: {
      nextUp: nextUpWidget(db),
      releases: { count: newReleaseCount(db), latest: latestNewReleases(db), lastCheckedAt: lastReleaseCheckAt(db) },
      suggestions: suggestedFollows(db),
      wantToRead: recentWantToRead(db),
    },
  };
}
```

New action in the same file:

```ts
export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const seriesId = Number(form.get("seriesId"));
  if (!Number.isInteger(seriesId)) throw new Response("bad series", { status: 400 });
  const db = getDb();
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  if (!s) throw new Response("series not found", { status: 404 });
  if (intent === "follow") setSeriesFollowStatus(db, seriesId, "active");
  else if (intent === "dismiss") setSeriesFollowStatus(db, seriesId, "dropped");
  else throw new Response("bad intent", { status: 400 });
  return redirect("/");
}
```

Imports to add: `redirect` from react-router; `eq` from drizzle-orm; `series` from `../db/schema`; `nextUpWidget`, `recentWantToRead` from `../lib/dashboard.server`; `setSeriesFollowStatus`, `suggestedFollows` from `../lib/follows.server`; `lastReleaseCheckAt`, `latestNewReleases`, `maybeStartBackgroundReleaseCheck`, `newReleaseCount` from `../lib/releases.server`; `getProviders` from `../providers/index.server`.

Component — insert between the search `Form` and the `table` (destructure `widgets` too: `const { rows, widgets } = useLoaderData<typeof loader>();`):

```tsx
      {widgets.nextUp.length ? (
        <section>
          <h2>Next up</h2>
          <ul>
            {widgets.nextUp.map((n) => (
              <li key={n.workId}>
                <Link to={`/works/${n.workId}`}>{n.title}</Link> — <Link to={`/series/${n.seriesId}`}>{n.seriesName}</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {widgets.releases.count > 0 ? (
        <section>
          <h2><Link to="/releases">New releases ({widgets.releases.count})</Link></h2>
          <ul>
            {widgets.releases.latest.map((r) => (
              <li key={r.id}>{r.title} — {r.seriesName}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {widgets.suggestions.length ? (
        <section>
          <h2>Suggested follows</h2>
          <ul>
            {widgets.suggestions.map((s) => (
              <li key={s.seriesId}>
                <Link to={`/series/${s.seriesId}`}>{s.name}</Link> ({s.readCount} read){" "}
                <Form method="post" style={{ display: "inline" }}>
                  <input type="hidden" name="seriesId" value={s.seriesId} />
                  <button name="intent" value="follow" type="submit">Follow</button>{" "}
                  <button name="intent" value="dismiss" type="submit">Dismiss</button>
                </Form>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {widgets.wantToRead.length ? (
        <section>
          <h2><Link to="/?status=want_to_read">Want to read</Link></h2>
          <ul>
            {widgets.wantToRead.map((w) => (
              <li key={w.workId}><Link to={`/works/${w.workId}`}>{w.title}</Link></li>
            ))}
          </ul>
        </section>
      ) : null}
```

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/dashboard.server.ts app/lib/releases.server.ts app/routes/_app._index.tsx tests/dashboard.test.ts
git commit -m "feat: dashboard widgets and stale-check auto-run"
```

---

### Task 10: Fixture 4th Dune book + end-to-end flow

**Files:**
- Modify: `app/providers/fixture.server.ts`, `playwright.config.ts`
- Create: `e2e/releases.spec.ts`

**Interfaces:**
- Consumes: the whole slice through the browser.
- Produces: fixture gains `F-D4` "God Emperor of Dune" (never imported/added by any test → reliably unknown); e2e proves follow → check → inbox → add → want-to-read.

- [ ] **Step 1: Extend the fixture** — in `app/providers/fixture.server.ts`, append to `duneBooks`:

```ts
  { provider: "fixture", externalId: "F-D4", title: "God Emperor of Dune", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 4, firstPublicationYear: 2026 },
```

- [ ] **Step 2: Pin Playwright to one worker** — spec files share one dev server and one SQLite file; parallel workers would race. In `playwright.config.ts` add to the config object:

```ts
  workers: 1,
```

- [ ] **Step 3: Write the e2e test** — create `e2e/releases.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

const jsonl = [
  '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 1."]}',
  '{"title":"Dune Messiah / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 2."]}',
].join("\n");

test("follow → check → inbox → add → want-to-read", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  await page.goBack();
  await page.click("text=Process");
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=dune");
  await page.click("table >> text=Dune Chronicles");
  await page.click("button:has-text('Follow')");
  await expect(page.locator("select[name=status]")).toHaveValue("active");

  await page.goto("/releases");
  await page.click("button:has-text('Check for new releases')");
  const row = page.locator("li", { hasText: "God Emperor of Dune" });
  await expect(row).toContainText("new");
  await row.locator("button", { hasText: "Add" }).click();
  await expect(page.locator("li", { hasText: "God Emperor of Dune" })).toContainText("added");

  await page.goto("/?q=god emperor");
  await expect(page.locator("table")).toContainText("God Emperor of Dune");
  await expect(page.locator("table")).toContainText("want_to_read");

  await page.goto("/follows");
  await expect(page.locator("li", { hasText: "Dune Chronicles" })).toBeVisible();
});
```

- [ ] **Step 4: Run unit suite, then e2e**

Run: `npx vitest run`
Expected: PASS (fixture change may affect fixture-based tests — if a test asserted exactly 3 dune results, update it deliberately).

Run: `npm run e2e`
Expected: PASS — both `core-loop.spec.ts` and `releases.spec.ts`.

- [ ] **Step 5: Commit**

```bash
git add app/providers/fixture.server.ts playwright.config.ts e2e/releases.spec.ts
git commit -m "test: e2e release flow — follow, check, inbox add"
```

---

### Task 11: Full verification + real-corpus acceptance

**Files:**
- No new code expected; fixes only if verification fails.

- [ ] **Step 1: Full local verification**

Run: `npx vitest run && npm run typecheck && npm run e2e`
Expected: all PASS. Fix and commit anything that fails before proceeding.

- [ ] **Step 2: Back up the real DB** (at the ROOT checkout, not the worktree)

```bash
cp /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db.phase2.bak
```

- [ ] **Step 3: Real-corpus acceptance (with the user)** — copy the root `data/app.db` into the worktree's `data/`, ensure the worktree `.env` carries `GOOGLE_BOOKS_API_KEY` (copy from root `.env`), launch `npm run dev` from the worktree, then together with the user:
  - Confirm startup repair output (restamped/merged counts) and spot-check movie series typing.
  - Accept suggested follows for currently-active series (Dresden Files at minimum).
  - Run "Check for new releases"; review inbox quality — new Dresden entries after Battle Ground should appear; known-complete series should surface nothing; junk rate should be low enough to live with.
  - Exercise seen/dismiss/add; verify the badge and widgets.
- [ ] **Step 4: Record acceptance results** in the plan/ledger and commit any fixes made along the way.

---

### Task 12 (amendment): Release-check noise filters

Added after acceptance run 1 (24 releases, ~1 genuine). User chose to tighten filters before merge.

**Files:**
- Modify: `app/lib/releases.server.ts`
- Test: `tests/releases.test.ts`

**Interfaces:**
- Consumes: existing `isSeriesEntry`, `checkFollow`, `matchKey`, `normalizeSeriesName`, `findWorkByMatchKey`.
- Produces: same public API; `isSeriesEntry` gains a `knownTitles: string[]` parameter (normalized series work titles).

- [ ] **Step 1: Write the failing tests** — append to `tests/releases.test.ts`:

```ts
test("noise filters exclude reissues, collections, and junk records", async () => {
  const db = createTestDb();
  seedDresden(db);
  const noise: WorkCandidate[] = [
    { provider: "stub", externalId: "Z1", title: "Storm Front (The Dresden Files, Book 1)", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
    { provider: "stub", externalId: "Z2", title: "The Dresden Files Omnibus Vol. 2", authors: ["Jim Butcher"], isbns: [] },
    { provider: "stub", externalId: "Z3", title: "The Dresden Files: War Cry Collection", authors: ["Jim Butcher"], isbns: [] },
    { provider: "stub", externalId: "Z4", title: "The Complete Dresden Files", authors: ["Jim Butcher"], isbns: [] },
    { provider: "stub", externalId: "Z5", title: "The Dresden Files 5", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
    { provider: "stub", externalId: "Z6", title: "The Dresden Files", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
    { provider: "stub", externalId: "Z7", title: "[DRESDEN FILES] STORM FRONT and FOOL MOON", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
  ];
  const stats = await runReleaseCheck(db, [stub([...noise, twelveMonths])]);
  expect(stats.found).toBe(1);
  const rows = db.select().from(release).all();
  expect(rows.map((r) => r.title)).toEqual(["Twelve Months"]);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/releases.test.ts`
Expected: FAIL — noise candidates inserted as releases (found > 1).

- [ ] **Step 3: Implement** — in `app/lib/releases.server.ts`:

Add near the top (after imports):

```ts
const collectionRe = /\b(omnibus|collection|complete|anthology|box(ed)? set)\b/i;

function stripParentheticals(title: string): string {
  return title.replace(/\s*[([][^)\]]*[)\]]/g, " ").replace(/\s+/g, " ").trim();
}
```

Add a helper to fetch known titles:

```ts
function seriesWorkTitles(db: Db, seriesId: number): string[] {
  return (db.$client.prepare(
    `SELECT w.title FROM series_work sw JOIN work w ON w.id = sw.work_id WHERE sw.series_id = ?`,
  ).all(seriesId) as { title: string }[]).map((r) => r.title);
}
```

Change `isSeriesEntry` to take known titles and apply the collection rules (full replacement):

```ts
function isSeriesEntry(
  c: WorkCandidate,
  s: { name: string; mediaType: string },
  authors: string[],
  knownTitles: string[],
): boolean {
  if ((c.mediaType ?? "book") !== s.mediaType) return false;
  const wanted = new Set(authors.map((a) => normalizeSeriesName(a)));
  if (!c.authors.some((a) => wanted.has(normalizeSeriesName(a)))) return false;
  const sname = normalizeSeriesName(s.name);
  const inSeries = (!!c.seriesName && normalizeSeriesName(c.seriesName) === sname)
    || normalizeSeriesName(c.title).includes(sname);
  if (!inSeries) return false;
  if (collectionRe.test(c.title)) return false;
  const nt = normalizeSeriesName(stripParentheticals(c.title));
  if (nt === sname) return false;
  if (nt.startsWith(sname) && /^\d+$/.test(nt.slice(sname.length).trim())) return false;
  const contained = knownTitles.filter((t) => {
    const k = normalizeSeriesName(t);
    return k.length >= 4 && nt.includes(k);
  });
  if (contained.length >= 2) return false;
  return true;
}
```

In `checkFollow`, fetch titles once and pass them, and add the stripped-title known-work retry:

```ts
  const authors = seriesAuthors(db, s.id);
  const knownTitles = seriesWorkTitles(db, s.id);
```

```ts
    if (!isSeriesEntry(c, s, authors, knownTitles)) continue;
    if (findWorkByMatchKey(db, matchKey(c.title, c.authors[0]))) continue;
    const stripped = stripParentheticals(c.title);
    if (stripped !== c.title && findWorkByMatchKey(db, matchKey(stripped, c.authors[0]))) continue;
```

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS — all existing engine tests (incl. "Twelve Months" insertion) must keep passing.

- [ ] **Step 5: Commit**

```bash
git add app/lib/releases.server.ts tests/releases.test.ts docs/superpowers
git commit -m "feat: release-check noise filters — reissues, collections, junk records"
```
