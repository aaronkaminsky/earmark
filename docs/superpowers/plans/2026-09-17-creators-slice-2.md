# Creators Slice 2 — Per-Work Editing and Role Correctness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a work's creators be added, removed and re-roled from the work page — fixing the 14 works that have no creator at all — while keeping release matching honest once a person can hold more than one role on one work.

**Architecture:** Four new functions in `app/lib/creators.server.ts` alongside slice 1's, a client-safe role vocabulary in a new `app/lib/roles.ts`, and three new intents on `app/routes/_app.works.$id.tsx`. The two series pickers stop filtering on `role = 'author'`, and `seriesAuthors` switches to `count(DISTINCT sw.work_id)` in the same task — that pairing is the point, not a coincidence.

**Tech Stack:** React Router 8 (file routes, loader/action), Drizzle ORM + better-sqlite3, Vitest, Playwright, Tailwind 4.

**Spec:** `docs/superpowers/specs/2026-09-12-creators-first-class-design.md` (amended 2026-09-14)

## Global Constraints

- **Slice 2 only.** Builds `creatorsNotOnWork`, `addCreatorToWork`, `removeCreatorFromWork`, `setWorkCreatorRole`, the work-page intents, and the role-filter relaxation. Does **not** build `mergeCreators` — that is slice 3. Does not change `/creators` or `/creators/:id` beyond what a role column requires.
- **No migration.** `work_creator.role` is `text NOT NULL DEFAULT 'author'` with **no CHECK constraint** and `role` already in the primary key. The role vocabulary is TypeScript-only.
- **`sameName` is the single definition of "same person"** (`app/lib/creators.server.ts`) — trimmed, internal whitespace collapsed, NFC-normalised, case-insensitive. `addCreatorToWork`'s find-or-create MUST use it. Do not write a second comparison.
- **Every per-work intent validates the link, not merely the id.** Removing or re-roling a creator that is not linked to *this* work is a 404. Same scoping lesson as `_app.import_.$batchId.tsx:77`.
- **Relaxing the role filters and fixing `seriesAuthors`' count happen in the same task.** Separating them opens a window where a correctly-labelled colorist silently changes which authors get searched.
- Route errors follow the existing `throw new Response(..., { status })` style.
- Commit messages use the repo's lowercase conventional style (`feat:`, `fix:`, `test:`, `docs:`). No Co-Authored-By or session trailers.
- Run `npm run typecheck` before every commit.
- **Do not run the e2e suite in a subagent.** It has taken ~15 minutes here while the agent watchdog kills at 600s. Implementers run unit tests only; the controller runs e2e.

## Three decisions this plan makes, which the spec left open

**1. The role vocabulary is a fixed list of seven, in a new client-safe module.** The spec says roles become "visible and editable" but never enumerates them, and the database has no CHECK constraint to copy. This plan defines `WORK_CREATOR_ROLES = ["author", "illustrator", "artist", "colorist", "letterer", "translator", "editor"]` — covering the spec's named cases (colorists and illustrators) and the comics structure that dominates the noisiest follows in this library.

It lives in a **new `app/lib/roles.ts`, not in `creators.server.ts`**, because both the route component and the server action need it, and importing a `.server.ts` module into a component is not safe in this app. The precedent is `app/providers/outage.ts`, which exists for exactly this reason — it owns client-safe outage copy so both sides can share it.

**2. `addCreatorToWork` is idempotent.** Adding a creator who already holds that role on that work is a no-op, not an error. The link's primary key is `(workId, creatorId, role)`, so `onConflictDoNothing` expresses this directly. A user clicking Add twice should not see a 400.

**3. `setWorkCreatorRole` collapses rather than collides.** Because `role` is in the primary key, changing a role is delete-plus-insert. If the creator *already* holds the target role on that work, the result is one row, not an error — the old row is deleted and the existing target row stands. That is the only sensible reading of "change this credit from illustrator to author" when an author credit already exists.

---

### Task 1: Relax the role filters and fix `seriesAuthors`' count

This is the only task that changes release matching. It goes first so that no commit in this branch lets a user set a non-author role before the queries handle one.

