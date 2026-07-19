# Series Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a series list page, series renaming, and single-slot undo for series merges.

**Architecture:** `mergeSeries` gains one additive step — capturing a snapshot of what it's about to move into a new `series_merge_undo` table (always at most one row) — with no change to its existing delete/repoint behavior. `undoLastMerge` reverses that snapshot. A new `/series` route lists all series; the existing `/series/:id` route gains `rename` and `undo_merge` action branches.

**Tech Stack:** React Router 8 (fs-routes), Drizzle ORM 0.45 + better-sqlite3, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-07-19-series-management-design.md`

## Global Constraints

- Node 22 (CI pins it; local may differ — don't use >22 APIs).
- Drizzle 0.45 sync driver: `insert(...).returning().all()` executes and returns rows; plain `.returning()` alone does not execute; `.run()` returns `{ changes, lastInsertRowid }`.
- Parameterized SQL only; never interpolate user input.
- New migrations via `npx drizzle-kit generate --name=<name>` after editing `app/db/schema.ts` (keeps snapshots true). This project is currently at migration `0003`; this plan's migration is `0004`.
- Match existing style: no added comments/docstrings, compact route modules, tests in `tests/*.test.ts` using `createTestDb()` for lib tests and the `authedRequest` helper pattern (already in `tests/routes.series.test.ts`) for route tests.
- Single-slot undo: `series_merge_undo` holds at most one row; every `mergeSeries` call (including startup-repair-triggered merges) overwrites it — no special-casing by caller.
- Commit after every task; never push or merge without the user.
- The live DB at the ROOT checkout is real user data. Do not run this plan's migration against it directly — verification happens via `createTestDb()` and the test suite; only touch the root DB if the user asks for a real-corpus acceptance pass, and back it up first if so.

---

### Task 1: Migration 0004 — `series_merge_undo` table

**Files:**
- Modify: `app/db/schema.ts`
- Create (generated): `drizzle/0004_*.sql` + meta snapshot
- Test: `tests/db.test.ts`

**Interfaces:**
- Produces: `seriesMergeUndo` table export from `app/db/schema.ts` with columns: `id` (PK), `sourceName` (text, not null), `sourceMediaType` (text enum book/movie/tv/podcast, not null), `targetSeriesId` (integer, references series, not null), `movedWorkIds` (text, not null — JSON), `repointedFollowId` (integer, nullable), `deletedFollowStatus` (text enum active/paused/dropped, nullable), `deletedFollowLastCheckedAt` (text, nullable), `movedReleaseIds` (text, nullable — JSON), `createdAt` (text, not null, default now).

- [ ] **Step 1: Write the failing test** — append to `tests/db.test.ts` (add `seriesMergeUndo`, `series` to its schema imports if not already present):

```ts
test("seriesMergeUndo round-trips all fields", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Target" }).run();
  const [t] = db.select().from(series).all();
  const [row] = db.insert(seriesMergeUndo).values({
    sourceName: "Source", sourceMediaType: "book", targetSeriesId: t.id,
    movedWorkIds: "[]", repointedFollowId: 7, deletedFollowStatus: null,
    deletedFollowLastCheckedAt: null, movedReleaseIds: null,
  }).returning().all();
  expect(row.sourceName).toBe("Source");
  expect(row.repointedFollowId).toBe(7);
  expect(row.deletedFollowStatus).toBeNull();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/db.test.ts`
Expected: FAIL — `seriesMergeUndo` is not exported.

- [ ] **Step 3: Implement** — in `app/db/schema.ts`, add after the `series` table definition (near `seriesWork`, since it references `series`):

```ts
export const seriesMergeUndo = sqliteTable("series_merge_undo", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceName: text("source_name").notNull(),
  sourceMediaType: text("source_media_type", { enum: ["book", "movie", "tv", "podcast"] }).notNull(),
  targetSeriesId: integer("target_series_id").notNull().references(() => series.id),
  movedWorkIds: text("moved_work_ids").notNull(),
  repointedFollowId: integer("repointed_follow_id"),
  deletedFollowStatus: text("deleted_follow_status", { enum: ["active", "paused", "dropped"] }),
  deletedFollowLastCheckedAt: text("deleted_follow_last_checked_at"),
  movedReleaseIds: text("moved_release_ids"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});
```

Then generate the migration:

Run: `npx drizzle-kit generate --name=series_merge_undo`
Expected: a new `drizzle/0004_series_merge_undo.sql` with a `CREATE TABLE` statement, plus meta snapshot + journal entry.

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/db.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/db/schema.ts drizzle tests/db.test.ts docs/superpowers
git commit -m "feat: add series_merge_undo table (migration 0004)"
```

---

### Task 2: `mergeSeries` captures an undo snapshot

**Files:**
- Modify: `app/lib/series.server.ts`
- Test: `tests/series.test.ts`

**Interfaces:**
- Consumes: `seriesMergeUndo` table (Task 1).
- Produces: `mergeSeries(db, targetId, sourceId)` — same signature, same existing delete/repoint behavior, plus: before deleting the source series, it deletes any prior `series_merge_undo` row and inserts a new one describing what it just moved.

- [ ] **Step 1: Write the failing tests** — append to `tests/series.test.ts` (extend the schema import line to add `seriesMergeUndo`):

```ts
test("mergeSeries snapshots moved works and a repointed follow", () => {
  const db = createTestDb();
  const mk = (ext: string, title: string, seriesName: string, pos?: number) =>
    ingestCandidate(db, {
      provider: "t", externalId: ext, title, authors: [], isbns: [],
      seriesName, ...(pos !== undefined ? { seriesPosition: pos } : {}),
    }).workId;
  const w1 = mk("SN1", "Book A", "Snap Source", 1);
  const [target] = db.insert(series).values({ name: "Snap Target" }).returning().all();
  const [source] = db.select().from(series).where(eq(series.name, "Snap Source")).all();
  const [sf] = db.insert(follow).values({ targetType: "series", targetId: source.id }).returning().all();

  mergeSeries(db, target.id, source.id);

  const [snap] = db.select().from(seriesMergeUndo).all();
  expect(snap.sourceName).toBe("Snap Source");
  expect(snap.targetSeriesId).toBe(target.id);
  expect(JSON.parse(snap.movedWorkIds)).toEqual([{ workId: w1, position: 1 }]);
  expect(snap.repointedFollowId).toBe(sf.id);
  expect(snap.deletedFollowStatus).toBeNull();
});

test("mergeSeries snapshots a deleted follow's moved releases", () => {
  const db = createTestDb();
  const [target] = db.insert(series).values({ name: "Snap Target 2" }).returning().all();
  const [source] = db.insert(series).values({ name: "Snap Source 2" }).returning().all();
  db.insert(follow).values({ targetType: "series", targetId: target.id }).run();
  const [sf] = db.insert(follow)
    .values({ targetType: "series", targetId: source.id, status: "paused", lastCheckedAt: "2026-01-01T00:00:00.000Z" })
    .returning().all();
  const [r1] = db.insert(release).values({ followId: sf.id, title: "R1", provider: "p", providerRef: "ref1" }).returning().all();

  mergeSeries(db, target.id, source.id);

  const [snap] = db.select().from(seriesMergeUndo).all();
  expect(snap.repointedFollowId).toBeNull();
  expect(snap.deletedFollowStatus).toBe("paused");
  expect(snap.deletedFollowLastCheckedAt).toBe("2026-01-01T00:00:00.000Z");
  expect(JSON.parse(snap.movedReleaseIds!)).toEqual([r1.id]);
});

test("mergeSeries snapshot has null follow fields when source has no follow", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "No Follow Target" }).run();
  db.insert(series).values({ name: "No Follow Source" }).run();
  const [target] = db.select().from(series).where(eq(series.name, "No Follow Target")).all();
  const [source] = db.select().from(series).where(eq(series.name, "No Follow Source")).all();

  mergeSeries(db, target.id, source.id);

  const [snap] = db.select().from(seriesMergeUndo).all();
  expect(snap.repointedFollowId).toBeNull();
  expect(snap.deletedFollowStatus).toBeNull();
  expect(snap.movedReleaseIds).toBeNull();
});

test("a second merge overwrites the first merge's snapshot", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A" }).run();
  db.insert(series).values({ name: "B" }).run();
  db.insert(series).values({ name: "C" }).run();
  const [a] = db.select().from(series).where(eq(series.name, "A")).all();
  const [b] = db.select().from(series).where(eq(series.name, "B")).all();
  const [c] = db.select().from(series).where(eq(series.name, "C")).all();

  mergeSeries(db, a.id, b.id);
  mergeSeries(db, a.id, c.id);

  const snaps = db.select().from(seriesMergeUndo).all();
  expect(snaps).toHaveLength(1);
  expect(snaps[0].sourceName).toBe("C");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — no rows in `series_merge_undo` after merging (table is empty).

- [ ] **Step 3: Implement** — in `app/lib/series.server.ts`, extend the schema import to `import { follow, release, series, seriesMergeUndo, seriesWork } from "../db/schema";`, and replace the body of `mergeSeries` with:

```ts
export function mergeSeries(db: Db, targetId: number, sourceId: number): void {
  if (targetId === sourceId) return;
  db.transaction(() => {
    const [target] = db.select().from(series).where(eq(series.id, targetId)).all();
    const [source] = db.select().from(series).where(eq(series.id, sourceId)).all();
    if (!target || !source) throw new Error("series not found");
    const byWork = new Map(
      db.select().from(seriesWork).where(eq(seriesWork.seriesId, targetId)).all()
        .map((l) => [l.workId, l]),
    );
    const sourceLinks = db.select().from(seriesWork).where(eq(seriesWork.seriesId, sourceId)).all();
    for (const link of sourceLinks) {
      const existing = byWork.get(link.workId);
      if (!existing) {
        db.insert(seriesWork).values({ seriesId: targetId, workId: link.workId, position: link.position }).run();
      } else if (existing.position === null && link.position !== null) {
        db.update(seriesWork).set({ position: link.position })
          .where(and(eq(seriesWork.seriesId, targetId), eq(seriesWork.workId, link.workId))).run();
      }
    }
    db.delete(seriesWork).where(eq(seriesWork.seriesId, sourceId)).run();

    const [targetFollow] = db.select().from(follow)
      .where(and(eq(follow.targetType, "series"), eq(follow.targetId, targetId))).all();
    const [sourceFollow] = db.select().from(follow)
      .where(and(eq(follow.targetType, "series"), eq(follow.targetId, sourceId))).all();

    let repointedFollowId: number | null = null;
    let deletedFollowStatus: string | null = null;
    let deletedFollowLastCheckedAt: string | null = null;
    let movedReleaseIds: number[] = [];

    if (sourceFollow) {
      if (!targetFollow) {
        repointedFollowId = sourceFollow.id;
        db.update(follow).set({ targetId }).where(eq(follow.id, sourceFollow.id)).run();
      } else {
        movedReleaseIds = db.select({ id: release.id }).from(release)
          .where(eq(release.followId, sourceFollow.id)).all().map((r) => r.id);
        deletedFollowStatus = sourceFollow.status;
        deletedFollowLastCheckedAt = sourceFollow.lastCheckedAt;
        db.update(release).set({ followId: targetFollow.id })
          .where(eq(release.followId, sourceFollow.id)).run();
        db.delete(follow).where(eq(follow.id, sourceFollow.id)).run();
      }
    }

    db.delete(seriesMergeUndo).run();
    db.insert(seriesMergeUndo).values({
      sourceName: source.name,
      sourceMediaType: source.mediaType,
      targetSeriesId: targetId,
      movedWorkIds: JSON.stringify(sourceLinks.map((l) => ({ workId: l.workId, position: l.position }))),
      repointedFollowId,
      deletedFollowStatus,
      deletedFollowLastCheckedAt,
      movedReleaseIds: movedReleaseIds.length ? JSON.stringify(movedReleaseIds) : null,
    }).run();

    db.delete(series).where(eq(series.id, sourceId)).run();
  });
}
```

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS (all, including the pre-existing merge/restamp tests — this change must not alter their behavior).

- [ ] **Step 5: Commit**

```bash
git add app/lib/series.server.ts tests/series.test.ts
git commit -m "feat: mergeSeries captures a single-slot undo snapshot"
```

---

### Task 3: `undoLastMerge`

**Files:**
- Modify: `app/lib/series.server.ts`
- Test: `tests/series.test.ts`

**Interfaces:**
- Consumes: `seriesMergeUndo` table; existing `series`, `seriesWork`, `follow`, `release` tables.
- Produces: `undoLastMerge(db: Db): number` — reverses the single pending snapshot, returns the id of the recreated source series. Throws `Error("nothing to undo")` if no snapshot exists, or `Error("target series has since changed, can't undo")` if the snapshot's `targetSeriesId` no longer exists.
- Produces: `pendingUndoForTarget(db: Db, targetSeriesId: number): string | null` — returns the pending snapshot's `sourceName` if one exists and targets this series, else `null`.

- [ ] **Step 1: Write the failing tests** — append to `tests/series.test.ts`:

```ts
test("undoLastMerge restores works and a repointed follow", () => {
  const db = createTestDb();
  const w1 = ingestCandidate(db, {
    provider: "t", externalId: "UN1", title: "Undo Book", authors: [], isbns: [],
    seriesName: "Undo Source", seriesPosition: 1,
  }).workId;
  const [target] = db.insert(series).values({ name: "Undo Target" }).returning().all();
  const [source] = db.select().from(series).where(eq(series.name, "Undo Source")).all();
  const [sf] = db.insert(follow).values({ targetType: "series", targetId: source.id }).returning().all();

  mergeSeries(db, target.id, source.id);
  expect(pendingUndoForTarget(db, target.id)).toBe("Undo Source");

  const newSourceId = undoLastMerge(db);

  const names = db.select().from(series).all().map((s) => s.name).sort();
  expect(names).toEqual(["Undo Source", "Undo Target"]);
  const links = db.select().from(seriesWork).where(eq(seriesWork.seriesId, newSourceId)).all();
  expect(links).toEqual([expect.objectContaining({ workId: w1, position: 1 })]);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, target.id)).all()).toHaveLength(0);
  const [restoredFollow] = db.select().from(follow).where(eq(follow.id, sf.id)).all();
  expect(restoredFollow.targetId).toBe(newSourceId);
  expect(pendingUndoForTarget(db, target.id)).toBeNull();
});

test("undoLastMerge restores a deleted follow and its releases", () => {
  const db = createTestDb();
  const [target] = db.insert(series).values({ name: "Undo Target 2" }).returning().all();
  const [source] = db.insert(series).values({ name: "Undo Source 2" }).returning().all();
  db.insert(follow).values({ targetType: "series", targetId: target.id }).run();
  const [sf] = db.insert(follow)
    .values({ targetType: "series", targetId: source.id, status: "paused" }).returning().all();
  const [r1] = db.insert(release).values({ followId: sf.id, title: "R", provider: "p", providerRef: "ref2" }).returning().all();

  mergeSeries(db, target.id, source.id);
  const newSourceId = undoLastMerge(db);

  const restoredFollows = db.select().from(follow).where(eq(follow.targetId, newSourceId)).all();
  expect(restoredFollows).toHaveLength(1);
  expect(restoredFollows[0].status).toBe("paused");
  const [restoredRelease] = db.select().from(release).where(eq(release.id, r1.id)).all();
  expect(restoredRelease.followId).toBe(restoredFollows[0].id);
});

test("undoLastMerge restores a series with no follow, no follow recreated", () => {
  const db = createTestDb();
  const w1 = ingestCandidate(db, {
    provider: "t", externalId: "UN3", title: "No Follow Book", authors: [], isbns: [],
    seriesName: "No Follow Undo Source", seriesPosition: 1,
  }).workId;
  const [target] = db.insert(series).values({ name: "No Follow Undo Target" }).returning().all();
  const [source] = db.select().from(series).where(eq(series.name, "No Follow Undo Source")).all();

  mergeSeries(db, target.id, source.id);
  const newSourceId = undoLastMerge(db);

  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, newSourceId)).all())
    .toEqual([expect.objectContaining({ workId: w1 })]);
  expect(db.select().from(follow).all()).toHaveLength(0);
});

test("undoLastMerge throws when there is nothing to undo", () => {
  const db = createTestDb();
  expect(() => undoLastMerge(db)).toThrow("nothing to undo");
});

test("undoLastMerge throws when the target series has since changed", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A" }).run();
  db.insert(series).values({ name: "B" }).run();
  db.insert(series).values({ name: "C" }).run();
  const [a] = db.select().from(series).where(eq(series.name, "A")).all();
  const [b] = db.select().from(series).where(eq(series.name, "B")).all();
  const [c] = db.select().from(series).where(eq(series.name, "C")).all();

  mergeSeries(db, a.id, b.id);
  mergeSeries(db, c.id, a.id);

  expect(() => undoLastMerge(db)).toThrow("target series has since changed, can't undo");
});

test("pendingUndoForTarget only matches the actual target series", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "A" }).run();
  db.insert(series).values({ name: "B" }).run();
  db.insert(series).values({ name: "C" }).run();
  const [a] = db.select().from(series).where(eq(series.name, "A")).all();
  const [b] = db.select().from(series).where(eq(series.name, "B")).all();
  const [c] = db.select().from(series).where(eq(series.name, "C")).all();
  mergeSeries(db, a.id, b.id);
  expect(pendingUndoForTarget(db, a.id)).toBe("B");
  expect(pendingUndoForTarget(db, c.id)).toBeNull();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — `undoLastMerge`/`pendingUndoForTarget` not exported.

- [ ] **Step 3: Implement** — in `app/lib/series.server.ts`, extend the drizzle-orm import to include `inArray`, and add:

```ts
export function pendingUndoForTarget(db: Db, targetSeriesId: number): string | null {
  const [snap] = db.select().from(seriesMergeUndo).where(eq(seriesMergeUndo.targetSeriesId, targetSeriesId)).all();
  return snap?.sourceName ?? null;
}

export function undoLastMerge(db: Db): number {
  return db.transaction(() => {
    const [snap] = db.select().from(seriesMergeUndo).all();
    if (!snap) throw new Error("nothing to undo");
    const [target] = db.select().from(series).where(eq(series.id, snap.targetSeriesId)).all();
    if (!target) throw new Error("target series has since changed, can't undo");

    const [newSource] = db.insert(series).values({
      name: snap.sourceName,
      mediaType: snap.sourceMediaType as "book" | "movie" | "tv" | "podcast",
    }).returning().all();

    const movedWorks = JSON.parse(snap.movedWorkIds) as { workId: number; position: number | null }[];
    for (const { workId, position } of movedWorks) {
      db.delete(seriesWork)
        .where(and(eq(seriesWork.seriesId, snap.targetSeriesId), eq(seriesWork.workId, workId))).run();
      db.insert(seriesWork).values({ seriesId: newSource.id, workId, position }).run();
    }

    if (snap.repointedFollowId !== null) {
      db.update(follow).set({ targetId: newSource.id }).where(eq(follow.id, snap.repointedFollowId)).run();
    } else if (snap.deletedFollowStatus !== null) {
      const [newFollow] = db.insert(follow).values({
        targetType: "series",
        targetId: newSource.id,
        status: snap.deletedFollowStatus as "active" | "paused" | "dropped",
        lastCheckedAt: snap.deletedFollowLastCheckedAt,
      }).returning().all();
      const releaseIds = JSON.parse(snap.movedReleaseIds ?? "[]") as number[];
      if (releaseIds.length) {
        db.update(release).set({ followId: newFollow.id }).where(inArray(release.id, releaseIds)).run();
      }
    }

    db.delete(seriesMergeUndo).where(eq(seriesMergeUndo.id, snap.id)).run();
    return newSource.id;
  });
}
```

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/series.server.ts tests/series.test.ts
git commit -m "feat: undoLastMerge reverses the single pending merge snapshot"
```

---

### Task 4: Series list page (`/series`)

**Files:**
- Modify: `app/lib/series.server.ts`, `app/routes/_app.tsx`
- Create: `app/routes/_app.series.tsx`
- Test: `tests/series.test.ts`, `tests/routes.series-list.test.ts` (new)

**Interfaces:**
- Produces: `listAllSeries(db: Db, opts?: { q?: string; sort?: "name" | "mediaType" | "workCount"; dir?: "asc" | "desc" }): { id: number; name: string; mediaType: string; workCount: number; followStatus: string | null }[]`.
- Produces: route `/series` — loader returns `{ rows }`; no action.

- [ ] **Step 1: Write the failing lib test** — append to `tests/series.test.ts`:

```ts
test("listAllSeries sorts, searches, and reports work count and follow status", () => {
  const db = createTestDb();
  const mk = (ext: string, title: string, seriesName: string) =>
    ingestCandidate(db, { provider: "t", externalId: ext, title, authors: [], isbns: [], seriesName });
  mk("LS1", "Book 1", "Alpha Series");
  mk("LS2", "Book 2", "Alpha Series");
  mk("LS3", "Book 3", "Beta Series");
  const [alpha] = db.select().from(series).where(eq(series.name, "Alpha Series")).all();
  db.insert(follow).values({ targetType: "series", targetId: alpha.id, status: "active" }).run();

  const all = listAllSeries(db);
  expect(all.map((r) => r.name)).toEqual(["Alpha Series", "Beta Series"]);
  const alphaRow = all.find((r) => r.name === "Alpha Series")!;
  expect(alphaRow.workCount).toBe(2);
  expect(alphaRow.followStatus).toBe("active");
  expect(all.find((r) => r.name === "Beta Series")!.followStatus).toBeNull();

  expect(listAllSeries(db, { q: "beta" }).map((r) => r.name)).toEqual(["Beta Series"]);
  expect(listAllSeries(db, { sort: "workCount", dir: "desc" }).map((r) => r.name)).toEqual(["Alpha Series", "Beta Series"]);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — `listAllSeries` not exported.

- [ ] **Step 3: Implement `listAllSeries`** — append to `app/lib/series.server.ts`:

```ts
export function listAllSeries(
  db: Db,
  opts: { q?: string; sort?: "name" | "mediaType" | "workCount"; dir?: "asc" | "desc" } = {},
) {
  const params: unknown[] = [];
  let qFilter = "";
  if (opts.q?.trim()) {
    qFilter = "AND s.name LIKE ?";
    params.push(`%${opts.q.trim()}%`);
  }
  const sortCol = {
    name: "s.name COLLATE NOCASE",
    mediaType: "s.media_type",
    workCount: "workCount",
  }[opts.sort ?? "name"] ?? "s.name COLLATE NOCASE";
  const dir = opts.dir === "desc" ? "DESC" : "ASC";
  return db.$client.prepare(
    `SELECT s.id, s.name, s.media_type mediaType, count(sw.work_id) workCount, f.status followStatus
     FROM series s
     LEFT JOIN series_work sw ON sw.series_id = s.id
     LEFT JOIN follow f ON f.target_type = 'series' AND f.target_id = s.id
     WHERE 1=1 ${qFilter}
     GROUP BY s.id
     ORDER BY ${sortCol} ${dir}`,
  ).all(...params) as { id: number; name: string; mediaType: string; workCount: number; followStatus: string | null }[];
}
```

- [ ] **Step 4: Run lib test**

Run: `npx vitest run tests/series.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing route test** — create `tests/routes.series-list.test.ts`:

```ts
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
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

test("series list loader returns sorted, searchable rows", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "SL1", title: "List Book 1", authors: [], isbns: [], seriesName: "Listable Series" });
  const { loader } = await import("../app/routes/_app.series");
  const data = await (loader as any)({ request: await authedRequest("http://x/series") });
  expect(data.rows.some((r: any) => r.name === "Listable Series")).toBe(true);

  const filtered = await (loader as any)({ request: await authedRequest("http://x/series?q=Listable") });
  expect(filtered.rows.every((r: any) => r.name.includes("Listable"))).toBe(true);
});
```

- [ ] **Step 6: Run to verify failure**

Run: `npx vitest run tests/routes.series-list.test.ts`
Expected: FAIL — `app/routes/_app.series.tsx` doesn't exist.

- [ ] **Step 7: Implement the route** — create `app/routes/_app.series.tsx`:

```tsx
import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.series";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { listAllSeries } from "../lib/series.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const sort = ["name", "mediaType", "workCount"].includes(sortParam ?? "")
    ? (sortParam as "name" | "mediaType" | "workCount") : undefined;
  const dir = url.searchParams.get("dir") === "desc" ? "desc" : "asc";
  const rows = listAllSeries(getDb(), { q: url.searchParams.get("q") ?? undefined, sort, dir });
  return { rows };
}

function SortLink({ col, label }: { col: string; label: string }) {
  const [sp] = useSearchParams();
  const dir = sp.get("sort") === col && sp.get("dir") !== "desc" ? "desc" : "asc";
  const next = new URLSearchParams(sp);
  next.set("sort", col); next.set("dir", dir);
  return <Link to={`/series?${next}`}>{label}</Link>;
}

export default function SeriesList() {
  const { rows } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <h1>Series</h1>
      <Form method="get">
        <input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search series" />
        <button type="submit">Search</button>
      </Form>
      <table>
        <thead>
          <tr>
            <th><SortLink col="name" label="Name" /></th>
            <th><SortLink col="mediaType" label="Type" /></th>
            <th><SortLink col="workCount" label="Works" /></th>
            <th>Follow status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td><Link to={`/series/${r.id}`}>{r.name}</Link></td>
              <td>{r.mediaType}</td>
              <td>{r.workCount}</td>
              <td>{r.followStatus ?? "not followed"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 ? <p>No series found.</p> : null}
    </div>
  );
}
```

Add a nav link in `app/routes/_app.tsx` — insert after the Library link:

```tsx
        <Link to="/">Library</Link> <Link to="/series">Series</Link> <Link to="/add">Add</Link>{" "}
```

(Replace the existing `<Link to="/">Library</Link> <Link to="/add">Add</Link>{" "}` line with the above.)

- [ ] **Step 8: Run the full suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add app/lib/series.server.ts app/routes/_app.series.tsx app/routes/_app.tsx tests/series.test.ts tests/routes.series-list.test.ts
git commit -m "feat: series list page with sort and search"
```

---

### Task 5: Rename a series

**Files:**
- Modify: `app/routes/_app.series.$id.tsx`
- Test: `tests/routes.series.test.ts`

**Interfaces:**
- Consumes: `series` table directly (no new lib function — the collision check and update are simple enough to live in the route, matching the route's existing pattern of inline queries for `merge`).
- Produces: `intent=rename` branch on the existing action; loader unchanged for this task.

- [ ] **Step 1: Write the failing tests** — append to `tests/routes.series.test.ts`:

```ts
test("rename succeeds and updates the series", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "RN1", title: "Rename Book", authors: [], isbns: [], seriesName: "Old Name" });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Old Name");
  const { action } = await import("../app/routes/_app.series.$id");
  const form = new FormData();
  form.set("intent", "rename");
  form.set("name", "New Name");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}`);
  expect(db.select().from(series).where(eq(series.id, s.id)).all()[0].name).toBe("New Name");
});

test("rename to a name already used by another series of the same type 400s", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "RN2", title: "Book A", authors: [], isbns: [], seriesName: "Taken Name" });
  ingestCandidate(db, { provider: "t", externalId: "RN3", title: "Book B", authors: [], isbns: [], seriesName: "Rename Me" });
  const all = db.select().from(series).all();
  const target = all.find((x) => x.name === "Rename Me")!;
  const { action } = await import("../app/routes/_app.series.$id");
  const form = new FormData();
  form.set("intent", "rename");
  form.set("name", "Taken Name");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${target.id}`, { method: "POST", body: form }),
      params: { id: String(target.id) },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
  expect(db.select().from(series).where(eq(series.id, target.id)).all()[0].name).toBe("Rename Me");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/routes.series.test.ts`
Expected: FAIL — `intent=rename` falls through to the 400 "bad intent" branch instead of renaming.

- [ ] **Step 3: Implement** — in `app/routes/_app.series.$id.tsx`, change the drizzle-orm import to `import { and, eq, ne } from "drizzle-orm";`, and add a new branch in the action, after the `follow` branch and before the `if (intent !== "merge")` check:

```ts
  if (intent === "rename") {
    const name = String(form.get("name") ?? "").trim();
    if (!name) throw new Response("bad name", { status: 400 });
    const seriesId = Number(params.id);
    const db = getDb();
    const [current] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!current) throw new Response("series not found", { status: 404 });
    const [collision] = db.select().from(series)
      .where(and(eq(series.name, name), eq(series.mediaType, current.mediaType), ne(series.id, seriesId))).all();
    if (collision) {
      throw new Response("name already used by another series of this type — use merge instead", { status: 400 });
    }
    db.update(series).set({ name }).where(eq(series.id, seriesId)).run();
    return redirect(`/series/${seriesId}`);
  }
```

Add a rename form to the component, after the follow `<Form>` and before the `<ol>`:

```tsx
      <Form method="post">
        <input type="hidden" name="intent" value="rename" />
        <input name="name" defaultValue={p.seriesName} />
        <button type="submit">Rename</button>
      </Form>
```

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.series.\$id.tsx tests/routes.series.test.ts
git commit -m "feat: rename a series, rejecting collisions"
```

---

### Task 6: Undo merge action on the target series page

**Files:**
- Modify: `app/routes/_app.series.$id.tsx`
- Test: `tests/routes.series.test.ts`

**Interfaces:**
- Consumes: `pendingUndoForTarget`, `undoLastMerge` (Task 3).
- Produces: loader gains `pendingUndo: string | null`; action gains `intent=undo_merge` branch.

- [ ] **Step 1: Write the failing tests** — append to `tests/routes.series.test.ts` (add `pendingUndoForTarget`, `undoLastMerge`, `mergeSeries` to the `../app/lib/series.server` import if not already present — this file currently has no such import, so add it: `import { mergeSeries, pendingUndoForTarget, undoLastMerge } from "../app/lib/series.server";`):

```ts
test("series page offers and performs undo after a merge", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "UM1", title: "Undo Merge Book", authors: [], isbns: [], seriesName: "Undo Merge Source" });
  ingestCandidate(db, { provider: "t", externalId: "UM2", title: "Undo Merge Book 2", authors: [], isbns: [], seriesName: "Undo Merge Target" });
  const all = db.select().from(series).all();
  const source = all.find((x) => x.name === "Undo Merge Source")!;
  const target = all.find((x) => x.name === "Undo Merge Target")!;

  mergeSeries(db, target.id, source.id);

  const { loader, action } = await import("../app/routes/_app.series.$id");
  const loaded = await (loader as any)({
    request: await authedRequest(`http://x/series/${target.id}`),
    params: { id: String(target.id) },
  });
  expect(loaded.pendingUndo).toBe("Undo Merge Source");

  const form = new FormData();
  form.set("intent", "undo_merge");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${target.id}`, { method: "POST", body: form }),
    params: { id: String(target.id) },
  })) as Response;
  expect(res.status).toBe(302);
  expect(pendingUndoForTarget(db, target.id)).toBeNull();
  const restoredNames = db.select().from(series).all().map((s) => s.name);
  expect(restoredNames).toContain("Undo Merge Source");
});

test("undo_merge 400s when there is nothing pending for this series", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "UM3", title: "No Undo Book", authors: [], isbns: [], seriesName: "No Undo Series" });
  const [s] = db.select().from(series).all().filter((x) => x.name === "No Undo Series");
  const { action } = await import("../app/routes/_app.series.$id");
  const form = new FormData();
  form.set("intent", "undo_merge");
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/routes.series.test.ts`
Expected: FAIL — `loaded.pendingUndo` is `undefined`; `undo_merge` intent falls through to 400 "bad intent" (which the second test happens to already expect — check that it fails for the right reason by confirming the first test fails first).

- [ ] **Step 3: Implement** — in `app/routes/_app.series.$id.tsx`, extend the `../lib/series.server` import to `import { mergeSeries, pendingUndoForTarget, seriesProgress, undoLastMerge } from "../lib/series.server";`.

Loader — add `pendingUndo` to the returned object:

```ts
  return {
    ...seriesProgress(db, Number(params.id)),
    otherSeries,
    follow: getSeriesFollow(db, Number(params.id)),
    pendingUndo: pendingUndoForTarget(db, Number(params.id)),
  };
```

Action — add a new branch, after the `rename` branch and before the `if (intent !== "merge")` check:

```ts
  if (intent === "undo_merge") {
    const seriesId = Number(params.id);
    const db = getDb();
    if (!pendingUndoForTarget(db, seriesId)) throw new Response("nothing to undo", { status: 400 });
    const newSourceId = undoLastMerge(db);
    return redirect(`/series/${newSourceId}`);
  }
```

Component — render the undo button when `p.pendingUndo` is set, after the rename `<Form>`:

```tsx
      {p.pendingUndo ? (
        <Form method="post">
          <input type="hidden" name="intent" value="undo_merge" />
          <button type="submit">Undo merge of {p.pendingUndo}</button>
        </Form>
      ) : null}
```

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.series.\$id.tsx tests/routes.series.test.ts
git commit -m "feat: undo the last series merge from the target series page"
```

---

### Task 7: E2E coverage

**Files:**
- Modify: `e2e/core-loop.spec.ts` (verify it still passes unmodified — no changes expected, listed for the final full-suite run)
- Create: `e2e/series-management.spec.ts`

**Interfaces:**
- Consumes: the whole slice through the browser, plus the existing fixture provider (`app/providers/fixture.server.ts`) and its Dune Chronicles fixture data.

- [ ] **Step 1: Write the e2e test** — create `e2e/series-management.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

const jsonl = [
  '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 1."]}',
  '{"title":"Solo Book / Some Author.","authors":["Author, Some."],"isbns":[],"series":["Solo Series ; bk. 1."]}',
].join("\n");

test("series list, rename, merge, and undo", async ({ page }) => {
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

  await page.goto("/series");
  await expect(page.locator("table")).toContainText("Dune Chronicles");
  await expect(page.locator("table")).toContainText("Solo Series");

  await page.click("table >> text=Solo Series");
  await page.fill('input[name="name"]', "Solo Series Renamed");
  await page.click("button:has-text('Rename')");
  await expect(page.locator("h1")).toContainText("Solo Series Renamed");

  await page.selectOption("select[name=targetId]", { label: "Dune Chronicles" });
  await page.click("button:has-text('Merge this series into selected')");
  await page.waitForURL(/\/series\/\d+/);
  await expect(page.locator("h1")).toContainText("Dune Chronicles");
  await expect(page.locator("body")).toContainText("Undo merge of Solo Series Renamed");

  await page.click("button:has-text('Undo merge')");
  await page.waitForURL(/\/series\/\d+/);
  await expect(page.locator("h1")).toContainText("Solo Series Renamed");

  await page.goto("/series");
  await expect(page.locator("table")).toContainText("Solo Series Renamed");
});
```

- [ ] **Step 2: Run the full unit suite, then e2e**

Run: `npx vitest run`
Expected: PASS.

Run: `npm run e2e`
Expected: PASS — `core-loop.spec.ts`, `releases.spec.ts`, and the new `series-management.spec.ts` all pass.

- [ ] **Step 3: Commit**

```bash
git add e2e/series-management.spec.ts
git commit -m "test: e2e series list, rename, merge, and undo flow"
```

---

### Task 8: Full verification

**Files:**
- No new code expected; fixes only if verification fails.

- [ ] **Step 1: Full local verification**

Run: `npx vitest run && npm run typecheck && npm run e2e`
Expected: all PASS. Fix and commit anything that fails before proceeding.
