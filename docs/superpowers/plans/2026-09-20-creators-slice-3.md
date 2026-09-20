# Creators Slice 3 — Merge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let two creator rows that are one person be merged into one, finally fixing `日下秀憲` (ids 8, 57) and `Craig Thompson` / `Craig Thompson ` (ids 179, 181) — the defect that motivated the whole creators spec.

**Architecture:** Two functions in `app/lib/creators.server.ts` — `creatorsOtherThan` (the merge picker) and `mergeCreators` (a six-step transaction) — plus a merge block on the creator detail page. No schema change. The absorbed creator is the one picked from the list; the page's own creator survives.

**Tech Stack:** React Router 8 (file routes, loader/action), Drizzle ORM + better-sqlite3, Vitest, Playwright, Tailwind 4.

**Spec:** `docs/superpowers/specs/2026-09-12-creators-first-class-design.md` (amended 2026-09-14)

## Global Constraints

- **Slice 3 completes the spec.** It adds merge and nothing else. It does not add undo (spec decision 5), does not add automatic duplicate detection (rejected on measured evidence), and does not add `/creators/new` (decision 6).
- **No migration.** `creator`, `work_creator`, the `creator_fts_*` triggers, and the `creator` enum values on `external_id` / `follow` / `follow_suppression` all exist.
- **`mergeCreators` runs inside `db.transaction()`**, matching `mergeSeries` and `mergeWorks`. `foreign_keys = ON`, so order matters.
- **Every table keyed by a creator id must be repointed before the creator row is deleted** — `work_creator`, `external_id`, `follow`, `follow_suppression`. The spec's step 5 states this as a standing checklist; omitting a table strands a row on a deleted id.
- **No undo.** Merge is irreversible by design, consistent with `mergeWorks`. The UI must therefore show the work count being moved *before* the user commits, and confirm.
- Route errors follow the existing `throw new Response(..., { status })` style.
- Commit messages use the repo's lowercase conventional style. No Co-Authored-By or session trailers.
- Run `npm run typecheck` before every commit.
- **Do not run the e2e suite in a subagent.** ~15 minutes here against a 600s agent watchdog. Implementers run unit tests only; the controller runs e2e.

## Two decisions this plan makes, which the spec's wording leaves dangerous

**1. The `work_creator` repoint MUST be a per-row loop, not a bulk `UPDATE`.**

The spec says "Repoint `work_creator` rows to the target with `onConflictDoNothing`." That phrasing is misleading: in Drizzle `onConflictDoNothing()` is an **INSERT** clause and does not apply to `UPDATE`. A bulk `UPDATE work_creator SET creator_id = <target> WHERE creator_id = <source>` collides with the `(work_id, creator_id, role)` primary key whenever both creators hold the same role on the same work.

**That collision is not hypothetical — it is one of the two cases this slice exists to fix.** Measured 2026-09-20 against the live database:

| pair | source works | target works | rows sharing (work, role) |
|---|---|---|---|
| `日下秀憲` 8 / 57 | 42 / 14 | — | **0** — merges cleanly to 56 credits |
| `Craig Thompson` 179 / 181 | 1 / 1 | — | **1** — collides immediately |

So a bulk update throws a `SQLITE_CONSTRAINT_PRIMARYKEY` on the very first real merge a user attempts on the Craig Thompson pair.

Use the per-row loop this codebase already established for exactly this problem in `mergeSeries` (`app/lib/series.server.ts`, the `sourceReleases` / `targetRefs` block): read the target's existing keys into a `Set`, then for each source row either delete it (collision — the target's row stands) or repoint it.

**2. The merge picker caps at 50, like the add picker.** 682 creators in one `<select>` is unusable, and the spec already requires this: "Both this and the merge picker return at most 50 rows, ordered by work count descending then name, and the UI says when results were truncated." A GET filter narrows it, mirroring `creatorQ` on the work page.

---

### Task 1: `creatorsOtherThan`

**Files:**
- Modify: `app/lib/creators.server.ts`
- Test: `tests/creators.server.test.ts`