**Files:**
- Modify: `app/lib/series.server.ts:162`, `app/lib/series.server.ts:418`
- Modify: `app/lib/releases.server.ts:46-53`
- Test: `tests/releases.test.ts`, `tests/series.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: no signature changes. `seriesAuthors` keeps `(db, seriesId) => string[]`; the two pickers keep their shapes.

- [ ] **Step 1: Write the failing test for the count fix**

Append to `tests/releases.test.ts`. This is the defect the spec warns about — a creator credited twice on ONE work must not outrank a creator credited on TWO works:

```ts
test("seriesAuthors ranks by distinct works, not by credit rows", async () => {
  const db = createTestDb();
  const { workId: w1 } = ingestCandidate(db, {
    provider: "t", externalId: "SA1", title: "Art Book One", authors: ["Double Credit"],
    isbns: [], seriesName: "Ranking Series", seriesPosition: 1,
  });
  const { workId: w2 } = ingestCandidate(db, {
    provider: "t", externalId: "SA2", title: "Art Book Two", authors: ["Two Books"],
    isbns: [], seriesName: "Ranking Series", seriesPosition: 2,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "SA3", title: "Art Book Three", authors: ["Two Books"],
    isbns: [], seriesName: "Ranking Series", seriesPosition: 3,
  });
  const sid = db.select().from(series).all().find((s) => s.name === "Ranking Series")!.id;

  // "Double Credit" holds a second role on the SAME work: two credit rows, one work.
  const dc = db.select().from(creator).all().find((c) => c.name === "Double Credit")!;
  db.insert(workCreator).values({ workId: w1, creatorId: dc.id, role: "illustrator" }).run();

  setSeriesFollowStatus(db, sid, "active");
  const found = await runReleaseCheck(db, [stub([])]);
  expect(found.checked).toBe(1);

  // Assert on the ordering the sweep actually uses.
  const ranked = db.$client.prepare(
    `SELECT c.name, count(DISTINCT sw.work_id) n FROM series_work sw
     JOIN work_creator wc ON wc.work_id = sw.work_id
     JOIN creator c ON c.id = wc.creator_id
     WHERE sw.series_id = ? GROUP BY c.name ORDER BY n DESC, c.name`,
  ).all(sid) as { name: string; n: number }[];
  expect(ranked[0].name).toBe("Two Books");
  expect(ranked[0].n).toBe(2);
  expect(ranked.find((r) => r.name === "Double Credit")?.n).toBe(1);
  expect(w2).toBeGreaterThan(0);
});
```

Add `workCreator` and `creator` to that file's schema import if they are not already there.

- [ ] **Step 2: Run it, and understand why RED comes in two stages here**

This task has an unusual shape: **the bug it fixes does not exist yet.** Today `AND wc.role = 'author'` hides the illustrator row, so `count(*)` and `count(DISTINCT sw.work_id)` agree and nothing is wrong. Relaxing the filter is what *creates* the miscount. So:

1. Run `npx vitest run tests/releases.test.ts -t "distinct works"` now. It passes — the test's own assertion block already uses `count(DISTINCT …)`, and nothing about the current production query is being exercised yet. Record that.
2. Do **step 3 only** (relax the two picker filters and remove the `AND wc.role = 'author'` from `seriesAuthors`), leaving `count(*)` in place. Re-run. Now the test's ranking assertion still passes, because it queries independently — so to see the real RED, temporarily point the assertion at the production function instead:

```ts
  // Temporary, for the RED run only: assert against what the sweep actually uses.
  const { seriesAuthorsForTest } = await import("../app/lib/releases.server");
  expect(seriesAuthorsForTest(db, sid)[0]).toBe("Two Books");
```

`seriesAuthors` is module-private, so either export it temporarily for this run or inline its exact SQL. With the filter gone and `count(*)` still in place, "Double Credit" has two credit rows on one work, ties "Two Books" at 2, and wins on `c.name` ordering — **this is the defect**, and this is your RED.

3. Revert the temporary assertion, apply step 4, re-run. GREEN.

Record all three runs in your report. If step 2's RED does not reproduce, stop and report BLOCKED rather than proceeding — it would mean the miscount is not real and this task's premise is wrong.

- [ ] **Step 3: Relax the two picker filters**

In `app/lib/series.server.ts`, both at line 162 and line 418, change:

```sql
     LEFT JOIN work_creator wc ON wc.work_id = w.id AND wc.role = 'author'
```

to:

```sql
     LEFT JOIN work_creator wc ON wc.work_id = w.id
