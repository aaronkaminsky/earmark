# Follow State Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the three-value series follow status with two states (`active`, `archived`) and move "don't suggest this again" into its own table, so the follow UI is a single button instead of a dropdown of two indistinguishable options.

**Architecture:** `follow.status` narrows to `active | archived`; `active` keeps its meaning and all 26 existing rows. A new `follow_suppression` table, keyed `(target_type, target_id)` exactly like `follow`, records dismissed suggestions without creating a follow. One migration (0008) creates the table, extracts the 7 historical dismissals out of `follow`, and remaps the remainder to `archived` — in that order, because the extraction heuristic keys on `status = 'dropped'`.

**Tech Stack:** React Router 8 (file routes, loader/action), Drizzle ORM + better-sqlite3, Vitest, Playwright, Tailwind 4.

**Spec:** `docs/superpowers/specs/2026-09-12-follow-state-model-design.md`

## Global Constraints

- **Two status values, exactly:** `active` and `archived`. `paused` and `dropped` must not survive anywhere in `app/`, `tests/`, or `e2e/`.
- **`active` is never rewritten.** The migration must leave all existing `active` rows untouched, including `created_at` and `last_checked_at`.
- **Migrations must be idempotent and a no-op on an empty database.** `migrate()` runs at every startup including `createTestDb()` (`app/db/client.server.ts:18`).
- **Release listing stays status-blind.** `newReleaseCount`, `latestNewReleases`, `listReleases` and `seriesCandidates` (`app/lib/releases.server.ts:276-308`, `:243-252`) must NOT gain a status filter — archiving a series stops future checks but leaves its candidates on /releases.
- **Migration ordering is load-bearing:** suppression extraction runs before the `archived` remap, in the same `.sql` file.
- **Deviation from the spec, deliberate:** the spec describes remapping `series_merge_undo.deleted_follow_status` as migration step 4; this plan keeps that but folds all four data statements into the single generated 0008 file, so no journal entry is ever hand-written.
- Commit messages use the repo's lowercase conventional style (`feat:`, `refactor:`, `test:`). Do not add Co-Authored-By or session trailers.
- Run `npm run typecheck` before every commit; it runs `react-router typegen && tsc`.

---

### Task 1: Suppression table, migration, and dismissal path

Dismissing a suggested follow stops writing a `dropped` follow row and starts writing a suppression. The migration converts the 7 historical dismissals. Status vocabulary is untouched by this task.

**Files:**
- Modify: `app/db/schema.ts` (add table after `follow`, around line 108)
- Create: `drizzle/0008_<generated-name>.sql` (via drizzle-kit, then hand-edited)
- Modify: `app/lib/follows.server.ts:33-45` (`suggestedFollows`), plus a new export
- Modify: `app/routes/_app._index.tsx:82` (dismiss intent)
- Test: `tests/follows.test.ts`, `tests/migrations.test.ts` (new)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `followSuppression` table export from `app/db/schema.ts`; `suppressSeriesSuggestion(db: Db, seriesId: number): void` from `app/lib/follows.server.ts`.

- [ ] **Step 1: Write the failing test for suppression + suggestions**

Append to `tests/follows.test.ts`:

```ts
test("suggestedFollows skips a suppressed series and suppression is idempotent", () => {
  const db = createTestDb();
  const big = seed(db, "BigSeries", 3);
  const dismissed = seed(db, "Dismissed", 2);
  suppressSeriesSuggestion(db, dismissed);
  suppressSeriesSuggestion(db, dismissed);

  expect(suggestedFollows(db).map((x) => x.name)).toEqual(["BigSeries"]);
  expect(db.select().from(followSuppression).all()).toHaveLength(1);
  expect(db.select().from(follow).all()).toHaveLength(0);
  expect(big).toBeGreaterThan(0);
});
```

Extend the imports at the top of the file:

```ts
import { follow, followSuppression, series } from "../app/db/schema";
import {
  getSeriesFollow, setSeriesFollowStatus, suggestedFollows, suppressSeriesSuggestion,
} from "../app/lib/follows.server";
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx vitest run tests/follows.test.ts -t "suppressed"`
Expected: FAIL — `followSuppression` and `suppressSeriesSuggestion` are not exported.

- [ ] **Step 3: Add the table to the schema**

