# Release Triage Inbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn `/releases` from a 1,098-row filter output into a triage inbox that can actually be emptied: per-follow dismissal that survives the next sweep, only actionable rows on the page, grouped by follow, with multi-select bulk dismissal and status-carrying add actions.

**Architecture:** One structural change and one presentational. The structural change re-keys `release`'s unique index from `(provider, provider_ref)` to `(follow_id, provider, provider_ref)`, so a candidate found under two follows becomes two rows with independent state — which is what makes a dismissal mean "not part of *this* series" and what stops the sweep resurrecting rejected candidates. The presentational change rebuilds the route around a new `listInboxCandidates` query that returns only `new`/`seen` rows, grouped by follow in the component.

**Tech Stack:** React Router 8 (file routes, loader/action), Drizzle ORM + better-sqlite3, Vitest, Playwright, Tailwind 4.

**Spec:** `docs/superpowers/specs/2026-09-13-release-triage-inbox-design.md`

## Global Constraints

- **Dismissal is per pairing, never global.** After this work, dismissing a candidate under follow A must leave follow B free to receive its own row for the same book.
- **Only actionable rows on the page.** The inbox shows `state IN ('new','seen')`. Adding or dismissing removes the row from view. Nothing is ever deleted — `added` and `dismissed` rows stay in the table as the record.
- **No new filtering of what the sweep inserts.** `checkFollow` keeps inserting everything it finds. Noise costs one dismissal; a wrongly hidden book is invisible forever (PR #27).
- **Bulk applies to dismissal only.** Adds stay per-row, because each add carries its own status and possibly its own series.
- **Every add path carries a status** — `read`, `in_progress`, or `want_to_read` — defaulting to `want_to_read`.
- **Grouping keys on the follow, not the series**, so author follows drop in unchanged later.
- Commit messages use the repo's lowercase conventional style (`feat:`, `refactor:`, `test:`). No Co-Authored-By or session trailers.
- Run `npm run typecheck` before every commit.

## Ruling on a spec ambiguity (flag to the user at plan review)

The spec says every add carries a chosen status but does not say what happens when the work is **already** in the library. Today `addReleaseToLibrary` writes `want_to_read` only when no entry exists (`app/lib/releases.server.ts:221`), and `tests/releases.test.ts:236` pins that as "links an existing work without downgrading its status".

**This plan applies the chosen status unconditionally**, and replaces that test. Rationale: the status control is an explicit per-row choice by the user, and a control that silently does nothing is worse than one that does what it says. The footgun is real but narrow — only 10 of 896 current candidates match an existing library work at all — and adds are per-row, never bulk, so every application is a deliberate click.

If the user prefers the old protection, the change is confined to Task 3.

---

### Task 1: Re-key the release index

The structural fix. Everything else is UI on top of it.

**Files:**
- Modify: `app/db/schema.ts:128`
- Create: `drizzle/0009_<generated-name>.sql` (via drizzle-kit)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `release` rows are unique per `(follow_id, provider, provider_ref)`. Later tasks rely on a dismissed row surviving a re-sweep.

- [ ] **Step 1: Write the failing regression test**

Append to `tests/releases.test.ts`. This is the defect that makes triage futile today — it must fail before the re-key:

```ts
test("a dismissed candidate stays dismissed across a re-sweep", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const [r] = db.select().from(release).all();
  dismissReleases(db, [r.id]);

  await runReleaseCheck(db, [stub([twelveMonths])]);

  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].state).toBe("dismissed");
});

test("two follows each get their own row for the same book", async () => {
  const db = createTestDb();
  const a = seedDresden(db);
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "OTHER-1", title: "Other Anchor", authors: ["Jim Butcher"],
    isbns: [], seriesName: "Other Butcher Series", seriesPosition: 1,
  });
  upsertLibraryEntry(db, workId, { status: "read" });
  const b = db.select().from(series).all().find((s) => s.name === "Other Butcher Series")!.id;
  setSeriesFollowStatus(db, b, "active");

  await runReleaseCheck(db, [stub([twelveMonths])]);

  const rows = db.select().from(release).all();
  const followIds = new Set(rows.map((r) => r.followId));
  expect(rows.length).toBeGreaterThanOrEqual(2);
  expect(followIds.size).toBe(2);
  expect(a).not.toBe(b);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/releases.test.ts -t "re-sweep"` and `npx vitest run tests/releases.test.ts -t "own row"`
Expected: FAIL. The first because the sweep re-inserts a fresh `new` row after the dismissed one is... actually it conflicts on the global index and no-ops, so read the failure carefully and record what it actually says. The second because the global unique index lets only the first follow store the candidate, so all rows share one `follow_id`.

If the first test passes already, say so in your report rather than deleting it — that would mean the conflict path already preserves state, and only the second test drives the change.

- [ ] **Step 3: Widen the index in the schema**

`app/db/schema.ts:128` — change the index to include the follow:

```ts
}, (t) => [uniqueIndex("release_ref").on(t.followId, t.provider, t.providerRef)]);
```

- [ ] **Step 4: Generate the migration**

Run: `npx drizzle-kit generate`

It writes `drizzle/0009_<random-name>.sql`, `drizzle/meta/0009_snapshot.json`, and the `idx: 9` journal entry. Do not hand-edit the journal or snapshot.

Verify the generated SQL is exactly a drop and recreate of `release_ref`:

```sql
DROP INDEX `release_ref`;--> statement-breakpoint
CREATE UNIQUE INDEX `release_ref` ON `release` (`follow_id`,`provider`,`provider_ref`);
```

If it instead rebuilds the `release` table, stop and report BLOCKED — a table rebuild would need the FK and data-preservation review this plan has not done.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS, whole file.

- [ ] **Step 6: Run the full suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: green. If another test asserted that a second follow silently gets no row, update it and say so in your report.

- [ ] **Step 7: Commit**

```bash
/usr/bin/git add app/db/schema.ts drizzle/ tests/
/usr/bin/git commit -m "fix: key release candidates per follow so a dismissal sticks"
```

---

### Task 2: The inbox query

**Files:**
- Modify: `app/lib/releases.server.ts:298` (`listReleases`)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Consumes: Task 1's per-follow rows.
- Produces:

```ts
export type InboxCandidate = {
  id: number; title: string; publicationDate: string | null; provider: string;
  language: string | null; state: "new" | "seen";
  followId: number; seriesId: number; seriesName: string; author: string | null;
};
export function listInboxCandidates(db: Db): InboxCandidate[];
```

- [ ] **Step 1: Write the failing test**

Append to `tests/releases.test.ts`:

```ts
test("listInboxCandidates returns only actionable rows, with follow and author", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const all = db.select().from(release).all();
  expect(all.length).toBeGreaterThan(0);

  db.update(release).set({ state: "added" }).where(eq(release.id, all[0].id)).run();

  const rows = listInboxCandidates(db);
  expect(rows.map((r) => r.id)).not.toContain(all[0].id);
  expect(rows.every((r) => r.state === "new" || r.state === "seen")).toBe(true);
  for (const r of rows) {
    expect(r.followId).toBeGreaterThan(0);
    expect(r.seriesId).toBe(sid);
    expect(r.author).toBe("Jim Butcher");
  }
});
```

Add `listInboxCandidates` to the import list at the top of the file.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/releases.test.ts -t "listInboxCandidates"`
Expected: FAIL — `listInboxCandidates is not a function`.

- [ ] **Step 3: Add the query**

In `app/lib/releases.server.ts`, beside `listReleases`:

```ts
export type InboxCandidate = {
  id: number; title: string; publicationDate: string | null; provider: string;
  language: string | null; state: "new" | "seen";
  followId: number; seriesId: number; seriesName: string; author: string | null;
};

/**
 * The triage inbox: candidates still awaiting a decision. Added and dismissed rows stay in
 * the table as the record of what was decided, but leave the page — acting on a row is what
 * makes it disappear, which is the difference between an inbox and a log.
 */
export function listInboxCandidates(db: Db): InboxCandidate[] {
  return db.$client.prepare(
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.state, r.language,
            f.id followId, s.id seriesId, s.name seriesName,
            json_extract(r.raw_data, '$.authors[0]') author
     FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'series'
     JOIN series s ON s.id = f.target_id
     WHERE r.state IN ('new','seen')
     ORDER BY r.publication_date IS NULL, r.publication_date DESC,
              r.created_at DESC, r.id DESC`,
  ).all() as InboxCandidate[];
}
```

`json_extract` is built into SQLite; `raw_data` holds the `WorkCandidate` JSON that `checkFollow` stored.

- [ ] **Step 4: Run it to verify it passes**

Run: `npx vitest run tests/releases.test.ts -t "listInboxCandidates"`
Expected: PASS.

- [ ] **Step 5: Run the full file**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS. `listReleases` is untouched and its three existing tests still hold; Task 4 removes its last caller.

- [ ] **Step 6: Commit**

```bash
/usr/bin/git add app/lib/releases.server.ts tests/releases.test.ts
/usr/bin/git commit -m "feat: add the triage inbox query"
```

---

### Task 3: Status-carrying adds

**Files:**
- Modify: `app/lib/releases.server.ts:209-230` (`addReleaseToLibrary`)
- Test: `tests/releases.test.ts:220-248`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:

```ts
export type AddStatus = "want_to_read" | "in_progress" | "read";
export function addReleaseToLibrary(
  db: Db,
  releaseId: number,
  opts: { status: AddStatus; linkSeries: boolean },
): number;
```

- [ ] **Step 1: Rewrite the two existing tests and add one**

In `tests/releases.test.ts`, replace the test at line 220 (`addReleaseToLibrary creates work, series link, want_to_read entry`) and the one at line 236 (`links an existing work without downgrading its status`) with:

```ts
test("addReleaseToLibrary creates work, series link, and the chosen status", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const [r] = db.select().from(release).all();

  const workId = addReleaseToLibrary(db, r.id, { status: "want_to_read", linkSeries: true });

  expect(db.select().from(seriesWork).all().some((l) => l.seriesId === sid && l.workId === workId)).toBe(true);
  expect(db.select().from(libraryEntry).all().find((e) => e.workId === workId)?.status).toBe("want_to_read");
  expect(db.select().from(release).all().find((x) => x.id === r.id)?.state).toBe("added");
});

test("addReleaseToLibrary applies an explicitly chosen status over an existing entry", async () => {
  const db = createTestDb();
  seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const [r] = db.select().from(release).all();

  const workId = addReleaseToLibrary(db, r.id, { status: "read", linkSeries: true });

  expect(db.select().from(libraryEntry).all().find((e) => e.workId === workId)?.status).toBe("read");
});

test("addReleaseToLibrary can add to the library without linking a series", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const [r] = db.select().from(release).all();

  const workId = addReleaseToLibrary(db, r.id, { status: "in_progress", linkSeries: false });

  expect(db.select().from(seriesWork).all().some((l) => l.seriesId === sid && l.workId === workId)).toBe(false);
  expect(db.select().from(libraryEntry).all().find((e) => e.workId === workId)?.status).toBe("in_progress");
  expect(db.select().from(release).all().find((x) => x.id === r.id)?.state).toBe("added");
});
```

Ensure `libraryEntry` and `seriesWork` are in that file's schema import (they are, at line 4).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/releases.test.ts -t "addReleaseToLibrary"`
Expected: FAIL — the function takes two arguments, so the options object is ignored and the status assertions fail.

- [ ] **Step 3: Implement**

Replace `addReleaseToLibrary` in `app/lib/releases.server.ts`:

```ts
export type AddStatus = "want_to_read" | "in_progress" | "read";

export function addReleaseToLibrary(
  db: Db,
  releaseId: number,
  opts: { status: AddStatus; linkSeries: boolean },
): number {
  const [r] = db.select().from(release).where(eq(release.id, releaseId)).all();
  if (!r) throw new Error("release not found");
  if (!r.rawData) throw new Error("release has no payload");
  const [f] = db.select().from(follow).where(eq(follow.id, r.followId)).all();
  if (!f) throw new Error("release not found");
  const { seriesName: _sn, seriesPosition, ...bare } = JSON.parse(r.rawData) as WorkCandidate;
  return db.transaction(() => {
    const { workId } = ingestCandidate(db, bare as WorkCandidate);
    if (opts.linkSeries) {
      db.insert(seriesWork).values({ seriesId: f.targetId, workId, position: seriesPosition ?? null })
        .onConflictDoNothing().run();
    }
    // The status is an explicit per-row choice, so it is applied even when an entry exists.
    upsertLibraryEntry(db, workId, { status: opts.status });
    db.update(release).set({ state: "added", updatedAt: new Date().toISOString() })
      .where(eq(release.id, releaseId)).run();
    return workId;
  });
}
```

The `libraryEntry` lookup that guarded the old default is no longer needed; remove it. If `libraryEntry` becomes an unused import in this file, remove it from the import list too.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS. `addReleasesToSeries` calls this function — update it to pass `{ status: "want_to_read", linkSeries: true }`, preserving the series page's current behaviour, and confirm its test at `tests/releases.test.ts:462` still passes.

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`
Expected: clean. The one remaining caller is `app/routes/_app.releases.tsx:58`; give it `{ status: "want_to_read", linkSeries: true }` for now — Task 4 replaces that route entirely.

- [ ] **Step 6: Commit**

```bash
/usr/bin/git add app/lib/releases.server.ts app/routes/_app.releases.tsx tests/releases.test.ts
/usr/bin/git commit -m "feat: let an add choose its library status and skip the series link"
```

---

### Task 4: Inbox route actions

**Files:**
- Modify: `app/routes/_app.releases.tsx:18-65` (loader and action)
- Test: `tests/routes.releases.test.ts`

**Interfaces:**
- Consumes: `listInboxCandidates`, `addReleaseToLibrary(db, id, { status, linkSeries })`, `dismissReleases(db, ids)`.
- Produces: four intents plus the existing `check` —
  - `add` (`releaseId`, `status`, `target="series"`) → adds and links the surfacing series, redirects back to the inbox
  - `add_library` (`releaseId`, `status`) → adds with no series link, redirects back to the inbox
  - `add_elsewhere` (`releaseId`, `status`) → adds with no series link, redirects to `/works/:id` so the existing picker can assign a series
  - `dismiss_selected` (repeated `releaseId`) → bulk dismissal
  
  The loader returns `{ groups, hiddenCount, showAll, lastCheckedAt }` where `groups` is `{ followId, seriesId, seriesName, rows: InboxCandidate[] }[]`.

- [ ] **Step 1: Write the failing tests**

Read `tests/routes.releases.test.ts` first and match its existing setup helpers. Append:

```ts
test("loader groups actionable candidates by follow, biggest group first", async () => {
  const { loader } = await import("../app/routes/_app.releases");
  const data = await (loader as any)({ request: await authedRequest("http://x/releases") });
  expect(Array.isArray(data.groups)).toBe(true);
  for (const g of data.groups) {
    expect(g.rows.every((r: any) => r.state === "new" || r.state === "seen")).toBe(true);
  }
  const counts = data.groups.map((g: any) => g.rows.length);
  expect([...counts].sort((a: number, b: number) => b - a)).toEqual(counts);
});

test("dismiss_selected dismisses every ticked id and nothing else", async () => {
  const db = getDb();
  const before = db.select().from(release).all().filter((r) => r.state === "new" || r.state === "seen");
  expect(before.length).toBeGreaterThanOrEqual(2);
  const [first, second] = before;

  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "dismiss_selected");
  fd.append("releaseId", String(first.id));
  const res = (await (action as any)({
    request: await authedRequest("http://x/releases", { method: "POST", body: fd }),
  })) as Response;

  expect(res.status).toBe(302);
  const after = db.select().from(release).all();
  expect(after.find((r) => r.id === first.id)?.state).toBe("dismissed");
  expect(after.find((r) => r.id === second.id)?.state).toBe(second.state);
});

test("dismiss_selected with no ticked rows is a no-op redirect", async () => {
  const db = getDb();
  const before = JSON.stringify(db.select().from(release).all().map((r) => [r.id, r.state]));
  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "dismiss_selected");
  const res = (await (action as any)({
    request: await authedRequest("http://x/releases", { method: "POST", body: fd }),
  })) as Response;

  expect(res.status).toBe(302);
  expect(JSON.stringify(db.select().from(release).all().map((r) => [r.id, r.state]))).toBe(before);
});

test("dismiss_selected dismisses ids spanning two follows", async () => {
  const db = getDb();
  const live = db.select().from(release).all().filter((r) => r.state === "new" || r.state === "seen");
  const byFollow = new Map<number, number>();
  for (const r of live) if (!byFollow.has(r.followId)) byFollow.set(r.followId, r.id);
  test.skip(byFollow.size < 2, "needs candidates under two follows");
  const ids = [...byFollow.values()].slice(0, 2);

  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "dismiss_selected");
  for (const id of ids) fd.append("releaseId", String(id));
  await (action as any)({ request: await authedRequest("http://x/releases", { method: "POST", body: fd }) });

  const after = db.select().from(release).all();
  for (const id of ids) expect(after.find((r) => r.id === id)?.state).toBe("dismissed");
});

