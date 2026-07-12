# Phase 3 Slice — Series Identity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the data-quality problems observed in the Phase 1 acceptance run — forked series, Google Books 429s, DVDs stuck in review, alphabetical "last read" — so Phase 2 builds on trustworthy series identity.

**Architecture:** Normalized series matching at ingest plus one shared merge routine used by both an idempotent startup repair and a manual merge action on the series detail page. Provider hardening (API key + 429 backoff) lives in the shared `cachedFetchJson` helper. A schema migration adds `consumption_event.source_ordinal` (SJPL `record_num`) and backfills it; last-read selection uses it instead of sort order.

**Tech Stack:** React Router 8 (fs-routes), Drizzle ORM 0.45 + better-sqlite3, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-07-12-phase-3-slice-series-identity-design.md`

## Global Constraints

- Node 22 (CI pins it; local may be 24 — don't use >22 APIs).
- Drizzle 0.45 sync driver: `insert(...).returning().all()` — `.returning()` alone does not execute.
- Parameterized SQL only; never interpolate user input.
- New migrations via `npx drizzle-kit generate --name=<name>` after editing `app/db/schema.ts` (keeps snapshots true); data statements may be appended to the generated file with `--> statement-breakpoint` separators.
- Match existing style: no added comments/docstrings, compact route modules, tests in `tests/*.test.ts` with `createTestDb()`.
- Commit after every task; never push or merge without the user.
- The live DB `data/app.db` at the repo root is the acceptance fixture (763 works / 121 series). Migrations run on app start. **Back it up before first app launch on this branch** (Task 13 handles the real-corpus run; do not launch the app against root data before then without `cp data/app.db data/app.db.bak`).

---

### Task 1: `normalizeSeriesName` in normalize.ts

**Files:**
- Modify: `app/lib/normalize.ts`
- Test: `tests/normalize.test.ts`

**Interfaces:**
- Produces: `normalizeSeriesName(raw: string): string` — lowercase, strips one leading article (the/a/an), strips punctuation, collapses whitespace. `matchKey` refactors to reuse it (identical logic already inline there).

- [ ] **Step 1: Write the failing test** — append to `tests/normalize.test.ts`:

```ts
test("normalizeSeriesName collapses casing, articles, punctuation", () => {
  expect(normalizeSeriesName("The Dresden files")).toBe("dresden files");
  expect(normalizeSeriesName("Dresden files.")).toBe("dresden files");
  expect(normalizeSeriesName("A series of unfortunate events")).toBe(
    normalizeSeriesName("Series of unfortunate events ;"),
  );
  expect(normalizeSeriesName("Who was-- ?")).toBe(normalizeSeriesName("Who was?"));
});
```

Add `normalizeSeriesName` to the imports at the top of the file.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/normalize.test.ts`
Expected: FAIL — `normalizeSeriesName` is not exported.

- [ ] **Step 3: Implement** — in `app/lib/normalize.ts`, add the function and refactor `matchKey` to use it (the inline `norm` is identical):

```ts
export function normalizeSeriesName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^(the|a|an)\s+/u, "")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchKey(title: string, author?: string): string {
  return author
    ? `${normalizeSeriesName(title)}|${normalizeSeriesName(author)}`
    : `${normalizeSeriesName(title)}|`;
}
```

(Delete the old inline `norm` arrow function.)

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/normalize.test.ts`
Expected: PASS (all, including existing `matchKey` tests — the refactor must not change behavior).

- [ ] **Step 5: Commit** (include the spec + this plan in this first commit)

```bash
git add app/lib/normalize.ts tests/normalize.test.ts docs/superpowers/specs/2026-07-12-phase-3-slice-series-identity-design.md docs/superpowers/plans/2026-07-12-phase-3-slice-series-identity.md
git commit -m "feat: add normalizeSeriesName, reuse it in matchKey"
```

---

### Task 2: Normalized series matching in `ingestCandidate`

**Files:**
- Modify: `app/lib/catalog.server.ts` (the `if (c.seriesName)` block, currently lines 70–75)
- Test: `tests/catalog.test.ts`

**Interfaces:**
- Consumes: `normalizeSeriesName` from Task 1.
- Produces: `ingestCandidate` attaches works to an existing series whose normalized name matches, instead of creating a fork. Display name of an existing series is not changed here.

- [ ] **Step 1: Write the failing test** — append to `tests/catalog.test.ts`:

```ts
test("ingestCandidate reuses series whose normalized name matches", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "S1", title: "Storm Front", authors: ["Jim Butcher"], isbns: [],
    seriesName: "The Dresden files", seriesPosition: 1,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "S2", title: "Cold Days", authors: ["Jim Butcher"], isbns: [],
    seriesName: "Dresden files.", seriesPosition: 14,
  });
  const rows = db.select().from(series).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].name).toBe("The Dresden files");
  const links = db.select().from(seriesWork).where(eq(seriesWork.seriesId, rows[0].id)).all();
  expect(links).toHaveLength(2);
});
```

Ensure `series`, `seriesWork`, and `eq` are imported in the test file (match its existing import style).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/catalog.test.ts`
Expected: FAIL — 2 series rows found.

- [ ] **Step 3: Implement** — replace the series block in `ingestCandidate`:

```ts
  if (c.seriesName) {
    const wanted = normalizeSeriesName(c.seriesName);
    const match = db.select().from(series).all()
      .find((s) => normalizeSeriesName(s.name) === wanted);
    let seriesId: number;
    if (match) {
      seriesId = match.id;
    } else {
      const [s] = db.insert(series).values({ name: c.seriesName }).returning().all();
      seriesId = s.id;
    }
    db.insert(seriesWork).values({ seriesId, workId: w.id, position: c.seriesPosition })
      .onConflictDoNothing().run();
  }
```

Add `normalizeSeriesName` to the import from `./normalize`.

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/catalog.test.ts tests/import.test.ts tests/series.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/catalog.server.ts tests/catalog.test.ts
git commit -m "feat: match series by normalized name at ingest"
```

---

### Task 3: `mergeSeries` routine

**Files:**
- Modify: `app/lib/series.server.ts`
- Test: `tests/series.test.ts`

**Interfaces:**
- Consumes: Drizzle tables `series`, `seriesWork` from `app/db/schema`.
- Produces: `mergeSeries(db: Db, targetId: number, sourceId: number): void` — transactional; re-points `series_work` (dedupes, prefers non-null position), keeps the longer display name on the target, deletes the source. Throws `Error("series not found")` if either id is missing. No-op when `targetId === sourceId`.

- [ ] **Step 1: Write the failing tests** — append to `tests/series.test.ts`:

```ts
test("mergeSeries repoints links, keeps positions and longer name", () => {
  const db = createTestDb();
  const mk = (ext: string, title: string, seriesName: string, pos?: number) =>
    ingestCandidate(db, {
      provider: "t", externalId: ext, title, authors: [], isbns: [],
      seriesName, ...(pos !== undefined ? { seriesPosition: pos } : {}),
    }).workId;
  const shared = mk("M1", "Storm Front", "Dresden Files X");
  const only = mk("M2", "Cold Days", "Dresden Files Y!!", 14);
  const [a] = db.select().from(series).where(eq(series.name, "Dresden Files X")).all();
  const [b] = db.select().from(series).where(eq(series.name, "Dresden Files Y!!")).all();
  db.insert(seriesWork).values({ seriesId: b.id, workId: shared, position: 1 }).onConflictDoNothing().run();

  mergeSeries(db, a.id, b.id);

  expect(db.select().from(series).all().map((s) => s.name)).toEqual(["Dresden Files Y!!"]);
  const links = db.select().from(seriesWork).where(eq(seriesWork.seriesId, a.id)).all();
  expect(links).toHaveLength(2);
  expect(links.find((l) => l.workId === shared)?.position).toBe(1);
  expect(links.find((l) => l.workId === only)?.position).toBe(14);
});

test("mergeSeries rejects unknown ids and self-merge is a no-op", () => {
  const db = createTestDb();
  const w = ingestCandidate(db, {
    provider: "t", externalId: "M3", title: "Solo", authors: [], isbns: [], seriesName: "Only",
  }).workId;
  const [s] = db.select().from(series).where(eq(series.name, "Only")).all();
  expect(() => mergeSeries(db, s.id, 999)).toThrow("series not found");
  mergeSeries(db, s.id, s.id);
  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, w)).all()).toHaveLength(1);
});
```

Setup notes: "Dresden Files X" and "Dresden Files Y!!" normalize differently, so Task 2's matching keeps them as two series; `shared` is linked to the target without a position and to the source with position 1 (tests the position-preference branch); `only` carries position 14 through the repoint. "Dresden Files Y!!" (16 chars) is longer than "Dresden Files X" (15), which exercises the longest-name rule — after merging, the surviving series (id `a.id`) carries the source's name. Import `mergeSeries` alongside `seriesProgress`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — `mergeSeries` is not exported.

- [ ] **Step 3: Implement** — in `app/lib/series.server.ts`:

```ts
import { and, eq } from "drizzle-orm";
import { series, seriesWork } from "../db/schema";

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
    for (const link of db.select().from(seriesWork).where(eq(seriesWork.seriesId, sourceId)).all()) {
      const existing = byWork.get(link.workId);
      if (!existing) {
        db.insert(seriesWork).values({ seriesId: targetId, workId: link.workId, position: link.position }).run();
      } else if (existing.position === null && link.position !== null) {
        db.update(seriesWork).set({ position: link.position })
          .where(and(eq(seriesWork.seriesId, targetId), eq(seriesWork.workId, link.workId))).run();
      }
    }
    db.delete(seriesWork).where(eq(seriesWork.seriesId, sourceId)).run();
    if (source.name.length > target.name.length) {
      db.update(series).set({ name: source.name }).where(eq(series.id, targetId)).run();
    }
    db.delete(series).where(eq(series.id, sourceId)).run();
  });
}
```

(`db.transaction` with the sync driver takes a synchronous callback — same pattern as `attachWork` in `app/lib/import.server.ts`.)

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/series.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/series.server.ts tests/series.test.ts
git commit -m "feat: add transactional mergeSeries routine"
```

---

### Task 4: Startup repair `mergeDuplicateSeries`

**Files:**
- Modify: `app/lib/series.server.ts`, `app/db/client.server.ts`
- Test: `tests/series.test.ts`

**Interfaces:**
- Consumes: `mergeSeries` (Task 3), `normalizeSeriesName` (Task 1).
- Produces: `mergeDuplicateSeries(db: Db): number` — groups series by `normalizeSeriesName(name)|mediaType`, merges each group into its lowest-id member via `mergeSeries`, returns the number of merges. Idempotent. `client.server.ts` calls it in `create()` right after `migrate(...)` (skipped for `:memory:`? No — run always; it's a no-op on clean DBs and tests may rely on it being active).

Design note (spec deviation, agreed at planning): this replaces the spec's "one-time merge migration" — the shared TS routine can't run inside a SQL migration, and an idempotent startup repair both fixes the existing corpus and self-heals any future fork, with exactly one merge code path.

- [ ] **Step 1: Write the failing test** — append to `tests/series.test.ts`:

```ts
test("mergeDuplicateSeries collapses normalized-name duplicates", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "The Dresden files" }).run();
  db.insert(series).values({ name: "Dresden files" }).run();
  db.insert(series).values({ name: "Murderbot" }).run();
  expect(mergeDuplicateSeries(db)).toBe(1);
  const names = db.select().from(series).all().map((s) => s.name).sort();
  expect(names).toEqual(["Murderbot", "The Dresden files"]);
  expect(mergeDuplicateSeries(db)).toBe(0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — `mergeDuplicateSeries` is not exported.

- [ ] **Step 3: Implement** — in `app/lib/series.server.ts`:

```ts
import { normalizeSeriesName } from "./normalize";

export function mergeDuplicateSeries(db: Db): number {
  const groups = new Map<string, { id: number }[]>();
  for (const s of db.select().from(series).all()) {
    const key = `${normalizeSeriesName(s.name)}|${s.mediaType}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  let merged = 0;
  for (const group of groups.values()) {
    const [target, ...rest] = [...group].sort((a, b) => a.id - b.id);
    for (const s of rest) {
      mergeSeries(db, target.id, s.id);
      merged++;
    }
  }
  return merged;
}
```

In `app/db/client.server.ts`, inside `create()` after `migrate(db, { migrationsFolder: "drizzle" });` add:

```ts
  mergeDuplicateSeries(db);
```

with `import { mergeDuplicateSeries } from "../lib/series.server";` (type-only cycle with `Db` is fine — `Db` is imported as a type).

- [ ] **Step 4: Run the full suite** (client.server change affects every test)

Run: `npx vitest run`
Expected: PASS (all files).

- [ ] **Step 5: Commit**

```bash
git add app/lib/series.server.ts app/db/client.server.ts tests/series.test.ts
git commit -m "feat: self-heal duplicate series on startup"
```

---

### Task 5: Migration — `source_ordinal` column + corpus repairs

**Files:**
- Modify: `app/db/schema.ts` (consumption_event table)
- Create: `drizzle/0002_source_ordinal.sql` (via drizzle-kit; exact name will differ)
- Test: `tests/db.test.ts`

**Interfaces:**
- Produces: `consumptionEvent.sourceOrdinal` (`integer("source_ordinal")`, nullable) in the schema; migration backfills it from `raw_data`'s `record_num` and repairs `[videorecording]` work titles/media_type.

- [ ] **Step 1: Update schema** — in `app/db/schema.ts`, add to `consumptionEvent` after `occurredAt`:

```ts
  sourceOrdinal: integer("source_ordinal"),
```

- [ ] **Step 2: Generate the migration**

Run: `npx drizzle-kit generate --name=source_ordinal`
Expected: creates `drizzle/0002_source_ordinal.sql` containing `ALTER TABLE \`consumption_event\` ADD \`source_ordinal\` integer;` plus `drizzle/meta/0002_snapshot.json` and a journal entry.

- [ ] **Step 3: Append data repairs** to the generated SQL file:

```sql
--> statement-breakpoint
UPDATE consumption_event
SET source_ordinal = CAST(json_extract(raw_data, '$.record_num') AS INTEGER)
WHERE source = 'sjpl' AND raw_data IS NOT NULL AND json_valid(raw_data)
  AND json_extract(raw_data, '$.record_num') IS NOT NULL;
--> statement-breakpoint
UPDATE work SET
  media_type = 'movie',
  title = trim(replace(title, '[videorecording]', ''))
WHERE title LIKE '%[videorecording]%';
```

- [ ] **Step 4: Write a test that the column exists and accepts values** — append to `tests/db.test.ts`:

```ts
test("consumption_event has source_ordinal", () => {
  const db = createTestDb();
  const cols = db.$client.prepare("PRAGMA table_info(consumption_event)").all() as { name: string }[];
  expect(cols.map((c) => c.name)).toContain("source_ordinal");
});
```

- [ ] **Step 5: Run tests**

Run: `npx vitest run tests/db.test.ts && npm run typecheck`
Expected: PASS / clean.

- [ ] **Step 6: Commit**

```bash
git add app/db/schema.ts drizzle/
git add tests/db.test.ts
git commit -m "feat: add consumption_event.source_ordinal with corpus backfill"
```

---

### Task 6: Stamp the ordinal at import

**Files:**
- Modify: `app/lib/catalog.server.ts` (`addConsumptionEvent`), `app/lib/import.server.ts` (`attachWork`)
- Test: `tests/import.test.ts`

**Interfaces:**
- Consumes: `sourceOrdinal` column (Task 5).
- Produces: `addConsumptionEvent(db, workId, e)` accepts `sourceOrdinal?: number`; `attachWork` extracts `record_num` from the item's raw JSON and passes it through.

- [ ] **Step 1: Write the failing test** — append to `tests/import.test.ts` (mirror the file's existing setup helpers for batches/providers):

```ts
test("processBatch stamps source_ordinal from record_num", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromJsonl(
    db,
    '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[],"record_num":42}',
  );
  await processBatch(db, batchId, [stubProvider]);
  const [ev] = db.select().from(consumptionEvent).all();
  expect(ev.sourceOrdinal).toBe(42);
});
```

`stubProvider` = whatever auto-resolving fake provider the file already uses (reuse the existing one; if it's constructed inline per test, copy that construction). Import `consumptionEvent` from the schema.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/import.test.ts`
Expected: FAIL — `sourceOrdinal` is null.

- [ ] **Step 3: Implement.** In `app/lib/catalog.server.ts`:

```ts
export function addConsumptionEvent(
  db: Db,
  workId: number,
  e: { source: "sjpl" | "manual" | "barcode" | "vision"; occurredAt?: string; rawData?: string; editionId?: number; sourceOrdinal?: number },
): void {
  db.insert(consumptionEvent).values({ workId, ...e }).run();
}
```

In `app/lib/import.server.ts` `attachWork`, replace the `addConsumptionEvent` call:

```ts
    let sourceOrdinal: number | undefined;
    try {
      const raw = JSON.parse(item.raw) as { record_num?: unknown };
      if (typeof raw.record_num === "number") sourceOrdinal = raw.record_num;
    } catch {
      // raw isn't JSON; no ordinal
    }
    addConsumptionEvent(db, workId, { source: "sjpl", rawData: item.raw, sourceOrdinal });
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/import.test.ts tests/catalog.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/catalog.server.ts app/lib/import.server.ts tests/import.test.ts
git commit -m "feat: stamp consumption events with SJPL record ordinal"
```

---

### Task 7: Ordinal-aware last-read in `seriesProgress`

**Files:**
- Modify: `app/lib/series.server.ts` (`seriesProgress`)
- Test: `tests/series.test.ts`

**Interfaces:**
- Consumes: `source_ordinal` (Tasks 5–6).
- Produces: `seriesProgress` unchanged signature; `lastReadWorkId` is now the read work with the greatest `(max occurred_at, max source_ordinal)` over its consumption events, ties resolved by later sort order (preserves current behavior when no events exist).

- [ ] **Step 1: Write the failing test** — append to `tests/series.test.ts`:

```ts
test("last read follows source_ordinal, not alphabetical order", () => {
  const db = createTestDb();
  const mk = (n: number, title: string) =>
    ingestCandidate(db, {
      provider: "t", externalId: `O${n}`, title, authors: [], isbns: [],
      seriesName: "Ordinal Series",
    }).workId;
  const storm = mk(1, "Storm Front");
  const battle = mk(2, "Battle Ground");
  upsertLibraryEntry(db, storm, { status: "read" });
  upsertLibraryEntry(db, battle, { status: "read" });
  addConsumptionEvent(db, storm, { source: "sjpl", sourceOrdinal: 481 });
  addConsumptionEvent(db, battle, { source: "sjpl", sourceOrdinal: 532 });
  const [s] = db.select().from(series).where(eq(series.name, "Ordinal Series")).all();
  const p = seriesProgress(db, s.id);
  expect(p.lastReadWorkId).toBe(battle);
});
```

Import `addConsumptionEvent` from `../app/lib/catalog.server`. (Alphabetical fallback would pick Storm Front — that's the bug being fixed.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/series.test.ts`
Expected: FAIL — `lastReadWorkId` is `storm`'s id.

- [ ] **Step 3: Implement** — in `seriesProgress`, replace the query and last-read loop:

```ts
  const works = db.$client.prepare(
    `SELECT w.id workId, w.title, sw.position, le.status,
            ce.max_occurred lastReadAt, ce.max_ordinal lastOrdinal
     FROM series_work sw
     JOIN work w ON w.id = sw.work_id
     LEFT JOIN library_entry le ON le.work_id = w.id
     LEFT JOIN (
       SELECT work_id, max(occurred_at) max_occurred, max(source_ordinal) max_ordinal
       FROM consumption_event GROUP BY work_id
     ) ce ON ce.work_id = w.id
     WHERE sw.series_id = ?
     ORDER BY sw.position IS NULL, sw.position, w.title COLLATE NOCASE`,
  ).all(seriesId) as {
    workId: number; title: string; position: number | null; status: string | null;
    lastReadAt: string | null; lastOrdinal: number | null;
  }[];

  let lastReadWorkId: number | null = null;
  let best: { at: string; ord: number } | null = null;
  for (const w of works) {
    if (w.status !== "read") continue;
    const cur = { at: w.lastReadAt ?? "", ord: w.lastOrdinal ?? -1 };
    if (!best || cur.at > best.at || (cur.at === best.at && cur.ord >= best.ord)) {
      best = cur;
      lastReadWorkId = w.workId;
    }
  }
```

(The `>=` keeps "later in sort order wins ties," which is exactly the old behavior when no events exist — the two pre-existing `seriesProgress` tests must stay green.)

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/series.test.ts tests/routes.series.test.ts`
Expected: PASS, including the two pre-existing progress tests.

- [ ] **Step 5: Commit**

```bash
git add app/lib/series.server.ts tests/series.test.ts
git commit -m "feat: pick last-read by consumption recency ordinal"
```

---

### Task 8: Movie detection at resolve time

**Files:**
- Modify: `app/providers/types.ts`, `app/lib/catalog.server.ts`, `app/lib/resolve.server.ts`
- Test: `tests/resolve.test.ts`, `tests/catalog.test.ts`

**Interfaces:**
- Produces: `WorkCandidate.mediaType?: "book" | "movie" | "tv" | "podcast"`; `ingestCandidate` writes it to `work.media_type`; `detectMovie(record: SjplRecord): WorkCandidate | null` exported from `resolve.server.ts`; `resolveSjplRecord` short-circuits to `{ kind: "auto", candidate, method: "direct" }` for movie records (no provider calls); `Resolution` auto method union gains `"direct"`.

- [ ] **Step 1: Write the failing tests.** Append to `tests/resolve.test.ts`:

```ts
test("detectMovie recognizes videorecording markers and cleans title", () => {
  const c = detectMovie({
    title: "Big [videorecording] / Twentieth Century Fox ; director, Penny Marshall.",
    authors: [], isbns: [], series: [],
  });
  expect(c).toMatchObject({ provider: "sjpl", title: "Big", mediaType: "movie" });
  expect(detectMovie({ title: "Dune / Frank Herbert.", authors: [], isbns: [], series: [] })).toBeNull();
});

test("resolveSjplRecord resolves movies directly without providers", async () => {
  const r = await resolveSjplRecord(
    { title: "Split [DVD] / Universal.", authors: [], isbns: [], series: [] },
    [],
  );
  expect(r).toMatchObject({ kind: "auto", method: "direct" });
});
```

Append to `tests/catalog.test.ts`:

```ts
test("ingestCandidate honors candidate mediaType", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "sjpl", externalId: "movie:big", title: "Big", authors: [], isbns: [], mediaType: "movie",
  });
  const [w] = db.select().from(work).where(eq(work.id, workId)).all();
  expect(w.mediaType).toBe("movie");
});
```

(Import `work` in the catalog test and `detectMovie` in the resolve test.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/resolve.test.ts tests/catalog.test.ts`
Expected: FAIL — `detectMovie` not exported; `mediaType` not a known property.

- [ ] **Step 3: Implement.** In `app/providers/types.ts` add to `WorkCandidate`:

```ts
  mediaType?: "book" | "movie" | "tv" | "podcast";
```

In `app/lib/catalog.server.ts` `ingestCandidate`, extend the work insert:

```ts
  const [w] = db.insert(work).values({
    title: c.title,
    firstPublicationYear: c.firstPublicationYear,
    ...(c.mediaType ? { mediaType: c.mediaType } : {}),
  }).returning().all();
```

In `app/lib/resolve.server.ts`:

```ts
const movieMarkerRe = /\[(?:videorecording|dvd|blu-?ray(?:\s+disc)?)\]/i;

export function detectMovie(record: SjplRecord): WorkCandidate | null {
  const rawTitle = record.title ?? "";
  if (!movieMarkerRe.test(rawTitle)) return null;
  const title = parseSjplTitle(rawTitle.replace(movieMarkerRe, " ").replace(/\s+/g, " "));
  if (!title) return null;
  return {
    provider: "sjpl",
    externalId: `movie:${matchKey(title)}`,
    title,
    authors: record.authors.map(normalizeCreatorName).filter(Boolean),
    isbns: [],
    mediaType: "movie",
  };
}
```

Change the `Resolution` auto variant to `method: "isbn" | "title_author" | "direct"`, and at the top of `resolveSjplRecord` (before the ISBN loop):

```ts
  const movie = detectMovie(record);
  if (movie) return { kind: "auto", candidate: mergeSeriesFromRecord(movie, record.series), method: "direct" };
```

- [ ] **Step 4: Run tests + typecheck**

Run: `npx vitest run tests/resolve.test.ts tests/catalog.test.ts tests/import.test.ts && npm run typecheck`
Expected: PASS / clean. If the `method` union widening breaks a routes test asserting method values, update that assertion to include `"direct"`.

- [ ] **Step 5: Commit**

```bash
git add app/providers/types.ts app/lib/catalog.server.ts app/lib/resolve.server.ts tests/resolve.test.ts tests/catalog.test.ts
git commit -m "feat: import SJPL videorecordings directly as movies"
```

---

### Task 9: Google Books API key

**Files:**
- Modify: `app/lib/config.server.ts`, `app/providers/http.server.ts`, `app/providers/googlebooks.server.ts`, `.env.example`
- Test: `tests/googlebooks.test.ts`, `tests/config.test.ts`

**Interfaces:**
- Produces: `googleBooksApiKey(): string | undefined` in config; `cachedFetchJson` opts gain `fetchUrl?: string` — the cache key stays `url`, the network request uses `fetchUrl ?? url` (keeps the secret out of cache keys and cache validity independent of key rotation); GB provider appends `&key=...` to `fetchUrl` only.

- [ ] **Step 1: Write the failing tests.** Append to `tests/config.test.ts` (match its env save/restore idiom):

```ts
test("googleBooksApiKey reads env and defaults to undefined", () => {
  delete process.env.GOOGLE_BOOKS_API_KEY;
  expect(googleBooksApiKey()).toBeUndefined();
  process.env.GOOGLE_BOOKS_API_KEY = "k123";
  expect(googleBooksApiKey()).toBe("k123");
});
```

Append to `tests/googlebooks.test.ts` (match its fetch-stubbing idiom):

```ts
test("appends API key to request but not cache key", async () => {
  process.env.GOOGLE_BOOKS_API_KEY = "k123";
  const db = createTestDb();
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [] })));
  vi.stubGlobal("fetch", fetchMock);
  await googleBooksProvider(db).searchWorks({ title: "Dune" });
  expect(String(fetchMock.mock.calls[0][0])).toContain("key=k123");
  const [row] = db.$client.prepare("SELECT key FROM provider_cache").all() as { key: string }[];
  expect(row.key).not.toContain("key=k123");
  delete process.env.GOOGLE_BOOKS_API_KEY;
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/config.test.ts tests/googlebooks.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** `app/lib/config.server.ts`:

```ts
export function googleBooksApiKey(): string | undefined {
  return process.env.GOOGLE_BOOKS_API_KEY || undefined;
}
```

`app/providers/http.server.ts` — extend opts and the fetch call:

```ts
  opts: { ttlSeconds?: number; minIntervalMs?: number; fetchUrl?: string } = {},
```

```ts
  const res = await fetch(opts.fetchUrl ?? url, { headers: { "User-Agent": "did-I-read-that (personal tracker)" } });
```

`app/providers/googlebooks.server.ts` `query`:

```ts
async function query(db: Db, q: string): Promise<WorkCandidate[]> {
  const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=10`;
  const key = googleBooksApiKey();
  const fetchUrl = key ? `${url}&key=${encodeURIComponent(key)}` : url;
  const json = (await cachedFetchJson(db, "googlebooks", url, { minIntervalMs: 500, fetchUrl })) as { items?: Volume[] };
  return (json.items ?? []).filter((v) => v.volumeInfo?.title).map(toCandidate);
}
```

with `import { googleBooksApiKey } from "../lib/config.server";`. Add to `.env.example`:

```
GOOGLE_BOOKS_API_KEY=   # optional; raises Google Books quota (console.cloud.google.com → Books API → credentials)
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/config.test.ts tests/googlebooks.test.ts tests/provider-http.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/config.server.ts app/providers/http.server.ts app/providers/googlebooks.server.ts .env.example tests/config.test.ts tests/googlebooks.test.ts
git commit -m "feat: support optional Google Books API key"
```

---

### Task 10: 429 backoff in `cachedFetchJson`

**Files:**
- Modify: `app/providers/http.server.ts`
- Test: `tests/provider-http.test.ts`

**Interfaces:**
- Produces: `cachedFetchJson` opts gain `retryDelaysMs?: number[]` (default `[2000, 8000, 30000]`). On HTTP 429 it waits `retryDelaysMs[attempt]` and refetches; after exhausting retries the existing `"<provider> 429 for <url>"` error is thrown unchanged. Non-429 errors are not retried.

- [ ] **Step 1: Write the failing tests** — append to `tests/provider-http.test.ts`:

```ts
test("retries 429 with backoff then succeeds", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response("slow down", { status: 429 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 2 })));
  vi.stubGlobal("fetch", fetchMock);
  const out = await cachedFetchJson(db, "test", "https://x/3", { minIntervalMs: 0, retryDelaysMs: [0] });
  expect(out).toEqual({ ok: 2 });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("gives up after retries exhausted and does not retry non-429", async () => {
  const db = createTestDb();
  const always429 = vi.fn().mockResolvedValue(new Response("no", { status: 429 }));
  vi.stubGlobal("fetch", always429);
  await expect(cachedFetchJson(db, "test", "https://x/4", { minIntervalMs: 0, retryDelaysMs: [0, 0] }))
    .rejects.toThrow("429");
  expect(always429).toHaveBeenCalledTimes(3);

  const once500 = vi.fn().mockResolvedValue(new Response("no", { status: 500 }));
  vi.stubGlobal("fetch", once500);
  await expect(cachedFetchJson(db, "test", "https://x/5", { minIntervalMs: 0, retryDelaysMs: [0] }))
    .rejects.toThrow("500");
  expect(once500).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/provider-http.test.ts`
Expected: FAIL — one fetch call, rejects with 429 on the first test.

- [ ] **Step 3: Implement** — in `cachedFetchJson`, replace the single fetch:

```ts
  const { ttlSeconds = 60 * 60 * 24 * 7, minIntervalMs = 1000, fetchUrl, retryDelaysMs = [2000, 8000, 30000] } = opts;
```

```ts
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    await throttle(provider, minIntervalMs);
    res = await fetch(fetchUrl ?? url, { headers: { "User-Agent": "did-I-read-that (personal tracker)" } });
    if (res.status !== 429 || attempt >= retryDelaysMs.length) break;
    await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
  }
  if (!res.ok) throw new Error(`${provider} ${res.status} for ${url}`);
```

(opts type: `{ ttlSeconds?: number; minIntervalMs?: number; fetchUrl?: string; retryDelaysMs?: number[] }`.)

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/provider-http.test.ts tests/googlebooks.test.ts tests/openlibrary.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/providers/http.server.ts tests/provider-http.test.ts
git commit -m "feat: retry provider fetches on 429 with backoff"
```

---

### Task 11: Manual merge action on the series page

**Files:**
- Modify: `app/routes/_app.series.$id.tsx`, spec §2 wording (`docs/superpowers/specs/2026-07-12-phase-3-slice-series-identity-design.md`)
- Test: `tests/routes.series.test.ts`

**Interfaces:**
- Consumes: `mergeSeries` (Task 3).
- Produces: series detail page gains an action — POST `{ intent: "merge", targetId }` merges the *current* series into the target and redirects to `/series/<targetId>`; loader additionally returns `otherSeries: { id: number; name: string }[]` for the picker. 404 on unknown target (via `mergeSeries` throw → catch → 404 Response). Spec §2 amended: "series detail page" instead of "series list" (no list page exists).

- [ ] **Step 1: Write the failing test** — append to `tests/routes.series.test.ts` (reuse its `authedRequest` helper and seeding style):

```ts
test("merge action folds current series into target and redirects", async () => {
  const db = getDb();
  const mk = (ext: string, title: string, seriesName: string) =>
    ingestCandidate(db, { provider: "t", externalId: ext, title, authors: [], isbns: [], seriesName });
  mk("R1", "Storm Front", "Dresden A");
  mk("R2", "Cold Days", "Dresden B");
  const all = db.select().from(series).all();
  const a = all.find((s) => s.name === "Dresden A")!;
  const b = all.find((s) => s.name === "Dresden B")!;
  const form = new FormData();
  form.set("intent", "merge");
  form.set("targetId", String(a.id));
  const { action } = await import("../app/routes/_app.series.$id");
  const res = (await action(
    { request: await authedRequest(`http://x/series/${b.id}`, { method: "POST", body: form }), params: { id: String(b.id) } } as never,
  )) as Response;
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${a.id}`);
  expect(db.select().from(series).all().map((s) => s.name)).not.toContain("Dresden B");
});
```

Adapt the exact `action(...)` invocation and `authedRequest` usage to the file's existing conventions — it already tests the loader with the same shape.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/routes.series.test.ts`
Expected: FAIL — route exports no `action`.

- [ ] **Step 3: Implement** — in `app/routes/_app.series.$id.tsx`:

```tsx
import { Form, Link, redirect, useLoaderData } from "react-router";
import { eq, ne } from "drizzle-orm";
import { series } from "../db/schema";
import { mergeSeries, seriesProgress } from "../lib/series.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const otherSeries = db.select({ id: series.id, name: series.name }).from(series)
    .where(ne(series.id, Number(params.id))).all();
  return { ...seriesProgress(db, Number(params.id)), otherSeries };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  if (String(form.get("intent")) !== "merge") throw new Response("bad intent", { status: 400 });
  const targetId = Number(form.get("targetId"));
  if (!Number.isInteger(targetId)) throw new Response("bad target", { status: 400 });
  try {
    mergeSeries(getDb(), targetId, Number(params.id));
  } catch {
    throw new Response("series not found", { status: 404 });
  }
  return redirect(`/series/${targetId}`);
}
```

And in the component, after the `<ol>`:

```tsx
      {p.otherSeries.length ? (
        <Form method="post">
          <input type="hidden" name="intent" value="merge" />
          <select name="targetId">
            {p.otherSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>{" "}
          <button type="submit">Merge this series into selected</button>
        </Form>
      ) : null}
```

(`const p = useLoaderData<typeof loader>();` already exists; `otherSeries` rides along.) Amend spec §2: replace "the series list gains a "merge into…" action" with "the series detail page gains a "merge into…" action (no series list page exists yet)".

- [ ] **Step 4: Run tests + typecheck**

Run: `npx vitest run tests/routes.series.test.ts && npm run typecheck`
Expected: PASS / clean.

- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.series.\$id.tsx tests/routes.series.test.ts docs/superpowers/specs/2026-07-12-phase-3-slice-series-identity-design.md
git commit -m "feat: manual series merge from the series page"
```

---

### Task 12: E2E asserts batch-page content

**Files:**
- Modify: `e2e/core-loop.spec.ts`

**Interfaces:** none — closes the test gap that hid the PR #3 route-nesting bug.

- [ ] **Step 1: Add the assertion** — in `e2e/core-loop.spec.ts` after the second `waitForURL(/\/import\/\d+/)` (the post-Process one):

```ts
  await expect(page.locator("h1")).toContainText("Batch #");
```

- [ ] **Step 2: Run the e2e suite**

Run: `npm run e2e`
Expected: PASS (requires the playwright browsers; `npx playwright install chromium` if missing).

- [ ] **Step 3: Commit**

```bash
git add e2e/core-loop.spec.ts
git commit -m "test: assert batch review page renders content"
```

---

### Task 13: Real-corpus acceptance run

**Files:** none created — this validates the spec's acceptance criteria against root `data/app.db`. Requires the user's `GOOGLE_BOOKS_API_KEY`.

- [ ] **Step 1: Full suite green**

Run: `npx vitest run && npm run typecheck`
Expected: all pass.

- [ ] **Step 2: Back up and stage the live DB into the worktree**

```bash
cp /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db.bak
mkdir -p data && cp /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db data/app.db
```

- [ ] **Step 3: Launch** — `.env` needs `APP_PASSWORD_HASH` (escape `$` as `\$` — Vite's dotenv-expand mangles bare `$`), `SESSION_SECRET`, and `GOOGLE_BOOKS_API_KEY` (ask the user for the key). `npm run dev`, wait for it to serve. Startup runs the migration (ordinal backfill, X-Men repair) and `mergeDuplicateSeries`.

- [ ] **Step 4: Verify acceptance criteria** (sqlite3 against `data/app.db` while the app runs):

```bash
sqlite3 -readonly data/app.db "select count(*) from series where name like '%resden%';"           # expect 1
sqlite3 -readonly data/app.db "select count(*) from series where name like '%nfortunate%';"       # expect 1
sqlite3 -readonly data/app.db "select count(*) from consumption_event where source_ordinal is not null;"  # expect ~800+
sqlite3 -readonly data/app.db "select title, media_type from work where title like '%X-Men%';"    # movie, no [videorecording]
```

Then log in, open the Dresden series page: **Last read: Battle Ground**. Retry every remaining rate-limited import item (POST intent=retry per item on its batch page, or via the UI); afterwards:

```bash
sqlite3 -readonly data/app.db "select count(*) from import_item where status='unresolved' and error like '%429%';"  # expect 0
```

- [ ] **Step 5: Copy the repaired DB back and report**

```bash
cp data/app.db /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db
```

Report each criterion with its observed value. Do not delete `app.db.bak` — the user decides when.

---

## Self-Review Notes

- Spec coverage: §1→T1–2, §2→T3–4+T11, §3→T9–10, §4 movies→T8, §4 ordinal→T5–7, §5 error handling→inside T3/T10/T11, testing section→per-task + T12, ops notes→T13 + Global Constraints.
- Deviations from spec (both agreed at planning, spec amended in T11 / noted in T4): merge-by-migration became idempotent startup repair; merge UI on detail page, not a list page.
- Type consistency: `mergeSeries(db, targetId, sourceId)` argument order is (target, source) everywhere — T3 def, T4 repair, T11 action (`mergeSeries(getDb(), targetId, Number(params.id))` merges current *into* target).
