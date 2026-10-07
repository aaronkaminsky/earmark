# Creator Backlist Workspace (Slice 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a followed author's whole catalogue be pulled on request and triaged on the creator's own page, without any of it reaching the triage inbox.

**Architecture:** The series page already owns this workflow — `seriesCandidates` lists a follow's candidates, `add_candidates` / `dismiss_candidates` act on them against an allowlist, and "Find missing books" runs the deep pass. This adds the symmetric creator half inline on `/creators/:id`, reusing the inbox's row intents rather than inventing new ones, and finally makes something read the `origin` column slice 1 added.

**Tech Stack:** React Router 8 (file-based routes), Drizzle ORM, better-sqlite3, Vitest, Playwright

**Spec:** `docs/superpowers/specs/2026-09-29-follow-model-and-recency-design.md` — **read the "The backlist workspace" section, which was amended 2026-10-06 before implementation.** The amendment removed the grouping and moved the workspace off a `/follows/:id/backlist` route; the plan below implements the amended design, not the original.

**Slice scope:** slice 3 of 3, and the last. Slice 1 (recency window, `release` re-key) was PR #53; slice 2 (author follows) was PR #54.

## Global Constraints

- **No migration.** `origin` and `match_key` already exist from slice 1; `follow.target_type` already permits `creator`.
- **No grouping by proposed series.** Measured: of 734 distinct candidates only 57 (7.8%) carry a volume marker, 677 do not, and only 12 groupable ones match an existing series. A flat list with a title filter replaces it.
- **No inline series dropdown.** `add_elsewhere` already adds the book and redirects to the work page, where the real series picker lives. Series-assignment logic stays in that one place.
- **Backlist rows never reach the triage inbox.** `listInboxCandidates` gains `origin = 'sweep'`. This changes the existing series "Find missing books" flow too, intentionally.
- The workspace offers the **full `LIBRARY_STATUSES`** vocabulary; the inbox keeps offering only its three, the way `SCAN_STATUSES` already narrows the same vocabulary elsewhere.
- Every filter or branch proven non-vacuous by stubbing it out and watching it fail. **Seven vacuous tests have shipped in this project**, three of them during slice 2 — and the shape to watch for is an assertion that holds for a reason other than the one it is named for, especially one asserting *absence*.
- Never commit or push without explicit user instruction. The executing session may commit on the feature branch; pushing is not authorised here.

## Do not touch

- **`/series/:id` and its candidate flow.** `seriesCandidates`, `releaseIdsForSeries`, `addReleasesToSeries`, the `add_candidates` / `dismiss_candidates` intents, and "Find missing books" all stay exactly as they are. They are covered by `e2e/series-pickers.spec.ts` and by a cross-series authorization test at `tests/routes.series.test.ts:610` that must keep passing. The whole reason the workspace went on the creator page was to avoid disturbing them.
- **`nextUpWidget`** (`app/lib/dashboard.server.ts`) keeps its `targetType = 'series'` filter — it passes `f.targetId` to `seriesProgress()`.

## File structure

| file | responsibility | task |
|---|---|---|
| `app/lib/releases.server.ts` | `checkCreatorNow`, `creatorCandidates`, `releaseIdsForCreator`; `listInboxCandidates` gains `origin = 'sweep'` | 1 |
| `app/lib/releases.server.ts` | `AddStatus` → `LibraryStatus` at `addReleaseToLibrary` | 2 |
| `app/routes/_app.releases.tsx` | keeps its own three-status allowlist after the widening | 2 |
| `app/routes/_app.creators_.$id.tsx` | "Find their backlist", the filter, the list, row and bulk actions | 3 |
| `e2e/creators.spec.ts` | pull a backlist and dismiss from it | 4 |
| `ROADMAP.md` | record the slice, and that the spec is now fully shipped | 4 |

The list renders as a **local sub-component inside the route file**, following `GroupBlock` in `app/routes/_app.releases.tsx` and the local sub-component in `app/routes/_app.import_.$batchId.tsx`. `app/components/` is for generic primitives (Button, Card, Select) and a backlist panel is not one. The route grows to roughly 310 lines, well inside this codebase's norms — `app/routes/_app.series_.$id.tsx` is over 500.

---

### Task 1: Server helpers, and route backlist rows away from the inbox

**Files:**
- Modify: `app/lib/releases.server.ts` — add three exports near `checkSeriesNow` / `seriesCandidates` (around lines 275-310); amend `listInboxCandidates` (around lines 360-378)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Produces: `checkCreatorNow(db, creatorId, providers): Promise<CheckResult & { followCreated: boolean }>` — mirrors `checkSeriesNow` exactly, including creating the follow when absent and reporting whether it did.
- Produces: `creatorCandidates(db, creatorId)` returning `{ id, title, publicationDate, provider, language, state }[]`, the same row shape `seriesCandidates` returns.
- Produces: `releaseIdsForCreator(db, creatorId): number[]` — the allowlist Task 3 validates submitted ids against, mirroring `releaseIdsForSeries`.