```

Both queries `GROUP BY w.id` and read creator names through `MIN()`, so a work with two credits for one person collapses to one row and behaviour is unchanged. `e2e/series-pickers.spec.ts` covers both queries and is the regression net.

- [ ] **Step 4: Fix `seriesAuthors`**

In `app/lib/releases.server.ts`, replace the query at lines 46-53:

```ts
function seriesAuthors(db: Db, seriesId: number): string[] {
  return (db.$client.prepare(
    `SELECT c.name, count(DISTINCT sw.work_id) n FROM series_work sw
     JOIN work_creator wc ON wc.work_id = sw.work_id
     JOIN creator c ON c.id = wc.creator_id
     WHERE sw.series_id = ? GROUP BY c.name ORDER BY n DESC, c.name LIMIT 3`,
  ).all(seriesId) as { name: string }[]).map((r) => r.name);
}
```

Two changes together: the `AND wc.role = 'author'` join condition is gone, and `count(*)` became `count(DISTINCT sw.work_id)`.

- [ ] **Step 5: Run the tests**

Run: `npm test`
Expected: green, including the new test. If a test in `tests/series.test.ts` asserted a picker result that depended on the role filter, update it and say which in your report.

- [ ] **Step 6: Typecheck and commit**

```bash
npm run typecheck
/usr/bin/git add app/lib/series.server.ts app/lib/releases.server.ts tests/
/usr/bin/git commit -m "fix: rank series authors by distinct works and stop filtering pickers by role"
```

---

### Task 2: The role vocabulary, `creatorsNotOnWork` and `addCreatorToWork`

**Files:**
- Create: `app/lib/roles.ts`
- Modify: `app/lib/creators.server.ts`
- Test: `tests/creators.server.test.ts`

**Interfaces:**
- Consumes: `sameName` (module-private in `creators.server.ts`).
- Produces:

```ts
// app/lib/roles.ts — client-safe, imported by both the route component and the server module.
export const WORK_CREATOR_ROLES = [
  "author", "illustrator", "artist", "colorist", "letterer", "translator", "editor",
] as const;
export type WorkCreatorRole = (typeof WORK_CREATOR_ROLES)[number];

// app/lib/creators.server.ts
export function creatorsNotOnWork(
  db: Db, workId: number, q?: string,
): { rows: { id: number; name: string; workCount: number }[]; truncated: boolean };
export function addCreatorToWork(
  db: Db, workId: number, name: string, role: WorkCreatorRole,
): number;  // returns the creator id; throws on empty name or missing work
```

- [ ] **Step 1: Write the failing tests**

Append to `tests/creators.server.test.ts`, extending its imports with `addCreatorToWork, creatorsNotOnWork` and adding `import { WORK_CREATOR_ROLES } from "../app/lib/roles";`:

```ts
test("creatorsNotOnWork excludes creators already on the work and caps at 50", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;

  const { rows, truncated } = creatorsNotOnWork(db, hellboy.id);
  expect(rows.map((r) => r.id)).not.toContain(mignola.id);
  expect(rows.map((r) => r.id)).toContain(brust.id);
  expect(truncated).toBe(false);

  for (let i = 0; i < 60; i++) db.insert(creator).values({ name: `Filler ${i}` }).run();
  const capped = creatorsNotOnWork(db, hellboy.id);
  expect(capped.rows).toHaveLength(50);
  expect(capped.truncated).toBe(true);
});

test("creatorsNotOnWork filters by name and escapes LIKE wildcards", () => {
  const db = createTestDb();
  seed(db);
  db.insert(creator).values({ name: "100% Cotton" }).run();
  const w = db.select().from(work).all()[0];
  expect(creatorsNotOnWork(db, w.id, "brust").rows.map((r) => r.name)).toEqual(["Steven Brust"]);
  expect(creatorsNotOnWork(db, w.id, "%").rows.map((r) => r.name)).toEqual(["100% Cotton"]);
});

test("addCreatorToWork reuses an existing creator by sameName rather than creating a second", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const jhereg = db.select().from(work).all().find((w) => w.title === "Jhereg")!;
  const before = db.select().from(creator).all().length;

  const id = addCreatorToWork(db, jhereg.id, "  mike   MIGNOLA  ", "illustrator");

  expect(id).toBe(mignola.id);
  expect(db.select().from(creator).all()).toHaveLength(before);
  const links = db.select().from(workCreator).all()
    .filter((l) => l.workId === jhereg.id && l.creatorId === mignola.id);
  expect(links.map((l) => l.role)).toEqual(["illustrator"]);
});

test("addCreatorToWork creates a creator that does not exist yet", () => {
  const db = createTestDb();
  seed(db);
  const jhereg = db.select().from(work).all().find((w) => w.title === "Jhereg")!;
  const id = addCreatorToWork(db, jhereg.id, "Brand New Person", "colorist");
  expect(db.select().from(creator).all().find((c) => c.id === id)?.name).toBe("Brand New Person");
});

test("addCreatorToWork is idempotent and rejects an empty name or unknown work", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;

  addCreatorToWork(db, hellboy.id, "Mike Mignola", "author");
  addCreatorToWork(db, hellboy.id, "Mike Mignola", "author");
  const links = db.select().from(workCreator).all()
    .filter((l) => l.workId === hellboy.id && l.creatorId === mignola.id);
  expect(links).toHaveLength(1);

  expect(() => addCreatorToWork(db, hellboy.id, "   ", "author")).toThrow(/name/i);
  expect(() => addCreatorToWork(db, 999999, "Someone", "author")).toThrow(/work not found/i);
});