**Interfaces:**
- Consumes: the module-private `likeContains` and `CREATOR_PICKER_LIMIT` already in this file.
- Produces:

```ts
export function creatorsOtherThan(
  db: Db, creatorId: number, q?: string,
): { rows: { id: number; name: string; workCount: number }[]; truncated: boolean };
```

Same shape as `creatorsNotOnWork`, so the route can render both the same way.

- [ ] **Step 1: Write the failing tests**

Append to `tests/creators.server.test.ts`, extending its imports with `creatorsOtherThan`:

```ts
test("creatorsOtherThan excludes the creator itself and counts works", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);

  const { rows, truncated } = creatorsOtherThan(db, mignola.id);
  expect(rows.map((r) => r.id)).not.toContain(mignola.id);
  expect(rows.find((r) => r.id === brust.id)?.workCount).toBe(2);
  expect(truncated).toBe(false);
});

test("creatorsOtherThan orders by work count descending, then name", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const rows = creatorsOtherThan(db, mignola.id).rows;
  // Brust has 2 works, Zed Nobody has 0.
  expect(rows.map((r) => r.name)).toEqual(["Steven Brust", "Zed Nobody"]);
});

test("creatorsOtherThan filters by name and escapes LIKE wildcards", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  db.insert(creator).values({ name: "100% Cotton" }).run();
  expect(creatorsOtherThan(db, mignola.id, "brust").rows.map((r) => r.name)).toEqual(["Steven Brust"]);
  expect(creatorsOtherThan(db, mignola.id, "%").rows.map((r) => r.name)).toEqual(["100% Cotton"]);
});

test("creatorsOtherThan caps at 50 and reports truncation", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  for (let i = 0; i < 60; i++) db.insert(creator).values({ name: `Filler ${i}` }).run();
  const capped = creatorsOtherThan(db, mignola.id);
  expect(capped.rows).toHaveLength(50);
  expect(capped.truncated).toBe(true);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/creators.server.test.ts -t "creatorsOtherThan"`
Expected: FAIL — `creatorsOtherThan is not a function`.

- [ ] **Step 3: Implement**

Append to `app/lib/creators.server.ts`:

```ts
/**
 * Candidates for merging INTO the creator whose page this is — every creator but that one.
 * Capped like `creatorsNotOnWork` and for the same reason: 682 creators is not a usable
 * <select>. Ordered by work count so the rows most likely to be a real duplicate of a
 * prolific author come first.
 */
export function creatorsOtherThan(
  db: Db, creatorId: number, q?: string,
): { rows: { id: number; name: string; workCount: number }[]; truncated: boolean } {
  const params: unknown[] = [creatorId];
  let nameFilter = "";
  if (q?.trim()) {
    nameFilter = `AND c.name LIKE ? ESCAPE '\\'`;
    params.push(likeContains(q.trim()));
  }
  const rows = db.$client.prepare(
    `SELECT c.id, c.name, count(DISTINCT wc.work_id) workCount
     FROM creator c
     LEFT JOIN work_creator wc ON wc.creator_id = c.id
     WHERE c.id != ? ${nameFilter}
     GROUP BY c.id
     ORDER BY workCount DESC, c.name COLLATE NOCASE
     LIMIT ?`,
  ).all(...params, CREATOR_PICKER_LIMIT + 1) as { id: number; name: string; workCount: number }[];
  return { rows: rows.slice(0, CREATOR_PICKER_LIMIT), truncated: rows.length > CREATOR_PICKER_LIMIT };
}
```