- [ ] **Step 1: Write the failing tests**

`tests/releases.test.ts` has the fixtures: `stub(results: WorkCandidate[])` builds a provider, `seedDresden(db)` seeds two read books plus a followed "The Dresden Files" series and **returns its series id**. `setCreatorFollowStatus` is exported from `app/lib/follows.server.ts`. Append:

```ts
test("checkCreatorNow pulls old books a routine sweep would skip", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  const old: WorkCandidate = {
    provider: "stub", externalId: "BL-1", title: "A Very Old Standalone",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 1998,
  };

  const result = await checkCreatorNow(db, butcher.id, [stub([old])]);

  expect(result.followCreated).toBe(true);
  const rows = db.select().from(release).all().filter((r) => r.title === "A Very Old Standalone");
  expect(rows).toHaveLength(1);
  expect(rows[0].origin).toBe("backlist");
  expect(rows[0].state).toBe("seen");
});

test("checkCreatorNow reuses an existing follow rather than reporting one created", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  const old: WorkCandidate = {
    provider: "stub", externalId: "BL-2", title: "Another Old One",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 1999,
  };

  const result = await checkCreatorNow(db, butcher.id, [stub([old])]);

  expect(result.followCreated).toBe(false);
  expect(db.select().from(follow).all().filter((f) => f.targetType === "creator")).toHaveLength(1);
});

test("checkCreatorNow throws on an unknown creator", async () => {
  const db = createTestDb();
  seedDresden(db);
  await expect(checkCreatorNow(db, 999999, [stub([])])).rejects.toThrow("creator not found");
});

test("creatorCandidates lists that creator's pending rows, newest first", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  await checkCreatorNow(db, butcher.id, [stub([
    { provider: "stub", externalId: "BL-3", title: "Older Book", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 1990 },
    { provider: "stub", externalId: "BL-4", title: "Newer Book", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 2005 },
  ])]);

  expect(creatorCandidates(db, butcher.id).map((c) => c.title)).toEqual(["Newer Book", "Older Book"]);
});

test("creatorCandidates does not leak another follow's rows", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  // A SERIES candidate for the same author. The creator list must not show it, and a passing
  // assertion here requires the query to key off the creator follow rather than the author.
  await checkSeriesNow(db, sid, [stub([
    { provider: "stub", externalId: "SR-1", title: "Series Side Book", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 1991 },
  ])]);
  await checkCreatorNow(db, butcher.id, [stub([
    { provider: "stub", externalId: "CR-1", title: "Creator Side Book", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 1992 },
  ])]);

  expect(creatorCandidates(db, butcher.id).map((c) => c.title)).toEqual(["Creator Side Book"]);
  expect(releaseIdsForCreator(db, butcher.id)).toHaveLength(1);
});

test("the inbox shows sweep rows and hides backlist rows", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const year = new Date().getUTCFullYear();
  // A routine sweep row, which belongs in the inbox.
  await runReleaseCheck(db, [stub([
    { provider: "stub", externalId: "SW-1", title: "Swept In", authors: ["Jim Butcher"],
      isbns: [], seriesName: "The Dresden Files", firstPublicationYear: year },
  ])]);
  // A deliberate deep pass, which belongs only on the page that asked for it.
  await checkSeriesNow(db, sid, [stub([
    { provider: "stub", externalId: "BL-5", title: "Pulled Backlist", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 1995 },
  ])]);

  const titles = listInboxCandidates(db).map((r) => r.title);
  expect(titles).toContain("Swept In");
  expect(titles).not.toContain("Pulled Backlist");
  // Positive control on the other side: the backlist row exists and is pending, so its absence
  // from the inbox is the origin filter working rather than the row never having been created.
  expect(seriesCandidates(db, sid).map((c) => c.title)).toContain("Pulled Backlist");
});
```

Add `creator` to the `../app/db/schema` import, `setCreatorFollowStatus` to the `../app/lib/follows.server` import, and `checkCreatorNow`, `creatorCandidates`, `releaseIdsForCreator` to the `../app/lib/releases.server` import.

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run tests/releases.test.ts`
Expected: the four `checkCreatorNow` / `creatorCandidates` tests FAIL on missing exports. The inbox test FAILS on `not.toContain("Pulled Backlist")` — nothing reads `origin` today, so backlist rows appear in the inbox.

- [ ] **Step 3: Add the creator helpers**

In `app/lib/releases.server.ts`, add `creator` to the `../db/schema` import and `getCreatorFollow`, `setCreatorFollowStatus` to the `./follows.server` import. Then, directly below `checkSeriesNow`:

```ts
/**
 * The deliberate deep pass for a creator: everything this person has published, not just what
 * cleared the recency floor. Mirrors checkSeriesNow, including creating the follow when absent
 * so "find their backlist" works on a creator you have not followed yet.
 */