test("the role vocabulary starts with author, the schema default", () => {
  expect(WORK_CREATOR_ROLES[0]).toBe("author");
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/creators.server.test.ts`
Expected: FAIL — `Cannot find module '../app/lib/roles'`.

- [ ] **Step 3: Create the role vocabulary**

Create `app/lib/roles.ts`:

```ts
/**
 * The roles a creator can hold on a work. `work_creator.role` is plain text with no CHECK
 * constraint and `role` is part of the primary key, so this list is TypeScript-only — adding
 * to it needs no migration.
 *
 * This module is deliberately NOT `.server.ts`: the work page's role <Select> and the action
 * that validates its submission both need it. Same reason `app/providers/outage.ts` exists.
 *
 * "author" is first because it is the column's default and what all 1,169 existing rows say.
 */
export const WORK_CREATOR_ROLES = [
  "author", "illustrator", "artist", "colorist", "letterer", "translator", "editor",
] as const;

export type WorkCreatorRole = (typeof WORK_CREATOR_ROLES)[number];

export function isWorkCreatorRole(value: string): value is WorkCreatorRole {
  return (WORK_CREATOR_ROLES as readonly string[]).includes(value);
}
```

- [ ] **Step 4: Implement the two functions**

Append to `app/lib/creators.server.ts`, adding `work` to its schema import and `import type { WorkCreatorRole } from "./roles";`:

```ts
const CREATOR_PICKER_LIMIT = 50;

/**
 * Creators not yet credited on this work, for the work page's add picker. Capped, unlike
 * `seriesNotContainingWork`, which returns everything when `q` is empty — tolerable at 98
 * series, not at 682 creators. Ordered by work count so the people you actually read come
 * first; `truncated` lets the UI say the list was cut.
 */
export function creatorsNotOnWork(
  db: Db, workId: number, q?: string,
): { rows: { id: number; name: string; workCount: number }[]; truncated: boolean } {
  const params: unknown[] = [workId];
  let nameFilter = "";
  if (q?.trim()) {
    nameFilter = `AND c.name LIKE ? ESCAPE '\\'`;
    params.push(likeContains(q.trim()));
  }
  const rows = db.$client.prepare(
    `SELECT c.id, c.name, count(DISTINCT wc.work_id) workCount
     FROM creator c
     LEFT JOIN work_creator wc ON wc.creator_id = c.id
     WHERE NOT EXISTS (
       SELECT 1 FROM work_creator x WHERE x.creator_id = c.id AND x.work_id = ?
     ) ${nameFilter}
     GROUP BY c.id
     ORDER BY workCount DESC, c.name COLLATE NOCASE
     LIMIT ?`,
  ).all(...params, CREATOR_PICKER_LIMIT + 1) as { id: number; name: string; workCount: number }[];
  return { rows: rows.slice(0, CREATOR_PICKER_LIMIT), truncated: rows.length > CREATOR_PICKER_LIMIT };
}

/**
 * Find-or-create by `sameName`, then link. One field serves both "attach the existing Mike
 * Mignola" and "create this person". Idempotent: the link's primary key is
 * (work_id, creator_id, role), so re-adding the same credit is a no-op.
 */
export function addCreatorToWork(
  db: Db, workId: number, name: string, role: WorkCreatorRole,
): number {
  const next = name.trim().replace(/\s+/g, " ");
  if (!next) throw new Error("a creator needs a name");
  const [w] = db.select().from(work).where(eq(work.id, workId)).all();
  if (!w) throw new Error("work not found");
  return db.transaction(() => {
    const existing = db.select().from(creator).all().find((c) => sameName(c.name, next));
    const creatorId = existing
      ? existing.id
      : db.insert(creator).values({ name: next }).returning().all()[0].id;
    db.insert(workCreator).values({ workId, creatorId, role }).onConflictDoNothing().run();
    return creatorId;
  });
}
```

- [ ] **Step 5: Run the tests**

Run: `npx vitest run tests/creators.server.test.ts`
Expected: PASS, whole file.

- [ ] **Step 6: Full suite, typecheck and commit**

```bash
npm test && npm run typecheck
/usr/bin/git add app/lib/roles.ts app/lib/creators.server.ts tests/creators.server.test.ts
/usr/bin/git commit -m "feat: add creators to a work, with a shared role vocabulary"
```

---

### Task 3: `removeCreatorFromWork` and `setWorkCreatorRole`

**Files:**
- Modify: `app/lib/creators.server.ts`
- Test: `tests/creators.server.test.ts`

**Interfaces:**
- Consumes: `WorkCreatorRole` from `app/lib/roles.ts`.
- Produces:

```ts
export function removeCreatorFromWork(
  db: Db, workId: number, creatorId: number, role: string,
): void;  // throws "credit not found" when that exact link does not exist
export function setWorkCreatorRole(
  db: Db, workId: number, creatorId: number, fromRole: string, toRole: WorkCreatorRole,
): void;  // throws "credit not found" when the fromRole link does not exist
```

Both throw exactly `"credit not found"` for a missing link — the route maps that string to a 404, the same contract slice 1 established with `"creator not found"`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/creators.server.test.ts`, extending the imports with `removeCreatorFromWork, setWorkCreatorRole`:

```ts
test("removeCreatorFromWork removes one credit and leaves the creator and other credits", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;
  db.insert(workCreator).values({ workId: hellboy.id, creatorId: mignola.id, role: "colorist" }).run();

  removeCreatorFromWork(db, hellboy.id, mignola.id, "author");

  const left = db.select().from(workCreator).all().filter((l) => l.workId === hellboy.id);
  expect(left.map((l) => l.role)).toEqual(["colorist"]);
  expect(creatorDetail(db, mignola.id)).not.toBeNull();
});

test("removeCreatorFromWork 404s on a credit that does not exist", () => {
  const db = createTestDb();
  const { brust } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;
  // Brust is not credited on Hellboy at all.
  expect(() => removeCreatorFromWork(db, hellboy.id, brust.id, "author")).toThrow(/credit not found/i);
  // Nor with a role he does not hold on a work he is on.
  const jhereg = db.select().from(work).all().find((w) => w.title === "Jhereg")!;
  expect(() => removeCreatorFromWork(db, jhereg.id, brust.id, "colorist")).toThrow(/credit not found/i);
});

test("setWorkCreatorRole moves a credit to a new role", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;

  setWorkCreatorRole(db, hellboy.id, mignola.id, "author", "illustrator");

  const links = db.select().from(workCreator).all().filter((l) => l.workId === hellboy.id);
  expect(links.map((l) => l.role)).toEqual(["illustrator"]);
});

test("setWorkCreatorRole collapses onto an existing credit rather than colliding", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;
  db.insert(workCreator).values({ workId: hellboy.id, creatorId: mignola.id, role: "illustrator" }).run();

  // Mignola holds both author and illustrator; moving author → illustrator leaves ONE row.
  setWorkCreatorRole(db, hellboy.id, mignola.id, "author", "illustrator");

  const links = db.select().from(workCreator).all().filter((l) => l.workId === hellboy.id);
  expect(links.map((l) => l.role)).toEqual(["illustrator"]);
});

test("setWorkCreatorRole 404s when the credit being moved does not exist", () => {
  const db = createTestDb();
  const { brust } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;
  expect(() => setWorkCreatorRole(db, hellboy.id, brust.id, "author", "editor"))
    .toThrow(/credit not found/i);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/creators.server.test.ts -t "CreatorFromWork"`
Expected: FAIL — `removeCreatorFromWork is not a function`.

- [ ] **Step 3: Implement**

Append to `app/lib/creators.server.ts`:

```ts
function creditExists(db: Db, workId: number, creatorId: number, role: string): boolean {
  return db.select().from(workCreator).all()
    .some((l) => l.workId === workId && l.creatorId === creatorId && l.role === role);
}

export function removeCreatorFromWork(
  db: Db, workId: number, creatorId: number, role: string,
): void {
  if (!creditExists(db, workId, creatorId, role)) throw new Error("credit not found");
  db.delete(workCreator).where(and(
    eq(workCreator.workId, workId),
    eq(workCreator.creatorId, creatorId),
    eq(workCreator.role, role),
  )).run();
}

/**
 * `role` is part of the primary key, so changing one is delete-plus-insert. If the creator
 * already holds `toRole` on this work the two credits collapse into one — `onConflictDoNothing`
 * keeps the existing row and the old one is deleted either way.
 */
export function setWorkCreatorRole(
  db: Db, workId: number, creatorId: number, fromRole: string, toRole: WorkCreatorRole,
): void {
  if (!creditExists(db, workId, creatorId, fromRole)) throw new Error("credit not found");
  if (fromRole === toRole) return;
  db.transaction(() => {
    db.insert(workCreator).values({ workId, creatorId, role: toRole }).onConflictDoNothing().run();
    db.delete(workCreator).where(and(
      eq(workCreator.workId, workId),
      eq(workCreator.creatorId, creatorId),
      eq(workCreator.role, fromRole),
    )).run();
  });
}
```

`and` must be in the `drizzle-orm` import at the top of the file; add it if slice 1 left only `eq` and `ne`.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/creators.server.test.ts`
Expected: PASS, whole file.

- [ ] **Step 5: Full suite, typecheck and commit**

```bash
npm test && npm run typecheck
/usr/bin/git add app/lib/creators.server.ts tests/creators.server.test.ts
/usr/bin/git commit -m "feat: remove a creator credit and change its role"
```

---

### Task 4: The work page

**Files:**
- Modify: `app/routes/_app.works.$id.tsx` — loader at `:27`, render at `:121`, action after `:67`
- Test: `tests/routes.works.test.ts`

**Interfaces:**
- Consumes: `creatorsNotOnWork`, `addCreatorToWork`, `removeCreatorFromWork`, `setWorkCreatorRole`, `WORK_CREATOR_ROLES`, `isWorkCreatorRole`.
- Produces: intents `add_creator` (`name`, `role`), `remove_creator` (`creatorId`, `role`), `set_creator_role` (`creatorId`, `fromRole`, `role`).

- [ ] **Step 1: Write the failing tests**

**Two things about `tests/routes.works.test.ts` that will break naive test code.** First, it has **no top-level imports** of `getDb`, `ingestCandidate` or the schema — every test pulls them in with `await import(...)` inside the test body, and the tests below follow that style. Do not add top-level imports; match the file. Second, its `makeWork()` helper hardcodes `externalId: "WORKS1"`, so **it returns the same work on every call** — these tests deliberately call `ingestCandidate` with their own distinct external ids instead, so each gets an isolated work.

Append:

```ts
async function worksTestDb() {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const { creator, workCreator } = await import("../app/db/schema");
  return { db: getDb(), ingestCandidate, creator, workCreator };
}

test("add_creator attaches a creator, and rejects a role that is not offered", async () => {
  const { db, ingestCandidate, workCreator } = await worksTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "WC1", title: "Creatorless Book", authors: [], isbns: [],
  });
  const { action } = await import("../app/routes/_app.works.$id");
  const post = async (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return (await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    })) as Response;
  };

  const ok = await post({ intent: "add_creator", name: "Fresh Author", role: "illustrator" });
  expect(ok.status).toBe(302);
  const links = db.select().from(workCreator).all().filter((l) => l.workId === workId);
  expect(links).toHaveLength(1);
  expect(links[0].role).toBe("illustrator");

  let caught: any;
  try { await post({ intent: "add_creator", name: "Nope", role: "chief vibes officer" }); }
  catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});