In `app/db/schema.ts`, directly after the `follow` table definition (which ends at line 108 with its `uniqueIndex`):

```ts
export const followSuppression = sqliteTable("follow_suppression", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  targetType: text("target_type", { enum: ["series", "creator"] }).notNull(),
  targetId: integer("target_id").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [uniqueIndex("follow_suppression_target").on(t.targetType, t.targetId)]);
```

- [ ] **Step 4: Generate the migration**

Run: `npx drizzle-kit generate`

This writes `drizzle/0008_<random-name>.sql`, `drizzle/meta/0008_snapshot.json`, and appends the `idx: 8` entry to `drizzle/meta/_journal.json`. Do not hand-edit the journal or the snapshot.

Verify the generated SQL contains only the `CREATE TABLE follow_suppression` and its `CREATE UNIQUE INDEX`. If it contains anything touching another table, stop — the working tree had uncommitted schema drift.

- [ ] **Step 5: Append the data migration to the generated file**

Append to `drizzle/0008_<generated-name>.sql`, keeping the existing statements first:

```sql
--> statement-breakpoint
INSERT OR IGNORE INTO `follow_suppression` (`target_type`, `target_id`)
SELECT f.`target_type`, f.`target_id`
FROM `follow` f
WHERE f.`status` = 'dropped'
  AND f.`last_checked_at` IS NULL
  AND NOT EXISTS (SELECT 1 FROM `release` r WHERE r.`follow_id` = f.`id`);--> statement-breakpoint
DELETE FROM `follow`
WHERE `status` = 'dropped'
  AND `last_checked_at` IS NULL
  AND NOT EXISTS (SELECT 1 FROM `release` r WHERE r.`follow_id` = `follow`.`id`);--> statement-breakpoint
UPDATE `follow` SET `status` = 'archived', `updated_at` = datetime('now')
WHERE `status` IN ('paused', 'dropped');--> statement-breakpoint
UPDATE `series_merge_undo` SET `deleted_follow_status` = 'archived'
WHERE `deleted_follow_status` IN ('paused', 'dropped');
```

The order is load-bearing: once the third statement runs, `dropped` no longer exists and the first two would match nothing.

- [ ] **Step 6: Add `suppressSeriesSuggestion` and filter `suggestedFollows`**

In `app/lib/follows.server.ts`, extend the schema import to `import { follow, followSuppression } from "../db/schema";` and add:

```ts
export function suppressSeriesSuggestion(db: Db, seriesId: number): void {
  db.insert(followSuppression)
    .values({ targetType: "series", targetId: seriesId })
    .onConflictDoNothing().run();
}
```

In `suggestedFollows`, add a second `NOT EXISTS` beside the existing one:

```sql
     WHERE NOT EXISTS (SELECT 1 FROM follow f WHERE f.target_type = 'series' AND f.target_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM follow_suppression fs
                       WHERE fs.target_type = 'series' AND fs.target_id = s.id)
```

- [ ] **Step 7: Run the test to verify it passes**

Run: `npx vitest run tests/follows.test.ts`
Expected: PASS, all tests in the file.

- [ ] **Step 8: Write the failing migration test**

Create `tests/migrations.test.ts`:

```ts
import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { follow, followSuppression, release, series } from "../app/db/schema";

/** The INSERT/DELETE/UPDATE statements shipped in a migration, in file order. */
function dataStatements(tag: string): string[] {
  const file = readdirSync("drizzle").find((f) => f.startsWith(tag) && f.endsWith(".sql"));
  if (!file) throw new Error(`no migration file for ${tag}`);
  return readFileSync(`drizzle/${file}`, "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => /^(INSERT|DELETE|UPDATE)/i.test(s));
}

function runDataStatements(db: ReturnType<typeof createTestDb>) {
  for (const stmt of dataStatements("0008")) db.$client.exec(stmt);
}

test("0008 turns a never-checked dropped follow into a suppression", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Dismissed", mediaType: "book" }).returning().all();
  db.insert(follow).values({ targetType: "series", targetId: s.id, status: "dropped" }).run();

  runDataStatements(db);

  expect(db.select().from(follow).all()).toHaveLength(0);
  const rows = db.select().from(followSuppression).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ targetType: "series", targetId: s.id });
});

test("0008 archives a dropped follow that was checked or has releases", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Real Follow", mediaType: "book" }).returning().all();
  const [f] = db.insert(follow).values({
    targetType: "series", targetId: s.id, status: "dropped",
    lastCheckedAt: "2026-08-23T22:26:19.339Z",
  }).returning().all();
  db.insert(release).values({
    followId: f.id, title: "A candidate", provider: "t", providerRef: "r1",
  }).run();

  runDataStatements(db);

  expect(db.select().from(followSuppression).all()).toHaveLength(0);
  const after = db.select().from(follow).all();
  expect(after).toHaveLength(1);
  expect(after[0].status).toBe("archived");
  expect(after[0].lastCheckedAt).toBe("2026-08-23T22:26:19.339Z");
  expect(db.select().from(release).all()).toHaveLength(1);
});

test("0008 leaves active follows alone and is idempotent", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Watched", mediaType: "book" }).returning().all();
  db.insert(follow).values({ targetType: "series", targetId: s.id, status: "active" }).run();

  runDataStatements(db);
  const first = db.select().from(follow).all();
  runDataStatements(db);
  const second = db.select().from(follow).all();

  expect(first).toEqual(second);
  expect(second[0].status).toBe("active");
  expect(db.select().from(followSuppression).all()).toHaveLength(0);
});
```

Note: these tests write `status: "dropped"` deliberately — that value is still in the TypeScript union until Task 2, and these tests are rewritten there.

- [ ] **Step 9: Run it to verify it passes**

Run: `npx vitest run tests/migrations.test.ts`
Expected: PASS ×3. If the first test fails with a foreign-key error, the `release` insert in test 2 is missing its `followId`.

- [ ] **Step 10: Switch the dashboard Dismiss button to suppression**

In `app/routes/_app._index.tsx`, change the import on line 20 and the dismiss branch on line 82:

```ts
import { setSeriesFollowStatus, suggestedFollows, suppressSeriesSuggestion } from "../lib/follows.server";
```

```ts
  if (intent === "follow") setSeriesFollowStatus(db, seriesId, "active");
  else if (intent === "dismiss") suppressSeriesSuggestion(db, seriesId);
  else throw new Response("bad intent", { status: 400 });
```

- [ ] **Step 11: Write the route test for dismissal**

Append to `tests/dashboard.test.ts` — check the file's existing imports first and add only what is missing:

```ts
test("dashboard dismiss suppresses a suggestion without creating a follow", async () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Dismissable", ["D1", "D2"], 2);
  suppressSeriesSuggestion(db, sid);

  expect(suggestedFollows(db).map((s) => s.seriesId)).not.toContain(sid);
  expect(db.select().from(follow).all()).toHaveLength(0);
});
```

`seedSeries(db, name, titles, readUpTo)` is already defined at `tests/dashboard.test.ts:18`; the `2` marks both works `read`, which `suggestedFollows` requires before suppression is observable. Add `followSuppression` to the schema import on line 4 and `suggestedFollows, suppressSeriesSuggestion` to the follows import on line 7.

- [ ] **Step 12: Run the full suite**

Run: `npm test && npm run typecheck`
Expected: all green. `tests/routes.follows.test.ts` and the rest still reference `paused`/`dropped`; that is expected and fixed in Task 2.

- [ ] **Step 13: Commit**

```bash
git add app/db/schema.ts app/lib/follows.server.ts app/routes/_app._index.tsx drizzle/ tests/
git commit -m "feat: record dismissed follow suggestions in their own table"
```

---

### Task 2: Narrow the status vocabulary to active | archived

Pure type-and-literal change. No behavior moves; the migration from Task 1 already wrote `archived` rows.

**Files:**
- Modify: `app/db/schema.ts:63`, `:105`
- Modify: `app/lib/follows.server.ts:5`, `:29`
- Modify: `app/lib/series.server.ts:12-13`, `:67`, `:291`, `:309`
- Modify: `app/routes/_app.series.tsx:17-23`
- Test: `tests/follows.test.ts`, `tests/series.test.ts`, `tests/releases.test.ts`, `tests/dashboard.test.ts`, `tests/routes.follows.test.ts`, `tests/routes.series.test.ts`, `tests/migrations.test.ts`