`count(DISTINCT wc.work_id)` rather than `count(wc.work_id)` — a person can now hold two roles on one work, and this number is shown to the user before an irreversible merge.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/creators.server.test.ts`
Expected: PASS, whole file.

- [ ] **Step 5: Full suite, typecheck and commit**

```bash
npm test && npm run typecheck
/usr/bin/git add app/lib/creators.server.ts tests/creators.server.test.ts
/usr/bin/git commit -m "feat: list merge candidates for a creator"
```

---

### Task 2: `mergeCreators`

The irreversible one. Six steps, one transaction.

**Files:**
- Modify: `app/lib/creators.server.ts`
- Test: `tests/creators.server.test.ts`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces:

```ts
export function mergeCreators(db: Db, targetId: number, sourceId: number): void;
// throws "creator not found" when either id is unknown; a self-merge is a silent no-op
```

`"creator not found"` is the exact string slice 1 established — the route maps it to a 404.

- [ ] **Step 1: Write the failing tests**

Append to `tests/creators.server.test.ts`, extending imports with `mergeCreators` and adding `externalId, follow, followSuppression` to the schema import:

```ts
test("mergeCreators moves the source's credits and deletes the source", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);
  const before = db.select().from(workCreator).all()
    .filter((l) => l.creatorId === mignola.id || l.creatorId === brust.id).length;

  mergeCreators(db, mignola.id, brust.id);

  expect(creatorDetail(db, brust.id)).toBeNull();
  const after = db.select().from(workCreator).all();
  expect(after.filter((l) => l.creatorId === brust.id)).toHaveLength(0);
  expect(after.filter((l) => l.creatorId === mignola.id)).toHaveLength(before);
});

test("mergeCreators collapses a credit both creators share on the same work and role", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;
  // Brust is now ALSO credited as author on Hellboy, exactly like Mignola.
  db.insert(workCreator).values({ workId: hellboy.id, creatorId: brust.id, role: "author" }).run();

  mergeCreators(db, mignola.id, brust.id);

  const onHellboy = db.select().from(workCreator).all()
    .filter((l) => l.workId === hellboy.id && l.creatorId === mignola.id);
  expect(onHellboy).toHaveLength(1);
  expect(onHellboy[0].role).toBe("author");
});

test("mergeCreators keeps both credits when the shared work has different roles", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;
  db.insert(workCreator).values({ workId: hellboy.id, creatorId: brust.id, role: "colorist" }).run();

  mergeCreators(db, mignola.id, brust.id);

  const roles = db.select().from(workCreator).all()
    .filter((l) => l.workId === hellboy.id && l.creatorId === mignola.id)
    .map((l) => l.role).sort();
  expect(roles).toEqual(["author", "colorist"]);
});

test("mergeCreators repoints external_id, follow and follow_suppression", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);
  db.insert(externalId).values({ entityType: "creator", entityId: brust.id, provider: "t", value: "X1" }).run();
  db.insert(follow).values({ targetType: "creator", targetId: brust.id, status: "active" }).run();
  db.insert(followSuppression).values({ targetType: "creator", targetId: brust.id }).run();

  mergeCreators(db, mignola.id, brust.id);

  expect(db.select().from(externalId).all().find((e) => e.value === "X1")?.entityId).toBe(mignola.id);
  expect(db.select().from(follow).all().find((f) => f.targetType === "creator")?.targetId).toBe(mignola.id);
  expect(db.select().from(followSuppression).all().find((s) => s.targetType === "creator")?.targetId).toBe(mignola.id);
  expect(creatorDetail(db, brust.id)).toBeNull();
});

test("mergeCreators collapses a follow both creators have rather than colliding", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);
  db.insert(follow).values({ targetType: "creator", targetId: mignola.id, status: "active" }).run();
  db.insert(follow).values({ targetType: "creator", targetId: brust.id, status: "archived" }).run();

  mergeCreators(db, mignola.id, brust.id);

  const creatorFollows = db.select().from(follow).all().filter((f) => f.targetType === "creator");
  expect(creatorFollows).toHaveLength(1);
  expect(creatorFollows[0].targetId).toBe(mignola.id);
});