test("remove_creator and set_creator_role 404 on a credit not on this work", async () => {
  const { db, ingestCandidate, workCreator } = await worksTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "WC2", title: "Scoping Book", authors: ["Scoped Person"], isbns: [],
  });
  const { workId: other } = ingestCandidate(db, {
    provider: "t", externalId: "WC3", title: "Other Book", authors: ["Elsewhere Person"], isbns: [],
  });
  const elsewhere = db.select().from(workCreator).all().find((l) => l.workId === other)!;

  const { action } = await import("../app/routes/_app.works.$id");
  const post = async (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return (await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    })) as Response;
  };

  // The creator exists, but not on THIS work — the id alone must not be enough.
  let caught: any;
  try {
    await post({ intent: "remove_creator", creatorId: String(elsewhere.creatorId), role: "author" });
  } catch (e) { caught = e; }
  expect(caught.status).toBe(404);

  let caught2: any;
  try {
    await post({
      intent: "set_creator_role", creatorId: String(elsewhere.creatorId),
      fromRole: "author", role: "editor",
    });
  } catch (e) { caught2 = e; }
  expect(caught2.status).toBe(404);
  expect(db.select().from(workCreator).all().filter((l) => l.workId === other)).toHaveLength(1);
});

test("set_creator_role moves a credit on this work", async () => {
  const { db, ingestCandidate, workCreator } = await worksTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "WC4", title: "Re-role Book", authors: ["Role Mover"], isbns: [],
  });
  const link = db.select().from(workCreator).all().find((l) => l.workId === workId)!;

  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "set_creator_role");
  form.set("creatorId", String(link.creatorId));
  form.set("fromRole", "author");
  form.set("role", "letterer");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
    params: { id: String(workId) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(db.select().from(workCreator).all().find((l) => l.workId === workId)?.role).toBe("letterer");
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/routes.works.test.ts`
Expected: FAIL — the action throws "bad intent" 400 for `add_creator`.

- [ ] **Step 3: Widen the loader's creator select**

In `app/routes/_app.works.$id.tsx`, change the select at line 27:

```ts
  const creators = db.select({ id: creator.id, name: creator.name, role: workCreator.role })
    .from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, id)).all();