test("add_library adds without linking the surfacing series", async () => {
  const db = getDb();
  const [live] = db.select().from(release).all().filter((r) => r.state === "new" || r.state === "seen");
  const before = db.select().from(seriesWork).all().length;

  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "add_library");
  fd.set("releaseId", String(live.id));
  fd.set("status", "read");
  const res = (await (action as any)({
    request: await authedRequest("http://x/releases", { method: "POST", body: fd }),
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("location")).not.toContain("/works/");
  expect(db.select().from(seriesWork).all().length).toBe(before);
  expect(db.select().from(release).all().find((r) => r.id === live.id)?.state).toBe("added");
});

test("add_elsewhere redirects to the work page so a series can be picked", async () => {
  const db = getDb();
  const [live] = db.select().from(release).all().filter((r) => r.state === "new" || r.state === "seen");

  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "add_elsewhere");
  fd.set("releaseId", String(live.id));
  fd.set("status", "want_to_read");
  const res = (await (action as any)({
    request: await authedRequest("http://x/releases", { method: "POST", body: fd }),
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toMatch(/\/works\/\d+$/);
});

test("add rejects a status that is not offered", async () => {
  const db = getDb();
  const [live] = db.select().from(release).all().filter((r) => r.state === "new" || r.state === "seen");
  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "add");
  fd.set("releaseId", String(live.id));
  fd.set("status", "abandoned");
  fd.set("target", "series");
  let caught: any;
  try {
    await (action as any)({ request: await authedRequest("http://x/releases", { method: "POST", body: fd }) });
  } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/routes.releases.test.ts`
Expected: FAIL — the loader returns `rows`, not `groups`, and `dismiss_selected` is not a known intent.

- [ ] **Step 3: Rewrite the loader**

In `app/routes/_app.releases.tsx`, replace the loader body:

```ts
export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const all = listInboxCandidates(db);
  const showAll = new URL(request.url).searchParams.get("lang") === "all";
  const foreign = all.filter((r) => isNonEnglish(r.language));
  const visible = showAll ? all : all.filter((r) => !isNonEnglish(r.language));

  const byFollow = new Map<number, { followId: number; seriesId: number; seriesName: string; rows: typeof visible }>();
  for (const r of visible) {
    if (!byFollow.has(r.followId)) {
      byFollow.set(r.followId, { followId: r.followId, seriesId: r.seriesId, seriesName: r.seriesName, rows: [] });
    }
    byFollow.get(r.followId)!.rows.push(r);
  }
  const groups = [...byFollow.values()].sort(
    (a, b) => b.rows.length - a.rows.length || a.seriesName.localeCompare(b.seriesName),
  );

  return { groups, hiddenCount: foreign.length, showAll, lastCheckedAt: lastReleaseCheckAt(db) };
}
```

Update the import on line 13-15 to pull `listInboxCandidates` instead of `listReleases`.

- [ ] **Step 4: Rewrite the action**

Replace the action body's per-row branches (keep `check` as-is):

```ts
const ADD_STATUSES = ["want_to_read", "in_progress", "read"] as const;

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const lang = new URL(request.url).searchParams.get("lang");
  const redirectTarget = lang === "all" ? "/releases?lang=all" : "/releases";

  if (intent === "check") {
    await runReleaseCheck(db, getProviders(db));
    return redirect(redirectTarget);
  }

  if (intent === "dismiss_selected") {
    const ids = form.getAll("releaseId").map((v) => Number(v));
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new Response("bad release", { status: 400 });
    if (ids.length) dismissReleases(db, ids);
    return redirect(redirectTarget);
  }

  const releaseId = Number(form.get("releaseId"));
  if (!Number.isInteger(releaseId) || releaseId <= 0) throw new Response("bad release", { status: 400 });

  if (intent === "add" || intent === "add_library" || intent === "add_elsewhere") {
    const status = String(form.get("status"));
    if (!(ADD_STATUSES as readonly string[]).includes(status)) {
      throw new Response("bad status", { status: 400 });
    }
    // Only `add` links the surfacing series; `add_library` and `add_elsewhere` do not.
    const linkSeries = intent === "add" && String(form.get("target")) === "series";
    let workId: number;
    try {
      workId = addReleaseToLibrary(db, releaseId, { status: status as AddStatus, linkSeries });
    } catch {
      throw new Response("release not found", { status: 404 });
    }
    return redirect(intent === "add_elsewhere" ? `/works/${workId}` : redirectTarget);
  }

  throw new Response("bad intent", { status: 400 });
}
```

Import `AddStatus`, `dismissReleases` and `listInboxCandidates` from `../lib/releases.server`. The `seen`, `seen_all` and single `dismiss` intents are removed — nothing submits them once Task 5 lands, and rows now leave the page when acted on.

- [ ] **Step 5: Confirm the work route path**

Run: `grep -rn "works" app/routes.ts app/routes/_app.works.\$id.tsx | head -3`
The redirect target in step 4 must match this app's actual work-detail path. If the route file is `_app.works.$id.tsx`, the path is `/works/:id` and the code above is correct; if it differs, use the real one and note it in your report.

- [ ] **Step 6: Run the tests**

Run: `npx vitest run tests/routes.releases.test.ts`
Expected: PASS. The component still references `rows` and will not typecheck yet — that is Task 5. If `npm run typecheck` fails only inside the default export of this file, that is expected at this step; say so in your report.

- [ ] **Step 7: Commit**

```bash
/usr/bin/git add app/routes/_app.releases.tsx tests/routes.releases.test.ts
/usr/bin/git commit -m "feat: group the inbox by follow and add bulk dismissal"
```

---

### Task 5: The inbox UI

**Files:**
- Modify: `app/routes/_app.releases.tsx:67-135` (the component)
- Test: `e2e/releases.spec.ts`

**Interfaces:**
- Consumes: the loader's `groups` and the intents from Task 4.
- Produces: no new exports.

- [ ] **Step 1: Rewrite the component**

Replace the default export. The selection pattern is copied deliberately from `app/routes/_app.series_.$id.tsx:218-229`, including the `indeterminate` ref trick, so the two multi-select surfaces behave identically:

```tsx
function GroupBlock({ group }: { group: { followId: number; seriesId: number; seriesName: string; rows: any[] } }) {
  const ids = group.rows.map((r) => r.id);
  const [selectedRaw, setSelected] = useState<ReadonlySet<number>>(new Set());
  const selected = new Set([...selectedRaw].filter((id) => ids.includes(id)));
  if (selected.size !== selectedRaw.size) setSelected(selected);
  const checked = ids.filter((id) => selected.has(id)).length;
  const allChecked = ids.length > 0 && checked === ids.length;
  const toggle = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return (
    <section className="mb-6">
      <h2 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
        <Link to={`/series/${group.seriesId}`} className="hover:text-orange-600 dark:hover:text-orange-400">
          {group.seriesName}
        </Link>{" "}
        <span className="font-normal text-gray-500 dark:text-gray-400">({group.rows.length})</span>
      </h2>
      <Form method="post">
        <label className="mb-2 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
          <input
            type="checkbox"
            className="h-4 w-4 accent-orange-600"
            ref={(el) => { if (el) el.indeterminate = checked > 0 && !allChecked; }}
            checked={allChecked}
            onChange={() => setSelected(allChecked ? new Set() : new Set(ids))}
          />
          Select all in {group.seriesName}
        </label>
        <ul className="space-y-2 text-sm">
          {group.rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 shadow-raised dark:bg-gray-900 dark:shadow-raised-dark">
              <label className="flex flex-1 items-center gap-2">
                <input
                  type="checkbox" name="releaseId" value={r.id}
                  className="h-4 w-4 accent-orange-600"
                  checked={selected.has(r.id)}
                  onChange={() => toggle(r.id)}
                  aria-label={`Select ${r.title}`}
                />
                <span>
                  <strong className="font-medium">{r.title}</strong>
                  {r.publicationDate ? ` (${r.publicationDate})` : ""}
                  {r.author ? ` · ${r.author}` : ""}
                  {" · "}{r.provider}
                  {isNonEnglish(r.language) ? <> <Badge tone="neutral">{r.language}</Badge></> : null}
                  {" "}
                  <a
                    href={`https://www.google.com/search?q=${encodeURIComponent(`${r.title} ${r.author ?? ""}`.trim())}`}
                    target="_blank" rel="noreferrer"
                    className="text-gray-400 hover:text-orange-600 dark:hover:text-orange-400"
                    aria-label={`Search the web for ${r.title}`}
                  >
                    <Search className="inline h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </span>
              </label>
              <span className="flex flex-wrap items-center gap-2">
                <Select name="status" defaultValue="want_to_read" aria-label={`Status for ${r.title}`}>
                  <option value="want_to_read">want to read</option>
                  <option value="in_progress">in progress</option>
                  <option value="read">read</option>
                </Select>
                <Button type="submit" name="intent" value="add" size="sm">Add to series</Button>
              </span>
            </li>
          ))}
        </ul>
      </Form>
    </section>
  );
}
```

**The nesting problem and how this solves it.** Bulk dismissal needs every ticked checkbox in one form; each row's Add needs only its own status. Nested `<form>` elements are invalid HTML, so the two cannot be literally nested. The fix is HTML5's `form` attribute: a control may live anywhere in the document and still belong to a form by id.

So the real structure per group is:

- one bulk `<Form method="post" id={bulkId}>` holding **only** the select-all label and the dismiss button,
- one `<Form method="post">` per row holding that row's hidden `releaseId`, status `<Select>` and three add buttons,
- each row checkbox rendered inside the row's own `<li>` but carrying `form={bulkId}`, so it submits with the bulk form.

Write the component as:

```tsx
function GroupBlock({ group }: { group: InboxGroup }) {
  const ids = group.rows.map((r) => r.id);
  const [selectedRaw, setSelected] = useState<ReadonlySet<number>>(new Set());
  const selected = new Set([...selectedRaw].filter((id) => ids.includes(id)));
  if (selected.size !== selectedRaw.size) setSelected(selected);
  const checked = ids.filter((id) => selected.has(id)).length;
  const allChecked = ids.length > 0 && checked === ids.length;
  const toggle = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const bulkId = `bulk-${group.followId}`;

  return (
    <section className="mb-6">
      <h2 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
        <Link to={`/series/${group.seriesId}`} className="hover:text-orange-600 dark:hover:text-orange-400">
          {group.seriesName}
        </Link>{" "}
        <span className="font-normal text-gray-500 dark:text-gray-400">({group.rows.length})</span>
      </h2>

      <Form method="post" id={bulkId} className="mb-2 flex flex-wrap items-center gap-3">
        <input type="hidden" name="intent" value="dismiss_selected" />
        <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
          <input
            type="checkbox"
            className="h-4 w-4 accent-orange-600"
            ref={(el) => { if (el) el.indeterminate = checked > 0 && !allChecked; }}
            checked={allChecked}
            onChange={() => setSelected(allChecked ? new Set() : new Set(ids))}
            aria-label={`Select all in ${group.seriesName}`}
          />
          Select all
        </label>
        <Button type="submit" variant="secondary" size="sm" disabled={checked === 0}>
          {checked ? `Dismiss ${checked} selected` : "Dismiss selected"}
        </Button>
      </Form>

      <ul className="space-y-2 text-sm">
        {group.rows.map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
          >
            <label className="flex flex-1 items-center gap-2">
              <input
                type="checkbox" name="releaseId" value={r.id} form={bulkId}
                className="h-4 w-4 accent-orange-600"
                checked={selected.has(r.id)}
                onChange={() => toggle(r.id)}
                aria-label={`Select ${r.title}`}
              />
              <span>
                <strong className="font-medium">{r.title}</strong>
                {r.publicationDate ? ` (${r.publicationDate})` : ""}
                {r.author ? ` · ${r.author}` : ""}
                {" · "}{r.provider}
                {isNonEnglish(r.language) ? <> <Badge tone="neutral">{r.language}</Badge></> : null}
                {" "}
                <a
                  href={`https://www.google.com/search?q=${encodeURIComponent(`${r.title} ${r.author ?? ""}`.trim())}`}
                  target="_blank" rel="noreferrer"
                  className="text-gray-400 hover:text-orange-600 dark:hover:text-orange-400"
                  aria-label={`Search the web for ${r.title}`}
                >
                  <Search className="inline h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </span>
            </label>

            <Form method="post" className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="releaseId" value={r.id} />
              <Select name="status" defaultValue="want_to_read" aria-label={`Status for ${r.title}`}>
                <option value="want_to_read">want to read</option>
                <option value="in_progress">in progress</option>
                <option value="read">read</option>
              </Select>
              <Button type="submit" name="intent" value="add" size="sm">Add to series</Button>
              <input type="hidden" name="target" value="series" />
              <Button type="submit" name="intent" value="add_library" variant="secondary" size="sm">Library only</Button>
              <Button type="submit" name="intent" value="add_elsewhere" variant="secondary" size="sm">Other series…</Button>
            </Form>
          </li>
        ))}
      </ul>
    </section>
  );
}
```

Note the hidden `target=series` is always sent; the action only honours it for `intent=add`. `intent=add_library` is the library-only path — add it to Task 4's action alongside `add`, treating it as `linkSeries: false`. If you find Task 4's action does not yet accept `add_library`, add that branch here and say so in your report.

The page body then renders `{groups.map((g) => <GroupBlock key={g.followId} group={g} />)}`, keeps the existing non-English toggle markup unchanged (`app/routes/_app.releases.tsx:91-105`), and shows the `EmptyState` when `groups.length === 0` with the message "Nothing to triage. Follow some series, then check."

Add near the top of the file:

```ts
type InboxGroup = { followId: number; seriesId: number; seriesName: string; rows: InboxCandidate[] };
```

Imports to add: `useState` from `react`, `Search` from `lucide-react`, `Select` from `../components/Select`, and the `InboxCandidate` type from `../lib/releases.server`.

- [ ] **Step 2: Typecheck and run the unit suite**

Run: `npm run typecheck && npm test`
Expected: green.

- [ ] **Step 3: Update the e2e spec**

`e2e/releases.spec.ts` currently clicks a bare `Add` on a flat list. Update it to the grouped inbox and extend it to cover selection. Replace the block from `await page.goto("/releases");` through the `want_to_read` assertion with:

```ts
  await page.goto("/releases");
  await page.click("button:has-text('Check for new releases')");

  const row = page.locator("li", { hasText: "God Emperor of Dune" });
  await expect(row).toBeVisible();
  await row.locator("button", { hasText: "Add to series" }).click();
  await expect(page.locator("li", { hasText: "God Emperor of Dune" })).toHaveCount(0);

  await page.goto("/?q=god emperor");
  await expect(page.locator("table")).toContainText("God Emperor of Dune");
  await expect(page.locator("table")).toContainText("want_to_read");