test("mergeCreators rejects an unknown id and no-ops on a self-merge", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const before = db.select().from(workCreator).all().length;

  expect(() => mergeCreators(db, mignola.id, 999999)).toThrow(/creator not found/i);
  expect(() => mergeCreators(db, 999999, mignola.id)).toThrow(/creator not found/i);

  mergeCreators(db, mignola.id, mignola.id);
  expect(creatorDetail(db, mignola.id)).not.toBeNull();
  expect(db.select().from(workCreator).all()).toHaveLength(before);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/creators.server.test.ts -t "mergeCreators"`
Expected: FAIL — `mergeCreators is not a function`.

- [ ] **Step 3: Implement**

Append to `app/lib/creators.server.ts`, adding `externalId, follow, followSuppression` to its schema import:

```ts
/**
 * Fold `sourceId` into `targetId`: the source's credits and identity rows move across, then
 * the source creator row is deleted. Irreversible by design — there is no undo, matching
 * `mergeWorks` — so the UI shows the work count being moved before the user commits.
 *
 * Every table keyed by a creator id must be repointed before the delete, or its rows are
 * stranded on an id that no longer exists: work_creator, external_id, follow,
 * follow_suppression. When a fifth appears, it belongs in this function.
 */
export function mergeCreators(db: Db, targetId: number, sourceId: number): void {
  if (targetId === sourceId) return;
  const [target] = db.select().from(creator).where(eq(creator.id, targetId)).all();
  const [source] = db.select().from(creator).where(eq(creator.id, sourceId)).all();
  if (!target || !source) throw new Error("creator not found");

  db.transaction(() => {
    // 1-2. Repoint the source's credits one row at a time. A bulk UPDATE would hit the
    // (work_id, creator_id, role) primary key whenever both creators hold the same role on
    // the same work — which is the Craig Thompson case this merge exists to fix. Same
    // per-row shape as mergeSeries' release repoint, for the same reason.
    const targetKeys = new Set(
      db.select().from(workCreator).where(eq(workCreator.creatorId, targetId)).all()
        .map((l) => `${l.workId}|${l.role}`),
    );
    for (const link of db.select().from(workCreator).where(eq(workCreator.creatorId, sourceId)).all()) {
      if (targetKeys.has(`${link.workId}|${link.role}`)) {
        db.delete(workCreator).where(and(
          eq(workCreator.workId, link.workId),
          eq(workCreator.creatorId, sourceId),
          eq(workCreator.role, link.role),
        )).run();
      } else {
        db.update(workCreator).set({ creatorId: targetId }).where(and(
          eq(workCreator.workId, link.workId),
          eq(workCreator.creatorId, sourceId),
          eq(workCreator.role, link.role),
        )).run();
        targetKeys.add(`${link.workId}|${link.role}`);
      }
    }

    // 3. external_id. None exist today; one statement.
    db.update(externalId).set({ entityId: targetId })
      .where(and(eq(externalId.entityType, "creator"), eq(externalId.entityId, sourceId))).run();

    // 4-5. follow and follow_suppression both carry unique(targetType, targetId), so if the
    // target already has one the source's row is dropped rather than repointed into a
    // collision. The target's row is the one that survives — it belongs to the creator the
    // user is keeping.
    const [targetFollow] = db.select().from(follow)
      .where(and(eq(follow.targetType, "creator"), eq(follow.targetId, targetId))).all();
    if (targetFollow) {
      db.delete(follow).where(and(eq(follow.targetType, "creator"), eq(follow.targetId, sourceId))).run();
    } else {
      db.update(follow).set({ targetId })
        .where(and(eq(follow.targetType, "creator"), eq(follow.targetId, sourceId))).run();
    }

    const [targetSuppression] = db.select().from(followSuppression)
      .where(and(eq(followSuppression.targetType, "creator"), eq(followSuppression.targetId, targetId))).all();
    if (targetSuppression) {
      db.delete(followSuppression)
        .where(and(eq(followSuppression.targetType, "creator"), eq(followSuppression.targetId, sourceId))).run();
    } else {
      db.update(followSuppression).set({ targetId })
        .where(and(eq(followSuppression.targetType, "creator"), eq(followSuppression.targetId, sourceId))).run();
    }

    // 6. The creator row. FTS cleans up via the creator_fts_ad trigger.
    db.delete(creator).where(eq(creator.id, sourceId)).run();
  });
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/creators.server.test.ts`
Expected: PASS, whole file.

- [ ] **Step 5: Prove the collision test is not vacuous**

The collapse test is the one that matters. Temporarily replace the per-row loop with the naive bulk update:

```ts
    db.update(workCreator).set({ creatorId: targetId })
      .where(eq(workCreator.creatorId, sourceId)).run();
```

Re-run `npx vitest run tests/creators.server.test.ts -t "collapses a credit"`. It must FAIL with a UNIQUE/PRIMARY KEY constraint error — that is the bug the loop prevents. Restore the loop, confirm GREEN, and confirm `git diff` on the file shows only the intended implementation. Record both runs in your report.

- [ ] **Step 6: Full suite, typecheck and commit**

```bash
npm test && npm run typecheck
/usr/bin/git add app/lib/creators.server.ts tests/creators.server.test.ts
/usr/bin/git commit -m "feat: merge two creator rows into one"
```

---

### Task 3: The merge UI

**Files:**
- Modify: `app/routes/_app.creators_.$id.tsx`
- Test: `tests/routes.creators-detail.test.ts`

**Interfaces:**
- Consumes: `creatorsOtherThan`, `mergeCreators`.
- Produces: intent `merge_creator` (field `sourceId`), and a `mergeQ` GET param narrowing the picker.

- [ ] **Step 1: Write the failing tests**

Append to `tests/routes.creators-detail.test.ts`:

```ts
test("merge_creator folds the picked creator into this one", async () => {
  const db = getDb();
  const [target] = db.insert(creator).values({ name: "Merge Target" }).returning().all();
  const [source] = db.insert(creator).values({ name: "Merge Source" }).returning().all();
  const [w] = db.insert(work).values({ title: "Merged Book" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: source.id, role: "author" }).run();

  const form = new FormData();
  form.set("intent", "merge_creator");
  form.set("sourceId", String(source.id));
  const { action } = await import("../app/routes/_app.creators_.$id");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/creators/${target.id}`, { method: "POST", body: form }),
    params: { id: String(target.id) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe(`/creators/${target.id}`);
  expect(creatorDetail(db, source.id)).toBeNull();
  expect(creatorDetail(db, target.id)?.works.map((x) => x.title)).toEqual(["Merged Book"]);
});

test("merge_creator 404s on an unknown source and 400s on a missing one", async () => {
  const db = getDb();
  const [target] = db.insert(creator).values({ name: "Merge Guard Target" }).returning().all();
  const { action } = await import("../app/routes/_app.creators_.$id");
  const post = async (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return (await (action as any)({
      request: await authedRequest(`http://x/creators/${target.id}`, { method: "POST", body: form }),
      params: { id: String(target.id) },
    })) as Response;
  };

  let notFound: any;
  try { await post({ intent: "merge_creator", sourceId: "999999" }); } catch (e) { notFound = e; }
  expect(notFound.status).toBe(404);

  let bad: any;
  try { await post({ intent: "merge_creator", sourceId: "nonsense" }); } catch (e) { bad = e; }
  expect(bad.status).toBe(400);
});