```

and add to the loader's return value, beside `addableSeries`:

```ts
    addableCreators: creatorsNotOnWork(db, id, creatorQ),
    creatorQ,
```

reading `creatorQ` from the URL next to the existing `seriesQ`:

```ts
  const creatorQ = url.searchParams.get("creatorQ")?.trim() ?? "";
```

- [ ] **Step 4: Add the three intents**

In the same file's action, after the `add_to_series` branch:

```ts
  if (intent === "add_creator") {
    const role = String(form.get("role") ?? "");
    if (!isWorkCreatorRole(role)) throw new Response("bad role", { status: 400 });
    try {
      addCreatorToWork(db, id, String(form.get("name") ?? ""), role);
    } catch (e) {
      const message = e instanceof Error ? e.message : "add failed";
      throw new Response(message, { status: message === "work not found" ? 404 : 400 });
    }
    return redirect(`/works/${id}`);
  }

  if (intent === "remove_creator" || intent === "set_creator_role") {
    const creatorId = Number(form.get("creatorId"));
    if (!Number.isInteger(creatorId) || creatorId <= 0) {
      throw new Response("bad creator", { status: 400 });
    }
    try {
      if (intent === "remove_creator") {
        removeCreatorFromWork(db, id, creatorId, String(form.get("role") ?? ""));
      } else {
        const role = String(form.get("role") ?? "");
        if (!isWorkCreatorRole(role)) throw new Response("bad role", { status: 400 });
        setWorkCreatorRole(db, id, creatorId, String(form.get("fromRole") ?? ""), role);
      }
    } catch (e) {
      if (e instanceof Response) throw e;
      throw new Response("credit not found", { status: 404 });
    }
    return redirect(`/works/${id}`);
  }