**Interfaces:**
- Consumes: `followSuppression`, `suppressSeriesSuggestion` from Task 1.
- Produces: `FOLLOW_STATUSES = ["active", "archived"] as const` and `type FollowStatus = "active" | "archived"` from `app/lib/follows.server.ts`.

- [ ] **Step 1: Rewrite the test literals first**

This is the failing-test step: change every retired literal in `tests/` to `archived`, which will not typecheck until the implementation steps land.

- `tests/follows.test.ts:24-25` — `setSeriesFollowStatus(db, sid, "paused")` → `"archived"`, and the assertion below it.
- `tests/follows.test.ts:34` — delete the `setSeriesFollowStatus(db, dismissed, "dropped")` line and replace with `suppressSeriesSuggestion(db, dismissed);` (the test's intent was always dismissal).
- `tests/series.test.ts:242`, `:251`, `:332`, `:340`, `:427`, `:435` — `"paused"` → `"archived"`.
- `tests/series.test.ts:803-807` — rename the fixture `"Followed Paused"` to `"Followed Archived"`, use status `"archived"`, assert `listAllSeries(db, { followStatus: "archived" })` returns it, and delete the `followStatus: "dropped"` assertion on line 807.
- `tests/series.test.ts:821-823` — fixtures `"Zeta Dropped"`/`"Whiskey Paused"` become `"Zeta Archived"`/`"Whiskey Archived"`, both `status: "archived"`. The sort assertion collapses to three ranks: active, then the two archived by name, then unfollowed. Update both expected arrays accordingly.
- `tests/releases.test.ts:100-103` — rename the test to `"archived follows are skipped"` and use `"archived"`.
- `tests/releases.test.ts:432-448` — the two `checkSeriesNow` tests collapse into one: `"checkSeriesNow searches an archived follow without reactivating it"`, asserting the status is still `"archived"` afterwards. Delete the now-duplicate second test.
- `tests/dashboard.test.ts:36` — `"paused"` → `"archived"`.
- `tests/routes.follows.test.ts:29` — `"paused"` → `"archived"`.
- `tests/routes.series.test.ts:110-111` — `post("dropped")` → `post("archived")` and the assertion below.
- `tests/migrations.test.ts` — the three tests seed `status: "dropped"` to simulate pre-migration data. Keep the SQL string values, but the Drizzle insert now needs a cast: `status: "dropped" as unknown as "archived"`, with a comment saying the row is deliberately pre-migration.

- [ ] **Step 2: Run typecheck to verify it fails**

Run: `npm run typecheck`
Expected: FAIL — errors in `tests/` saying `"archived"` is not assignable to `"active" | "paused" | "dropped"`.

- [ ] **Step 3: Narrow the schema enums**

`app/db/schema.ts:63`:

```ts
  deletedFollowStatus: text("deleted_follow_status", { enum: ["active", "archived"] }),
```

`app/db/schema.ts:105`:

```ts
  status: text("status", { enum: ["active", "archived"] }).notNull().default("active"),
```

- [ ] **Step 4: Narrow the lib constants and sort orders**

`app/lib/follows.server.ts:5`:

```ts
export const FOLLOW_STATUSES = ["active", "archived"] as const;
```

`app/lib/follows.server.ts:29` — the rank collapses to two buckets:

```sql
     ORDER BY CASE f.status WHEN 'active' THEN 0 ELSE 1 END, s.name`,
```

`app/lib/series.server.ts:12-13`:

```ts
const FOLLOW_STATUS_RANK =
  "CASE f.status WHEN 'active' THEN 0 WHEN 'archived' THEN 1 ELSE 2 END";
```

`app/lib/series.server.ts:67`, `:291`, `:309` — each spells the union inline; all three become `"active" | "archived"` (line 309 keeps its `| "none"`).

- [ ] **Step 5: Narrow the series filter**

`app/routes/_app.series.tsx:17-23`:

```ts
const FOLLOW_FILTERS = ["active", "archived", "none"] as const;

const FOLLOW_FILTER_LABELS: Record<(typeof FOLLOW_FILTERS)[number], string> = {
  active: "active",
  archived: "archived",
  none: "not followed",
};
```

- [ ] **Step 6: Run typecheck and the full suite**

Run: `npm run typecheck && npm test`
Expected: both green. A remaining error in `app/routes/_app.follows.tsx` or `_app.series_.$id.tsx` means their hardcoded `["active", "paused", "dropped"]` arrays are still present — those are literal arrays in JSX, not typed against the union, so they will not fail typecheck. Fix them in Task 3, not here.

- [ ] **Step 7: Verify no retired literal survives in source**

Run: `rg -n "\"paused\"|'paused'|\"dropped\"|'dropped'" app/ tests/ e2e/`
Expected: matches only in `tests/migrations.test.ts` (deliberate pre-migration fixtures), `drizzle/0008_*.sql`, and the comment at `app/lib/releases.server.ts:69` (which uses the English word "dropped", not the status — leave it).

- [ ] **Step 8: Commit**

```bash
git add app/db/schema.ts app/lib/follows.server.ts app/lib/series.server.ts app/routes/_app.series.tsx tests/
git commit -m "refactor: narrow follow status to active and archived"
```

---

### Task 3: Replace the status dropdown with a single button

**Files:**
- Modify: `app/lib/follows.server.ts:26-30` (`listSeriesFollows`)
- Modify: `app/routes/_app.follows.tsx:66-76`
- Modify: `app/routes/_app.series_.$id.tsx:236-251`
- Test: `tests/routes.follows.test.ts`, `tests/routes.series.test.ts`, `e2e/releases.spec.ts:25`

**Interfaces:**
- Consumes: `FOLLOW_STATUSES` (now two values) from Task 2.
- Produces: no new exports. `listSeriesFollows` keeps its return shape and returns active follows only.

- [ ] **Step 1: Write the failing test for the filtered follows list**

Replace the body of the first test in `tests/routes.follows.test.ts` (the one at line 22) so that Series B is archived and therefore absent, and the action archives Series A:

```ts
  setSeriesFollowStatus(db, a.id, "active");
  setSeriesFollowStatus(db, b.id, "archived");

  const { loader, action } = await import("../app/routes/_app.follows");
  const data = await (loader as any)({ request: await authedRequest("http://x/follows") });
  expect(data.rows.map((r: any) => r.seriesName)).toEqual(["Series A"]);

  const [af] = db.select().from(follow).all().filter((f) => f.targetId === a.id);
  const fd = new FormData();
  fd.set("intent", "status");
  fd.set("followId", String(af.id));
  fd.set("status", "archived");
  const res = (await (action as any)({
    request: await authedRequest("http://x/follows", { method: "POST", body: fd }),
  })) as Response;
  expect(res.status).toBe(302);
  expect(db.select().from(follow).all().find((f) => f.id === af.id)?.status).toBe("archived");
```

Keep the existing bad-status assertion at the end of that test unchanged — it still posts `"nope"` and still expects 400.

Then add the round-trip the spec calls for to `tests/routes.series.test.ts`, beside the existing follow test that ends at line 114. It proves archiving is reversible and lossless:

```ts
test("archiving then resuming a follow preserves its check time and releases", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "AR1", title: "Round Trip Book", authors: [], isbns: [], seriesName: "Round Trip" });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Round Trip");
  setSeriesFollowStatus(db, s.id, "active");
  const before = getSeriesFollow(db, s.id)!;
  db.update(follow).set({ lastCheckedAt: "2026-08-23T22:26:19.339Z" }).where(eq(follow.id, before.id)).run();
  db.insert(release).values({
    followId: before.id, title: "A candidate", provider: "t", providerRef: "rt1",
  }).run();

  const { action } = await import("../app/routes/_app.series_.$id");
  const post = async (status: string) => {
    const form = new FormData();
    form.set("intent", "follow");
    form.set("status", status);
    return (await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    })) as Response;
  };

  await post("archived");
  expect(getSeriesFollow(db, s.id)?.status).toBe("archived");
  await post("active");

  const after = getSeriesFollow(db, s.id)!;
  expect(after.id).toBe(before.id);
  expect(after.status).toBe("active");
  expect(after.lastCheckedAt).toBe("2026-08-23T22:26:19.339Z");
  expect(db.select().from(release).all().filter((r) => r.followId === before.id)).toHaveLength(1);
});
```

That file imports `series` and `getSeriesFollow` already; add `follow`, `release` to the schema import, `setSeriesFollowStatus` to the follows import, and `eq` from `drizzle-orm` if absent.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/routes.follows.test.ts`
Expected: FAIL — the loader still returns both series.