test("creator detail loader offers merge candidates and honours mergeQ", async () => {
  const db = getDb();
  const [target] = db.insert(creator).values({ name: "Candidate Target" }).returning().all();
  db.insert(creator).values({ name: "Candidate Alpha" }).run();

  const { loader } = await import("../app/routes/_app.creators_.$id");
  const all = await (loader as any)({
    request: await authedRequest(`http://x/creators/${target.id}`), params: { id: String(target.id) },
  });
  expect(all.mergeCandidates.rows.map((r: any) => r.id)).not.toContain(target.id);

  const filtered = await (loader as any)({
    request: await authedRequest(`http://x/creators/${target.id}?mergeQ=Candidate Alpha`),
    params: { id: String(target.id) },
  });
  expect(filtered.mergeCandidates.rows.map((r: any) => r.name)).toEqual(["Candidate Alpha"]);
});
```

Add `work`, `workCreator` to that file's schema import if absent.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/routes.creators-detail.test.ts`
Expected: FAIL — the action throws "bad intent" 400 for `merge_creator`.

- [ ] **Step 3: Extend the loader**

In `app/routes/_app.creators_.$id.tsx`, read `mergeQ` and add the candidates, beside the existing detail lookup:

```ts
  const url = new URL(request.url);
  const mergeQ = url.searchParams.get("mergeQ")?.trim() ?? "";
  return { creator: detail, mergeCandidates: creatorsOtherThan(getDb(), Number(params.id), mergeQ), mergeQ };
```