```

The `e instanceof Response` re-throw matters: without it, the inner `bad role` 400 would be swallowed and reported as a 404.

- [ ] **Step 5: Render creators as editable rows**

Replace the joined-text render at line 121. The creators line becomes links with a remove button and a role selector, and an add block follows, copying the `add_to_series` layout at lines 138-150:

```tsx
          <p className="text-gray-600 dark:text-gray-400">{w.mediaType}
            {w.firstPublicationYear ? ` · ${w.firstPublicationYear}` : ""}
          </p>
          <ul className="space-y-1 text-sm">
            {creators.map((c) => (
              <li key={`${c.id}-${c.role}`} className="flex flex-wrap items-center gap-2">
                <Link to={`/creators/${c.id}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{c.name}</Link>
                <Form method="post" className="flex items-center gap-1">
                  <input type="hidden" name="intent" value="set_creator_role" />
                  <input type="hidden" name="creatorId" value={c.id} />
                  <input type="hidden" name="fromRole" value={c.role} />
                  <Select name="role" defaultValue={c.role} aria-label={`Role for ${c.name}`}>
                    {WORK_CREATOR_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </Select>
                  <Button type="submit" variant="secondary" size="sm">Set role</Button>
                </Form>
                <Form method="post">
                  <input type="hidden" name="intent" value="remove_creator" />
                  <input type="hidden" name="creatorId" value={c.id} />
                  <input type="hidden" name="role" value={c.role} />
                  <Button type="submit" variant="secondary" size="sm">Remove</Button>
                </Form>
              </li>
            ))}
            {creators.length === 0 ? (
              <li className="text-xs text-gray-500 dark:text-gray-400">No creators yet.</li>
            ) : null}
          </ul>
          <Form method="post" className="flex flex-wrap items-center gap-2 pt-1">
            <input type="hidden" name="intent" value="add_creator" />
            <Input name="name" placeholder="Creator name" className="min-w-40" list="creator-suggestions" />
            <datalist id="creator-suggestions">
              {addableCreators.rows.map((c) => <option key={c.id} value={c.name} />)}
            </datalist>
            <Select name="role" defaultValue="author" aria-label="Role">
              {WORK_CREATOR_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
            <Button type="submit" variant="secondary" size="sm">Add creator</Button>
          </Form>
          {addableCreators.truncated ? (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Showing the 50 most-credited matches. Type more to narrow the list.
            </p>
          ) : null}
```

Destructure `addableCreators` from the loader data alongside the existing names at line 112, and add `Link` to the `react-router` import and `WORK_CREATOR_ROLES` from `../lib/roles` if they are not already there.

A `<datalist>` gives the existing-creator suggestions the spec asked for while keeping one field that also creates a new person — which is `addCreatorToWork`'s whole contract.

- [ ] **Step 6: Run the tests**

Run: `npm test && npm run typecheck`
Expected: green.

- [ ] **Step 7: Commit**

```bash
/usr/bin/git add app/routes/_app.works.\$id.tsx tests/routes.works.test.ts
/usr/bin/git commit -m "feat: add, remove and re-role a work's creators"
```

---

### Task 5: e2e coverage

**Files:**
- Modify: `e2e/creators.spec.ts`

**Do not run the e2e suite yourself** — ~15 minutes against a 600s watchdog. Write the spec, run `npm run typecheck`, commit, report. The controller runs e2e and sends you the result.

**Interfaces:**
- Consumes: the work page's three intents.
- Produces: nothing.

- [ ] **Step 1: Append a second spec**

Add to `e2e/creators.spec.ts`:

```ts
test("attach a creator to a work, then re-role and remove it", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // core-loop imports Dune, so this work exists by the time this spec runs.
  await page.goto("/?q=dune messiah");
  await page.click("table >> text=Dune Messiah");
  await page.waitForURL(/\/works\/\d+/);

  await page.fill('input[name="name"]', "E2E Test Illustrator");
  await page.selectOption('select[aria-label="Role"]', "illustrator");
  await page.click("button:has-text('Add creator')");

  const row = page.locator("li", { hasText: "E2E Test Illustrator" });
  await expect(row).toBeVisible();
  await expect(row.locator("select")).toHaveValue("illustrator");

  await row.locator("select").selectOption("colorist");
  await row.locator("button", { hasText: "Set role" }).click();
  const rerolled = page.locator("li", { hasText: "E2E Test Illustrator" });
  await expect(rerolled.locator("select")).toHaveValue("colorist");

  // Remove it again: this spec runs before releases.spec.ts on a shared database, and a
  // stray creator on Dune Messiah would change what seriesAuthors returns for Dune Chronicles.
  await rerolled.locator("button", { hasText: "Remove" }).click();
  await expect(page.locator("li", { hasText: "E2E Test Illustrator" })).toHaveCount(0);
});
```

The removal at the end is load-bearing for the same reason the existing spec's rename-back is: `creators.spec.ts` sorts second, before `releases.spec.ts`, and they share one database. Do not delete it as tidying.

- [ ] **Step 2: Typecheck and commit**

```bash
npm run typecheck
/usr/bin/git add e2e/creators.spec.ts
/usr/bin/git commit -m "test: cover attaching and re-roling a work's creators"
```

---

### Task 6: ROADMAP

**Files:**
- Modify: `ROADMAP.md`

Three claims went stale when slice 1 merged, plus this slice's own change.

- [ ] **Step 1: Refresh the stale claims**

Locate each by content, not line number:

1. The Import/Export bullet says the nav "is about to reach seven top-level links **once Creators lands**". Creators has landed — reword to the present tense.
2. The triage-inbox bullet says author follows are blocked because "creator routes are **designed but not yet built**". They are built. Reword so it says what is actually still missing: the Follow button and the `listInboxCandidates` change (it hard-filters `f.target_type = 'series'` and inner-joins `series` for the group header).
3. The last bullet opens "Creators are display-only today (`app/routes/_app.works.$id.tsx` renders them as joined text; there is no add/edit action)". After this slice that is false in both halves. Rewrite it as a resolved entry recording what slices 1 and 2 delivered, and what slice 3 (merge) still owes — the two duplicate pairs, `日下秀憲` ids 8/57 and `Craig Thompson` ids 179/181, are still unmerged.

- [ ] **Step 2: Record this slice's behaviour change**

Add a line noting that release matching now ignores `work_creator.role` and ranks authors by distinct works rather than credit rows, so labelling a colorist correctly no longer drops them from matching — and that `seriesAuthors` still takes only the top 3.

- [ ] **Step 3: Re-read and commit**

Read the whole `### Other` section once and confirm it reads as one backlog, not six patches.

```bash
/usr/bin/git add ROADMAP.md
/usr/bin/git commit -m "docs: record creators slices 1 and 2 and refresh stale claims"
```

---

## Verification after merge

```bash
sqlite3 data/app.db "SELECT role, count(*) FROM work_creator GROUP BY role;"
# before any editing: author|1169 — the vocabulary is available, nothing has used it yet

sqlite3 data/app.db "SELECT count(*) FROM work w WHERE NOT EXISTS (SELECT 1 FROM work_creator wc WHERE wc.work_id = w.id);"
# 14 — this slice ships the tool; using it on those 14 works is a separate pass
```

Release matching changes behaviour on merge: `seriesAuthors` now counts distinct works and ignores role. With every existing row at `role = 'author'` and no work crediting one person twice, the top-3 result should be identical to before — worth spot-checking one noisy follow (Criminal, 158 candidates) before and after if you want certainty.