- [ ] **Step 3: Filter `listSeriesFollows` to active**

`app/lib/follows.server.ts:26-30`:

```ts
export function listSeriesFollows(db: Db) {
  return db.$client.prepare(
    `SELECT f.id, f.status, f.last_checked_at lastCheckedAt, s.id seriesId, s.name seriesName
     FROM follow f JOIN series s ON s.id = f.target_id
     WHERE f.target_type = 'series' AND f.status = 'active'
     ORDER BY s.name`,
  ).all() as { id: number; status: string; lastCheckedAt: string | null; seriesId: number; seriesName: string }[];
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/routes.follows.test.ts`
Expected: PASS.

- [ ] **Step 5: Replace the dropdown on /follows**

`app/routes/_app.follows.tsx`, replacing the `<Form>` at lines 66-76 (everything from `<Form method="post" className="flex items-center gap-2">` through its closing `</Form>`):

```tsx
            <Form method="post">
              <input type="hidden" name="intent" value="status" />
              <input type="hidden" name="followId" value={r.id} />
              <input type="hidden" name="status" value="archived" />
              <Button type="submit" variant="secondary">Archive</Button>
            </Form>
```

Then delete the now-unused `Select` import on line 9. Leave the `EmptyState` message on line 80 alone — "No follows yet. Follow a series from its page." still reads correctly for an empty active list.