- [ ] **Step 4: Add the intent**

In the same action, beside `rename` and `delete_creator`:

```ts
  if (intent === "merge_creator") {
    const sourceId = Number(form.get("sourceId"));
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      throw new Response("bad creator", { status: 400 });
    }
    try {
      mergeCreators(db, id, sourceId);
    } catch (e) {
      const message = e instanceof Error ? e.message : "merge failed";
      throw new Response(message, { status: message === "creator not found" ? 404 : 400 });
    }
    return redirect(`/creators/${id}`);
  }
```

- [ ] **Step 5: Render the merge block**

Add below the works card. The work count is shown on every option because merge is irreversible and the user cannot otherwise tell a 1-work row from a 42-work one:

```tsx
      <Card className="mt-6">
        <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">Merge another creator into this one</h2>
        <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
          The creator you pick is absorbed into {creator.name} and then deleted. This cannot be undone.
        </p>
        <Form method="get" className="mb-2 flex flex-wrap items-center gap-2">
          <Input name="mergeQ" defaultValue={mergeQ} placeholder="Filter creators by name" className="w-52" aria-label="Filter merge candidates by name" />
          <Button type="submit" variant="secondary" size="sm">Filter creators</Button>
        </Form>
        {mergeCandidates.rows.length ? (
          <Form
            method="post"
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => { if (!confirm(`Merge that creator into "${creator.name}"? This cannot be undone.`)) e.preventDefault(); }}
          >
            <input type="hidden" name="intent" value="merge_creator" />
            <Select name="sourceId" className="min-w-56" aria-label="Creator to absorb">
              {mergeCandidates.rows.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} — {c.workCount} {c.workCount === 1 ? "work" : "works"}
                </option>
              ))}
            </Select>
            <Button type="submit" variant="secondary" size="sm">Merge into this creator</Button>
          </Form>
        ) : (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {mergeQ ? `No creators matching "${mergeQ}".` : "No other creators to merge."}
          </p>
        )}
        {mergeCandidates.truncated ? (
          <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
            Showing the 50 most-credited matches. Filter to narrow the list.
          </p>
        ) : null}
      </Card>
```

Destructure `mergeCandidates` and `mergeQ` from the loader data, and add `Card`, `Input`, `Select` to the imports if absent.

**Note the button text is "Filter creators", not "Filter".** A bare "Filter" would be a second such button in this app and `page.click("button:has-text('Filter')")` is **not strict by default** — it silently clicks the first match. That exact ambiguity broke `series-pickers.spec.ts` in slice 2.

- [ ] **Step 6: Run the tests**

Run: `npm test && npm run typecheck`
Expected: green.

- [ ] **Step 7: Commit**

```bash
/usr/bin/git add app/routes/_app.creators_.\$id.tsx tests/routes.creators-detail.test.ts
/usr/bin/git commit -m "feat: merge a creator from its detail page"
```

---

### Task 4: e2e coverage

**Files:**
- Modify: `e2e/creators.spec.ts`

**Do not run the e2e suite yourself** — ~15 minutes against a 600s watchdog. Write the spec, run `npm run typecheck`, commit, report. The controller runs e2e.

- [ ] **Step 1: Append a spec**