export async function checkCreatorNow(
  db: Db,
  creatorId: number,
  providers: MetadataProvider[],
): Promise<CheckResult & { followCreated: boolean }> {
  const [c] = db.select().from(creator).where(eq(creator.id, creatorId)).all();
  if (!c) throw new Error("creator not found");
  let f = getCreatorFollow(db, creatorId);
  let followCreated = false;
  if (!f) {
    setCreatorFollowStatus(db, creatorId, "active");
    f = getCreatorFollow(db, creatorId)!;
    followCreated = true;
  }
  const result = await checkFollow(db, f, providers, { backlist: true, initialState: "seen" });
  return { ...result, followCreated };
}
```

Then, directly below `releaseIdsForSeries`:

```ts
/**
 * A creator follow's pending candidates. Deliberately NOT filtered by origin, mirroring
 * seriesCandidates: this page shows everything still awaiting a decision for this author,
 * whether a sweep or a backlist pass found it. The origin filter exists on the inbox side.
 */
export function creatorCandidates(db: Db, creatorId: number) {
  return db.$client.prepare(
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.language, r.state
     FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'creator'
     WHERE f.target_id = ? AND r.state IN ('new', 'seen')
     ORDER BY r.publication_date IS NULL, r.publication_date DESC, r.title COLLATE NOCASE`,
  ).all(creatorId) as {
    id: number; title: string; publicationDate: string | null;
    provider: string; language: string | null; state: string;
  }[];
}

export function releaseIdsForCreator(db: Db, creatorId: number): number[] {
  return creatorCandidates(db, creatorId).map((c) => c.id);
}
```

Note the ordering differs from `seriesCandidates` on purpose: a series list reads best in publication order ascending, a backlist newest-first. The test pins `["Newer Book", "Older Book"]`.

- [ ] **Step 4: Make the inbox ignore backlist rows**

In `listInboxCandidates`, the `WHERE` is currently exactly this single line (verified at `app/lib/releases.server.ts:372`):

```sql
     WHERE r.state IN ('new','seen')
```

Add the origin condition and nothing else:

```sql
     WHERE r.state IN ('new','seen') AND r.origin = 'sweep'
```

Keep the existing `ORDER BY` and both LEFT JOINs untouched. Do not add a `target_type` clause — the two LEFT JOINs already carry their own `f.target_type` conditions, and the inbox is meant to show both follow kinds.

Add a comment above the query:

```ts
/**
 * The triage inbox: candidates that arrived on their own and still await a decision. A backlist
 * pass is a deliberate request made on a follow's own page, so its rows are triaged there and
 * never here -- that is what origin distinguishes.
 */
```

- [ ] **Step 5: Run the tests and watch them pass**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS.

- [ ] **Step 6: Prove the origin filter is not vacuous**

Temporarily remove `AND r.origin = 'sweep'`. Run `npx vitest run tests/releases.test.ts`. Expected: "the inbox shows sweep rows and hides backlist rows" FAILS on the `not.toContain` assertion. Restore and confirm it passes. Report both results.

- [ ] **Step 7: Prove the creator-follow scoping is not vacuous**

Temporarily change `creatorCandidates`'s join to drop `AND f.target_type = 'creator'`. Run the suite. Expected: "creatorCandidates does not leak another follow's rows" FAILS, because the series follow's row would be included. Restore and confirm. Report both results.

- [ ] **Step 8: Full suite and typecheck**

Run: `npm test` then `npm run typecheck`
Expected: 568 existing + 6 new = 574 passing, typecheck exits 0. If any *other* existing test fails, report it rather than adjusting it — the origin filter changes what the inbox returns, and something may depend on the old behaviour in a way this plan did not predict.

- [ ] **Step 9: Commit**

```bash
/usr/bin/git add app/lib/releases.server.ts tests/releases.test.ts
/usr/bin/git commit -m "feat: pull a creator's backlist, and keep it out of the inbox"
```

---

### Task 2: Widen the add status vocabulary

**Files:**
- Modify: `app/lib/releases.server.ts:240-246` — the `AddStatus` type and `addReleaseToLibrary`'s signature
- Modify: `app/routes/_app.releases.tsx:16,49,76,83` — the import, the local allowlist, and the cast
- Test: `tests/releases.test.ts`, `tests/routes.releases.test.ts`

**Interfaces:**
- Produces: `addReleaseToLibrary(db, releaseId, { status: LibraryStatus, linkSeries, preserveExistingStatus? })`. `LibraryStatus` comes from `app/lib/import.server.ts` and is the type `LIBRARY_STATUSES` in `app/lib/library-status.ts` satisfies: `want_to_read | in_progress | read | abandoned | excluded`.
- Produces: the inbox keeps its own three-value allowlist, so widening the function does not widen what the inbox offers.

- [ ] **Step 1: Write the failing test**

Append to `tests/releases.test.ts`:

```ts
test("addReleaseToLibrary accepts the retrospective statuses a backlist needs", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  await checkCreatorNow(db, butcher.id, [stub([
    { provider: "stub", externalId: "AB-1", title: "Abandoned Book", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 1997 },
  ])]);
  const [row] = creatorCandidates(db, butcher.id);

  const workId = addReleaseToLibrary(db, row.id, { status: "abandoned", linkSeries: false });

  expect(db.select().from(libraryEntry).all().find((e) => e.workId === workId)?.status)
    .toBe("abandoned");
});
```

Add `libraryEntry` to the schema import if absent.

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/releases.test.ts`
Expected: FAIL at typecheck/compile — `"abandoned"` is not assignable to `AddStatus`. If vitest runs it anyway because the cast is loose, it still fails on the asserted status.

- [ ] **Step 3: Widen the type at its one call site**

In `app/lib/releases.server.ts`, delete the `AddStatus` type and use `LibraryStatus` instead:

```ts
import type { LibraryStatus } from "./import.server";
```

```ts
export function addReleaseToLibrary(
  db: Db,
  releaseId: number,
  opts: { status: LibraryStatus; linkSeries: boolean; preserveExistingStatus?: boolean },
): number {
```

Leave the function body alone — `upsertLibraryEntry` already accepts the full vocabulary, which is why only the type narrowed it.

- [ ] **Step 4: Keep the inbox offering three**

`app/routes/_app.releases.tsx` has its own `ADD_STATUSES = ["want_to_read", "in_progress", "read"] as const` at line 49 and validates against it at line 76. **Leave that allowlist exactly as it is** — a new release should not be addable as `excluded`. Only change the type import and the cast:

```ts
import type { InboxCandidate } from "../lib/releases.server";
import type { LibraryStatus } from "../lib/import.server";
```
and at the call site, `status as LibraryStatus`.

Add a comment above `ADD_STATUSES` recording why it is narrower than the function it calls:

```ts
// Narrower than addReleaseToLibrary accepts: a candidate that just arrived cannot sensibly be
// "abandoned" or "excluded". The creator backlist offers the full vocabulary, because a backlist
// is retrospective -- the same way SCAN_STATUSES narrows this vocabulary for a different context.
```

- [ ] **Step 5: Run the tests and watch them pass**

Run: `npx vitest run tests/releases.test.ts tests/routes.releases.test.ts` then `npm run typecheck`
Expected: PASS, typecheck exits 0. Typecheck is the real gate — it will find every remaining `AddStatus` reference.

- [ ] **Step 6: Prove the inbox allowlist still bites**

Append to `tests/routes.releases.test.ts`, using that file's existing `authedRequest` helper and `getDb()` singleton (it sets `DATABASE_PATH = ":memory:"` in `beforeAll`, so the whole file shares one database; any manual `release` insert needs a `matchKey` computed with `matchKey(title, author)` from `app/lib/normalize`, never a hardcoded string):

```ts
test("the inbox rejects a status it does not offer, even though the library accepts it", async () => {
  const seriesId = seedFollowedDune();
  const db = getDb();
  const [f] = db.select().from(follow).where(eq(follow.targetId, seriesId)).all();
  const [r] = db.insert(release).values({
    followId: f.id, title: "Status Guard Book", provider: "stub", providerRef: "SG-1",
    matchKey: matchKey("Status Guard Book", "Frank Herbert"), state: "new",
    rawData: JSON.stringify({
      provider: "stub", externalId: "SG-1", title: "Status Guard Book",
      authors: ["Frank Herbert"], isbns: [],
    }),
  }).returning().all();

  // "excluded" is a real LibraryStatus and addReleaseToLibrary now accepts it -- but the inbox
  // deliberately does not offer it, so the route must still refuse.
  const res = await post({ intent: "add_library", releaseId: String(r.id), status: "excluded" });
  expect(res.status).toBe(400);
});
```

Use whatever POST helper that file already defines rather than inventing one; if its name or signature differs, use the real one and say so in your report.

- [ ] **Step 7: Run it and confirm it passes, then prove it is not vacuous**

Run: `npx vitest run tests/routes.releases.test.ts`
Expected: PASS. Then temporarily change `ADD_STATUSES` to include `"excluded"`, re-run, and expect that test to FAIL. Restore and confirm. Report both results.

- [ ] **Step 8: Full suite and typecheck**

Run: `npm test` then `npm run typecheck`
Expected: all passing, typecheck exits 0.

- [ ] **Step 9: Commit**

```bash
/usr/bin/git add app/lib/releases.server.ts app/routes/_app.releases.tsx tests/releases.test.ts tests/routes.releases.test.ts
/usr/bin/git commit -m "feat: let the library accept retrospective statuses"
```

---

### Task 3: The workspace on the creator page

**Files:**
- Modify: `app/routes/_app.creators_.$id.tsx` — loader, action, and a local sub-component
- Test: `tests/routes.creators-detail.test.ts`

**Interfaces:**
- Consumes: `checkCreatorNow(db, creatorId, providers)`, `creatorCandidates(db, creatorId)`, `releaseIdsForCreator(db, creatorId)` from Task 1; `addReleaseToLibrary(db, releaseId, { status: LibraryStatus, linkSeries })` from Task 2.
- Consumes: `getProviders(db)` from `app/providers/index.server.ts`, as `/series/:id` uses it for "Find missing books".
- Consumes: `LIBRARY_STATUSES` and `isLibraryStatus` from `app/lib/library-status.ts`; `dismissReleases` from `app/lib/releases.server.ts`.

- [ ] **Step 1: Write the failing route tests**

`tests/routes.creators-detail.test.ts` uses the `getDb()` singleton and has two helpers to reuse: `authedRequest(url, init?)` and `post(id: number, fields: Record<string, string>)`, which builds the FormData and passes `params: { id: String(id) }`. Append:

```ts
test("the loader returns this creator's candidates and the filter it was given", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Backlist Author" }).returning().all();
  const [f] = db.insert(follow).values({
    targetType: "creator", targetId: c.id, status: "active",
  }).returning().all();
  for (const title of ["Alpha Book", "Beta Book"]) {
    db.insert(release).values({
      followId: f.id, title, provider: "stub", providerRef: `BK-${title}`,
      matchKey: matchKey(title, "Backlist Author"), state: "seen", origin: "backlist",
      rawData: JSON.stringify({
        provider: "stub", externalId: `BK-${title}`, title,
        authors: ["Backlist Author"], isbns: [],
      }),
    }).run();
  }

  const { loader } = await import("../app/routes/_app.creators_.$id");
  const all = await (loader as any)({
    request: await authedRequest(`http://x/creators/${c.id}`), params: { id: String(c.id) },
  });
  expect(all.candidates.map((r: any) => r.title).sort()).toEqual(["Alpha Book", "Beta Book"]);

  const filtered = await (loader as any)({
    request: await authedRequest(`http://x/creators/${c.id}?backlistQ=alpha`),
    params: { id: String(c.id) },
  });
  expect(filtered.backlistQ).toBe("alpha");
  expect(filtered.candidates.map((r: any) => r.title)).toEqual(["Alpha Book"]);
});

test("dismiss_candidates clears selected rows and rejects another creator's id", async () => {
  const db = getDb();
  const [mine] = db.insert(creator).values({ name: "Mine Author" }).returning().all();
  const [theirs] = db.insert(creator).values({ name: "Theirs Author" }).returning().all();
  const [fm] = db.insert(follow).values({
    targetType: "creator", targetId: mine.id, status: "active",
  }).returning().all();
  const [ft] = db.insert(follow).values({
    targetType: "creator", targetId: theirs.id, status: "active",
  }).returning().all();
  const [rm] = db.insert(release).values({
    followId: fm.id, title: "Mine Book", provider: "stub", providerRef: "MB-1",
    matchKey: matchKey("Mine Book", "Mine Author"), state: "seen", origin: "backlist",
  }).returning().all();
  const [rt] = db.insert(release).values({
    followId: ft.id, title: "Theirs Book", provider: "stub", providerRef: "TB-1",
    matchKey: matchKey("Theirs Book", "Theirs Author"), state: "seen", origin: "backlist",
  }).returning().all();

  // Acting on your own row works.
  await post(mine.id, { intent: "dismiss_candidates", releaseId: String(rm.id) });
  expect(db.select().from(release).all().find((r) => r.id === rm.id)?.state).toBe("dismissed");

  // Acting on someone else's does not, and leaves it untouched.
  await expect(post(mine.id, { intent: "dismiss_candidates", releaseId: String(rt.id) }))
    .rejects.toMatchObject({ status: 400 });
  expect(db.select().from(release).all().find((r) => r.id === rt.id)?.state).toBe("seen");
});

test("add_backlist adds with a retrospective status and rejects one that is not a status", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Adder Author" }).returning().all();
  const [f] = db.insert(follow).values({
    targetType: "creator", targetId: c.id, status: "active",
  }).returning().all();
  const [r] = db.insert(release).values({
    followId: f.id, title: "Gave Up On This", provider: "stub", providerRef: "GU-1",
    matchKey: matchKey("Gave Up On This", "Adder Author"), state: "seen", origin: "backlist",
    rawData: JSON.stringify({
      provider: "stub", externalId: "GU-1", title: "Gave Up On This",
      authors: ["Adder Author"], isbns: [],
    }),
  }).returning().all();

  await post(c.id, { intent: "add_backlist", releaseId: String(r.id), status: "abandoned" });
  const added = db.select().from(release).all().find((x) => x.id === r.id)!;
  expect(added.state).toBe("added");

  await expect(post(c.id, { intent: "add_backlist", releaseId: String(r.id), status: "nonsense" }))
    .rejects.toMatchObject({ status: 400 });
});
```

That file asserts thrown `Response`s with a try/catch + `caught.status` idiom in places; if `rejects.toMatchObject` does not match its style, use the file's own idiom and say so in your report.

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run tests/routes.creators-detail.test.ts`
Expected: FAIL — the loader returns no `candidates`, and neither intent exists.

- [ ] **Step 3: Extend the loader**

In `app/routes/_app.creators_.$id.tsx`, add to the imports:

```ts
import { creatorCandidates } from "../lib/releases.server";
```

and in the loader, read the filter and apply it in TypeScript rather than SQL — the list is small and this keeps the query shared with `releaseIdsForCreator`:

```ts
  const backlistQ = url.searchParams.get("backlistQ")?.trim() ?? "";
  const allCandidates = creatorCandidates(db, id);
  const needle = backlistQ.toLowerCase();
  const candidates = needle
    ? allCandidates.filter((c) => c.title.toLowerCase().includes(needle))
    : allCandidates;
```

Return `candidates` and `backlistQ` alongside what it already returns.

- [ ] **Step 4: Add the three intents**

Add to the imports:

```ts
import { addReleaseToLibrary, checkCreatorNow, creatorCandidates, dismissReleases, releaseIdsForCreator } from "../lib/releases.server";
import { isLibraryStatus } from "../lib/library-status";
import { getProviders } from "../providers/index.server";
```

Then three branches in the action, following the per-branch style the route already uses for obtaining `db` and `id`:

```ts
  if (intent === "find_backlist") {
    await checkCreatorNow(db, id, getProviders(db));
    return redirect(`/creators/${id}`);
  }
  if (intent === "dismiss_candidates" || intent === "add_backlist") {
    const ids = form.getAll("releaseId").map((v) => Number(v));
    if (!ids.length) return redirect(`/creators/${id}`);
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) {
      throw new Response("bad release", { status: 400 });
    }
    // Same allowlist shape /series/:id uses: a submitted id must belong to THIS follow, so a
    // crafted POST cannot reach another creator's candidates.
    const allowed = new Set(releaseIdsForCreator(db, id));
    if (ids.some((n) => !allowed.has(n))) {
      throw new Response("release does not belong to this creator", { status: 400 });
    }
    if (intent === "dismiss_candidates") {
      dismissReleases(db, ids);
      return redirect(`/creators/${id}`);
    }
    const status = String(form.get("status"));
    if (!isLibraryStatus(status)) throw new Response("bad status", { status: 400 });
    for (const releaseId of ids) {
      addReleaseToLibrary(db, releaseId, { status, linkSeries: false });
    }
    return redirect(`/creators/${id}`);
  }
```

`linkSeries: false` is correct and not an oversight: a creator follow has no series to link, and `addReleaseToLibrary` already guards on `f.targetType === "series"` anyway. Assigning a series is done afterwards from the work page, which is why there is no series dropdown here.

- [ ] **Step 5: Render the workspace**

Add a local sub-component near the bottom of the file, following `GroupBlock` in `app/routes/_app.releases.tsx`:

```tsx
function Backlist({
  candidates, backlistQ, creatorId,
}: {
  candidates: { id: number; title: string; publicationDate: string | null; state: string }[];
  backlistQ: string;
  creatorId: number;
}) {
  const bulkId = `backlist-bulk-${creatorId}`;
  return (
    <Card className="mb-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          Backlist <span className="font-normal text-gray-500 dark:text-gray-400">({candidates.length})</span>
        </h2>
        <Form method="post">
          <input type="hidden" name="intent" value="find_backlist" />
          <Button type="submit" variant="secondary">Find their backlist</Button>
        </Form>
      </div>

      <Form method="get" className="mb-3 flex items-center gap-2">
        <Input name="backlistQ" defaultValue={backlistQ} placeholder="Filter by title" aria-label="Filter backlist" />
        <Button type="submit" variant="secondary" size="sm">Filter backlist</Button>
      </Form>

      {candidates.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {backlistQ ? "No backlist candidates match that filter." : "No backlist candidates. Use “Find their backlist” to look."}
        </p>
      ) : (
        <>
          <Form method="post" id={bulkId} className="mb-2 flex flex-wrap items-center gap-2">
            <input type="hidden" name="intent" value="dismiss_candidates" />
            <Button type="submit" variant="secondary" size="sm">Dismiss selected</Button>
          </Form>
          <ul className="space-y-1">
            {candidates.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 py-1 text-sm">
                <input type="checkbox" name="releaseId" value={r.id} form={bulkId} aria-label={`Select ${r.title}`} />
                <span className="flex-1">
                  {r.title}
                  {r.publicationDate ? (
                    <span className="ml-2 text-gray-500 dark:text-gray-400">{r.publicationDate}</span>
                  ) : null}
                </span>
                <Form method="post" className="flex items-center gap-1">
                  <input type="hidden" name="intent" value="add_backlist" />
                  <input type="hidden" name="releaseId" value={r.id} />
                  <Select name="status" defaultValue="read" aria-label={`Status for ${r.title}`}>
                    {LIBRARY_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </Select>
                  <Button type="submit" size="sm">Add</Button>
                </Form>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
```

The route already imports `Button`, `Card`, `Input` and `Select` — only `LIBRARY_STATUSES` from `../lib/library-status` is new. Render `<Backlist candidates={candidates} backlistQ={backlistQ} creatorId={creator.id} />` in the page body, after the follow control.

Note the filter is a **GET** form while the actions are **POST**, which is why `backlistQ` rides the URL: filtering must survive a reload and must not re-run the deep pass. That mirrors how `mergeQ` already works on this same page.

There is deliberately **no check-all button**: the spec asks for one, but the inbox's existing per-group check-all is a `useState` toggle in `app/routes/_app.releases.tsx`, and adding client state to this route for a list that is usually short is not worth it in this slice. Record that in your report so the reviewer sees it was a decision, not an omission.

- [ ] **Step 6: Run the tests and watch them pass**

Run: `npx vitest run tests/routes.creators-detail.test.ts`
Expected: PASS.

- [ ] **Step 7: Prove the allowlist is not vacuous**

Temporarily delete the `allowed` check from the action. Run `npx vitest run tests/routes.creators-detail.test.ts`. Expected: "dismiss_candidates clears selected rows and rejects another creator's id" FAILS — the other creator's row gets dismissed. Restore and confirm. Report both results.

- [ ] **Step 8: Prove the status guard is not vacuous**

Temporarily delete the `isLibraryStatus` check. Run the file again. Expected: the `add_backlist` test's "nonsense" half FAILS. Restore and confirm. Report both results.

- [ ] **Step 9: Full suite and typecheck**

Run: `npm test` then `npm run typecheck`
Expected: all passing, typecheck exits 0.

- [ ] **Step 10: Commit**

```bash
/usr/bin/git add app/routes/_app.creators_.$id.tsx tests/routes.creators-detail.test.ts
/usr/bin/git commit -m "feat: triage a creator's backlist from their page"
```

---

### Task 4: Browser coverage and the ROADMAP

**Files:**
- Modify: `e2e/creators.spec.ts`
- Modify: `ROADMAP.md`

**Do not run the e2e suite.** It rebuilds and serves the app, and has taken up to 17 minutes in this environment. Write the spec, run `npm run typecheck`, commit, report. The controller runs e2e.

- [ ] **Step 1: Append the e2e spec**

The fixture provider (`FIXTURE_PROVIDERS=1`) returns three "Steven Brust" books for an author search, but **Steven Brust does not exist as a creator when this file runs** — only `core-loop.spec.ts` precedes it, and that imports Frank Herbert. Use Frank Herbert, as the other tests in this file do.

**Which book to target, worked out rather than guessed.** A backlist pass on Herbert returns the four `duneBooks` (`app/providers/fixture.server.ts:9-12`), and `checkFollow` drops any candidate already in the library. By the time this file runs, `core-loop.spec.ts` has imported Dune and Dune Messiah *and* explicitly added **Children of Dune** via `/add` (`e2e/core-loop.spec.ts:23-26` — it is that spec's "Next up" assertion). So the only `duneBook` still unowned is **God Emperor of Dune**, and that is the row to filter for and dismiss.

Dismissing it here is safe for `releases.spec.ts`, which asserts on a "God Emperor of Dune" row of its own: dismissal is keyed `(follow_id, match_key)`, so dismissing the *creator* follow's copy leaves the Dune Chronicles *series* follow free to enqueue its own. And because `listInboxCandidates` now filters `origin = 'sweep'`, the backlist rows this test creates never appear in that spec's inbox at all.

```ts
test("pull an author's backlist, filter it, and dismiss a row", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.click("nav >> text=Creators");
  await page.waitForURL(/\/creators/);
  await page.fill('input[name="q"]', "Herbert");
  await page.click("button:has-text('Search')");
  const row = page.getByRole("link", { name: "Frank Herbert", exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await page.waitForURL(/\/creators\/\d+/);
  const creatorUrl = page.url();

  try {
    await page.click("button:has-text('Find their backlist')");
    await expect(page.getByRole("button", { name: "Dismiss selected" })).toBeVisible();

    // The filter narrows by title. "God Emperor of Dune" is the one duneBook still unowned by
    // the time this file runs -- core-loop.spec.ts already added the other three.
    await page.fill('input[name="backlistQ"]', "god emperor");
    await page.click("button:has-text('Filter backlist')");
    const target = page.locator("li", { hasText: "God Emperor of Dune" });
    await expect(target).toBeVisible();

    await target.locator('input[type="checkbox"]').check();
    await page.click("button:has-text('Dismiss selected')");
    await expect(page.locator("li", { hasText: "God Emperor of Dune" })).toHaveCount(0);
  } finally {
    // Leave no active creator follow behind: releases.spec.ts runs later against the same shared
    // database, and an extra active follow would add groups to the inbox it asserts on.
    try {
      await page.goto(creatorUrl);
      await page.click("button:has-text('Archive')");
    } catch {
      // Cleanup-only failure must not replace a real assertion error above.
    }
  }

  await expect(page.locator("button", { hasText: "Resume watching" })).toBeVisible();
});
```

Two things to verify by reading before you commit, and report what you find:
1. "Find their backlist" creates a follow if none exists, so after this test an **active** creator follow for Frank Herbert exists until the cleanup archives it. Confirm the cleanup's "Archive" click is unambiguous on that page given the merge and credit controls also present.
2. The spec dismisses rather than adds, deliberately: adding would put a Dune book in the library and change what `releases.spec.ts` and `series-pickers.spec.ts` see. Confirm dismissal leaves the library untouched.

- [ ] **Step 2: Update the ROADMAP**

Read the whole `### Other` section first so the result reads as one backlog. Amend the bullet that records slices 1 and 2 and lists the backlist workspace as open (it currently ends "**Slice 3 — the backlist workspace — remains open**…"): record that all three slices have shipped and the spec is complete.

It must say: the workspace is **inline on `/creators/:id`**, not the `/follows/:id/backlist` route the spec first described; it is a **flat filtered list, not grouped by proposed series**, because only 7.8% of 734 measured candidates carry a volume marker while 677 carry none; row actions reuse the inbox's add and dismiss paths with the full `LIBRARY_STATUSES` vocabulary, series assignment going through the work page's picker rather than an inline dropdown; and `listInboxCandidates` now filters `origin = 'sweep'`, so a deliberate deep pass — including the existing "Find missing books" on a series — is triaged on the page that asked for it rather than in the inbox.

Note as deliberately not built: the check-all button the spec's mockup showed.

Today is 2026-10-06. Slice 1 was PR #53 and slice 2 was PR #54. **Do not invent a PR number for this branch.**

- [ ] **Step 3: Typecheck and commit**

```bash
npm run typecheck
/usr/bin/git add e2e/creators.spec.ts ROADMAP.md
/usr/bin/git commit -m "test: cover pulling and triaging a creator backlist"
```

---

## Verification

- `npm test` — 568 existing plus roughly 10 new.
- `npm run typecheck` — exits 0. This is the real gate for Task 2, where deleting `AddStatus` surfaces every consumer.
- `npm run e2e` — 12 specs. The controller runs it, never a subagent.
- Every non-vacuity proof reported with its before and after: Task 1 Steps 6 and 7, Task 2 Step 7, Task 3 Steps 7 and 8.

## Out of scope

- The check-all toggle. The spec's mockup shows one; the inbox's version is client state and this list is usually short. Recorded in the ROADMAP as not built.
- Grouping candidates by proposed series, in any form. The spec's amendment explains why.
- An inline series dropdown in the workspace. `add_elsewhere` from the inbox already routes series assignment through the work page.
- Suggested author follows on the dashboard. `suggestedFollows` is series-only and extending it is independent.
- Changing `isSeriesEntry`, or anything on `/series/:id`.