```

Then append a second spec covering the bulk path:

```ts
test("select all, untick one, dismiss the rest", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/releases");
  const boxes = page.locator('input[name="releaseId"]');
  const before = await boxes.count();
  test.skip(before < 2, "needs at least two candidates");

  await page.getByLabel(/^Select all in /).first().check();
  await boxes.first().uncheck();
  await page.click("button:has-text('Dismiss')");

  await expect(page.locator('input[name="releaseId"]')).toHaveCount(1);
});
```

Note the assertion counts rows, and the suite shares one database across specs — so this spec must run against whatever the earlier specs left. If the count assertion proves order-dependent, assert "fewer than before" instead and say so in your report.

- [ ] **Step 4: Run the e2e suite**

Run: `npm run e2e`
Expected: all specs pass. Run the **full** suite, never a single spec — `playwright.config.ts` sets `workers: 1` against one shared database, so specs depend on data earlier specs created.

- [ ] **Step 5: Commit**

```bash
/usr/bin/git add app/routes/_app.releases.tsx e2e/releases.spec.ts
/usr/bin/git commit -m "feat: rebuild the releases page as a triage inbox"
```

---

### Task 6: ROADMAP

**Files:**
- Modify: `ROADMAP.md:56`, `ROADMAP.md:64`

- [ ] **Step 1: Rewrite the ROADMAP:56 brainstorm item**

It is no longer a brainstorm-needed item. Replace it with a record of what was decided and what is left, correcting the three premises this work disproved: that the noise is largely already-read backlist (1.1% of 896 matches the library by any identity signal), that *Grave Peril* and *White Night* are owned (neither is in the library), and adding the measured funnel (896 → 773 English → 549 main-author → 160 not-backlist, still mostly wrong-series). State that filtering was rejected in favour of triage, and that author follows plus series-follow narrowing remain open, the former blocked on creator routes.

- [ ] **Step 2: Strike the release-index defect line**

`ROADMAP.md:64` describes exactly the defect Task 1 fixes ("a candidate dismissed under one series can never be offered under another sharing that author. Real fix is a migration to `unique(follow_id, provider, provider_ref)`"). Remove it — it shipped.

- [ ] **Step 3: Add the series-metadata research item**

Add a backlog line for researching series-metadata sources, recording what is already disproved so it is not re-tested: Google Books `seriesInfo` (null for real numbered volumes, populated only on omnibus editions), Open Library's per-work `series` field (inconsistent coverage — present for Shadows of the Apt, absent for The Singing Hills Cycle — and a second call per candidate), Wikidata P179/P1545 (same inconsistency, empty for both titles tested), TMDB (strong but movies/TV only). Name ISFDB, ComicVine and LibraryThing Common Knowledge as untested and promising, with the reason each fits this library.

- [ ] **Step 4: Commit**

```bash
/usr/bin/git add ROADMAP.md
/usr/bin/git commit -m "docs: record the triage decision and strike the shipped release-index defect"
```

---

## Verification against real data

After merge, before the app next starts, back up `data/app.db`. Then on first load of `/releases`:

```bash
sqlite3 data/app.db "SELECT count(*) FROM release WHERE state IN ('new','seen');"
# ~896 — the inbox now shows these and only these, grouped
sqlite3 data/app.db "SELECT count(*) FROM release WHERE state IN ('added','dismissed');"
# ~202 — still in the table, no longer on the page
```

The pile may grow by a handful on the next sweep as pairings previously suppressed by the global index materialise; four titles were measured as affected (*Catwoman*, *Aurora*, *Descender Compendium*, *Batman*).