```ts
test("merge one creator into another", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // Create two creators this spec owns, by attaching them to a work it also owns, so the
  // merge cannot disturb the Dune data that releases.spec.ts depends on later in this run.
  await page.goto("/?q=dune messiah");
  await page.click("table >> text=Dune Messiah");
  await page.waitForURL(/\/works\/\d+/);
  const workUrl = page.url();

  for (const name of ["Merge Keeper", "Merge Absorbed"]) {
    await page.fill('input[name="name"]', name);
    await page.click("button:has-text('Add creator')");
    await expect(page.locator("li", { hasText: name })).toBeVisible();
  }

  try {
    await page.click(`li:has-text("Merge Keeper") >> a`);
    await page.waitForURL(/\/creators\/\d+/);

    page.once("dialog", (d) => d.accept());
    await page.selectOption('select[aria-label="Creator to absorb"]', { label: /^Merge Absorbed/ });
    await page.click("button:has-text('Merge into this creator')");

    await expect(page.getByRole("heading", { name: "Merge Keeper" })).toBeVisible();
    await expect(page.locator("text=Dune Messiah")).toBeVisible();
  } finally {
    // Leave the work as this spec found it: releases.spec.ts runs later in the same shared
    // database and seriesAuthors reads creator names straight from it.
    try {
      await page.goto(workUrl);
      await page.locator("li", { hasText: "Merge Keeper" }).locator("button", { hasText: "Remove" }).click();
    } catch {
      // Cleanup-only failure must not replace the real assertion error above.
    }
  }

  await expect(page.locator("li", { hasText: "Merge Keeper" })).toHaveCount(0);
});
```

**Both creators go on the same work deliberately** — they then share `(work, role)`, so the merge exercises the *collapse* branch in a browser, not just the simple repoint. Keep that; putting them on different works would test the easier path.

Note also what the cleanup does and does not remove: after the merge, "Merge Absorbed" no longer exists as a creator row, and its credit collapsed into Keeper's. Removing Keeper's credit therefore leaves Dune Messiah exactly as the spec found it. A zero-work "Merge Keeper" creator row survives, which is harmless — `seriesAuthors` only sees creators with credits, so `releases.spec.ts` is unaffected.

If a selector does not match the markup Task 3 produced, fix it and say what you changed — but do not restructure the test or weaken an assertion.

- [ ] **Step 2: Typecheck and commit**

```bash
npm run typecheck
/usr/bin/git add e2e/creators.spec.ts
/usr/bin/git commit -m "test: cover merging one creator into another"
```

---

### Task 5: ROADMAP

**Files:**
- Modify: `ROADMAP.md`

- [ ] **Step 1: Mark the creators work complete**

Find the creators bullet (it currently reads "**Creators are now first-class: reachable and editable — slice 3 (merge) is still to come.**") and update it: all three slices have shipped. Record that merge exists, that it is irreversible by design (no undo, matching `mergeWorks`), and that **the two duplicate pairs are now fixable but not yet fixed** — `日下秀憲` (ids 8, 57) and `Craig Thompson` / `Craig Thompson ` (ids 179, 181) are still separate rows until someone runs the merge. This slice ships the tool; using it is a separate pass, exactly as the spec's "Out of scope" section says.

Note the measured shapes, because they tell whoever does that pass what to expect: Kusaka is 42 + 14 works with **no** overlapping (work, role) pair, so it merges to 56 credits cleanly; Craig Thompson is 1 + 1 works on the **same** work and role, so one credit collapses and the result is a single credit.

- [ ] **Step 2: Note what creators unblock**

Add or amend a line recording that creator routes now exist, so **author follows** — the item still open in the triage-inbox bullet — are unblocked on the UI side. What remains for them is a Follow button on `/creators/:id` and the `listInboxCandidates` change (it hard-filters `f.target_type = 'series'` and inner-joins `series` for the group header).

- [ ] **Step 3: Re-read and commit**

Read the whole `### Other` section once and confirm it reads as one backlog. Today is 2026-09-20. Slice 1 is PR #50 and slice 2 is PR #51; **do not invent a number for this branch.**

```bash
/usr/bin/git add ROADMAP.md
/usr/bin/git commit -m "docs: record creator merge and what it unblocks"
```

---

## Verification after merge

```bash
sqlite3 data/app.db "SELECT id, name FROM creator WHERE id IN (8, 57, 179, 181);"
# all four still present — this slice ships the tool, it does not run it
```

To actually fix the duplicates afterwards: open `/creators/8`, filter for `日下秀憲`, pick the `[Hidenori Kusaka]` row (14 works) and merge — expect 56 credits on id 8. Then `/creators/179`, pick `Craig Thompson ` (1 work) and merge — expect 1 credit on id 179, the shared credit collapsing rather than duplicating.

**Back up `data/app.db` before the first real merge.** There is no undo.