- [ ] **Step 6: Replace the dropdown on the series page**

`app/routes/_app.series_.$id.tsx`, replacing lines 239-251 (the `{p.follow && p.follow.status !== "dropped" ? (` ternary and both branches):

```tsx
          {p.follow?.status === "active" ? (
            <>
              <input type="hidden" name="status" value="archived" />
              <Button type="submit" variant="secondary">Archive</Button>
            </>
          ) : p.follow ? (
            <>
              <input type="hidden" name="status" value="active" />
              <Button type="submit" variant="secondary">Resume watching</Button>
            </>
          ) : (
            <>
              <input type="hidden" name="status" value="active" />
              <Button type="submit">Follow</Button>
            </>
          )}
```

Then remove `Select` from that file's component imports **only if** no other block on the page still uses it — the merge and add-work blocks may. Check with `rg -n "<Select" app/routes/_app.series_.\$id.tsx` before deleting the import.

- [ ] **Step 7: Update the e2e assertion**

`e2e/releases.spec.ts:25` asserts the dropdown's value after following. Replace:

```ts
  await expect(page.locator("select[name=status]")).toHaveValue("active");
```

with:

```ts
  await expect(page.locator("button:has-text('Archive')")).toBeVisible();
```

- [ ] **Step 8: Run the unit suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: green.

- [ ] **Step 9: Run the e2e suite**

Run: `npm run e2e`
Expected: green. In a fresh worktree this needs its own `npm ci` first, and `npm run e2e:server` must be able to bind its port — the e2e DB is reset by `scripts/reset-e2e-db.ts`, so never point `DATABASE_PATH` at `data/app.db`.

- [ ] **Step 10: Commit**

```bash
git add app/lib/follows.server.ts app/routes/_app.follows.tsx app/routes/_app.series_.\$id.tsx tests/ e2e/
git commit -m "feat: replace the follow status dropdown with archive and resume buttons"
```

---

### Task 4: Say so when "Find missing books" starts a follow

**Files:**
- Modify: `app/lib/releases.server.ts:228-241` (`checkSeriesNow`)
- Modify: `app/routes/_app.series_.$id.tsx:146-165` (action), `:37-58` (loader), `:379-387` (notice block)
- Test: `tests/releases.test.ts`, `tests/routes.series.test.ts`

**Interfaces:**
- Consumes: nothing from Tasks 1-3 beyond the two-value status.
- Produces: `checkSeriesNow` now resolves to `CheckResult & { followCreated: boolean }`.

- [ ] **Step 1: Write the failing test**

Append to `tests/releases.test.ts`, next to the existing `checkSeriesNow` test:

Add it after the existing `checkSeriesNow` tests, which end at `tests/releases.test.ts:450`. It cannot use `seedDresden` — that helper sets an active follow at line 43, which is the condition under test — so it seeds the series directly:

```ts
test("checkSeriesNow reports whether it created the follow", async () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "FC1", title: "Storm Front", authors: ["Jim Butcher"],
    isbns: [], seriesName: "The Dresden Files", seriesPosition: 1,
  });
  upsertLibraryEntry(db, workId, { status: "read" });
  const sid = db.select().from(series).all().find((x) => x.name === "The Dresden Files")!.id;

  const first = await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  expect(first.followCreated).toBe(true);
  expect(getSeriesFollow(db, sid)?.status).toBe("active");

  const second = await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  expect(second.followCreated).toBe(false);
  expect(db.select().from(follow).all()).toHaveLength(1);
});
```

`stub`, `twelveMonths`, `ingestCandidate` and `upsertLibraryEntry` are all already imported in that file.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/releases.test.ts -t "followCreated"`
Expected: FAIL — `followCreated` does not exist on the result.

- [ ] **Step 3: Return the flag from `checkSeriesNow`**

`app/lib/releases.server.ts:228-241`:

```ts
export async function checkSeriesNow(
  db: Db,
  seriesId: number,
  providers: MetadataProvider[],
): Promise<CheckResult & { followCreated: boolean }> {
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  if (!s) throw new Error("series not found");
  let f = getSeriesFollow(db, seriesId);
  let followCreated = false;
  if (!f) {
    setSeriesFollowStatus(db, seriesId, "active");
    f = getSeriesFollow(db, seriesId)!;
    followCreated = true;
  }
  const result = await checkFollow(db, f, providers, { backlist: true, initialState: "seen" });
  return { ...result, followCreated };
}
```

An existing `archived` follow stays archived — this function has never reactivated one, and must not start.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS, whole file.

- [ ] **Step 5: Carry the flag through the redirect**

`app/routes/_app.series_.$id.tsx`, in the `find_missing` success branch (lines 152-157):

```ts
      const { unavailable, followCreated } = await checkSeriesNow(db, seriesId, getProviders(db));
      return backToSeries(seriesId, form, {
        ...(followCreated ? { nowWatching: "1" } : {}),
        ...(unavailable.length ? { findUnavailable: encodeUnavailable(unavailable) } : {}),
      });
```

In the loader (after line 54):

```ts
    nowWatching: url.searchParams.get("nowWatching") === "1",
```

- [ ] **Step 6: Render the notice**

`app/routes/_app.series_.$id.tsx`, immediately before the `{p.findError ? (` block at line 379:

```tsx
      {p.nowWatching ? (
        <p className="mb-6 text-sm text-gray-600 dark:text-gray-400">
          Now watching {p.seriesName} for new books.
        </p>
      ) : null}
```

- [ ] **Step 7: Write the route test**

Append to `tests/routes.series.test.ts`, following the shape of the existing follow test in that file:

```ts
test("find_missing announces a follow it created", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "FM1", title: "Missing Test Book", authors: [], isbns: [], seriesName: "Missing Series" });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Missing Series");
  const { action } = await import("../app/routes/_app.series_.$id");

  const form = new FormData();
  form.set("intent", "find_missing");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toContain("nowWatching=1");
  expect(getSeriesFollow(db, s.id)?.status).toBe("active");
});
```

This relies on `FIXTURE_PROVIDERS = "1"`, which that file's `beforeAll` already sets.

- [ ] **Step 8: Run everything**

Run: `npm test && npm run typecheck && npm run e2e`
Expected: all green.

- [ ] **Step 9: Commit**

```bash
git add app/lib/releases.server.ts app/routes/_app.series_.\$id.tsx tests/
git commit -m "feat: say when find missing books starts watching a series"
```

---

## Verification against real data

After the branch is merged and the app has started once against `data/app.db`, confirm the migration did what the spec predicted:

```bash
sqlite3 data/app.db "SELECT status, count(*) FROM follow WHERE target_type='series' GROUP BY status;"
# expect: active|26  archived|1
sqlite3 data/app.db "SELECT count(*) FROM follow_suppression;"
# expect: 7
sqlite3 data/app.db "SELECT count(*) FROM release r JOIN follow f ON f.id=r.follow_id WHERE f.status='archived';"
# expect: 87  (Chronicles of Narnia's candidates, still on /releases)
```

Back up `data/app.db` before the first post-merge start. The migration deletes follow rows.
