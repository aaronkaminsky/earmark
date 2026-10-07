# Author Follows (Slice 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a creator be followed, so new books by an author you read everything by arrive in the triage inbox without belonging to any series you follow.

**Architecture:** `follow.target_type` already permits `creator` and `follow_suppression` is already keyed `(target_type, target_id)`, so this needs no migration. The work is removing four places that assume a follow targets a series: the sweep's series lookup, the active-follow query, the inbox's group header, and the follows list. The sweep keeps one candidate loop — only its author list and its accept predicate differ by target type.

**Tech Stack:** React Router 8 (file-based routes), Drizzle ORM, better-sqlite3, Vitest, Playwright

**Spec:** `docs/superpowers/specs/2026-09-29-follow-model-and-recency-design.md`

**Slice scope:** slice 2 of 3. Slice 1 (the recency window and the `release` re-key) merged as PR #53. This plan does **not** build the backlist workspace, the "Find their backlist" button, or widen `AddStatus` — those are slice 3.

## Global Constraints

- **No migration.** `follow.target_type` already allows `creator`; nothing under `drizzle/` is written by this plan.
- A creator follow sweeps with `searchWorks({ author })` exactly as a series follow does, but **keeps every candidate that clears the recency window and is not already in the library, rather than passing them through `isSeriesEntry`**.
- Following an author does **not** enqueue their backlist. That is slice 3's separate, deliberate action.
- The recency window stays applied **at insert, never at display**, and must keep running before the `seenTitles` claim — see the comment at `app/lib/releases.server.ts:123-129` explaining why that order is load-bearing.
- Dismissal keeps meaning "I decided no": a dismissed row blocks re-enqueue of that book via `unique(follow_id, match_key)`.
- Every test asserting a filter or a branch must be proven non-vacuous by stubbing it out and watching it fail. **Six vacuous tests have shipped in this project**, the most recent caught in PR #52.
- Never commit or push without explicit user instruction. The executing session may commit on the feature branch; pushing is not authorised here.

## Do not touch

`nextUpWidget` (`app/lib/dashboard.server.ts:7-8`) filters `follow.targetType = 'series'` **deliberately** and must keep doing so. It passes `f.targetId` straight to `seriesProgress()`, so admitting a creator follow would hand a creator id to a function expecting a series id. This is the one place where the series filter is correct rather than an oversight.

## What already anticipated this

Two things are already creator-aware, so do not re-solve them:

- `addReleaseToLibrary` (`app/lib/releases.server.ts:240-243`) already guards `f.targetType === "series"` before writing `seriesWork`, with a comment saying why a creator follow's `targetId` must not be linked as a series.
- `follow_suppression` is keyed `(target_type, target_id)`, and `mergeCreators` already repoints both `follow` and `follow_suppression` rows for a creator.

## File structure

| file | responsibility | task |
|---|---|---|
| `app/lib/releases.server.ts` | sweep a creator follow; include creator follows in the active set | 1 |
| `app/lib/releases.server.ts` | `listInboxCandidates` returns series- or creator-headed groups | 2 |
| `app/routes/_app.releases.tsx` | render a group header that links to either target | 2 |
| `app/lib/follows.server.ts` | `getCreatorFollow`, `setCreatorFollowStatus`, `listCreatorFollows` | 3 |
| `app/routes/_app.creators_.$id.tsx` | Follow / Archive / Resume watching control | 3 |
| `app/routes/_app.follows.tsx` | list creator follows alongside series follows | 4 |
| `e2e/creators.spec.ts` | follow an author, check, see the group in the inbox | 5 |
| `ROADMAP.md` | record what shipped | 5 |

---

### Task 1: Sweep a creator follow

**Files:**
- Modify: `app/lib/releases.server.ts` — `checkFollow` (around lines 83-146) and `activeSeriesFollows` (around lines 196-199)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Produces: `checkFollow` accepts a follow whose `targetType` is `"series"` or `"creator"`. Callers pass the whole follow row; the function no longer assumes `targetId` is a series id.
- Produces: `activeFollows(db)` replaces the module-private `activeSeriesFollows(db)` and returns active follows of **both** target types. `staleActiveFollows` and `isReleaseCheckStale` build on it unchanged in shape.

- [ ] **Step 1: Write the failing tests**

`tests/releases.test.ts` already has the fixtures you need: `stub(results: WorkCandidate[])` builds a provider, and `seedDresden(db)` creates a followed "The Dresden Files" series and **returns its series id**. Append:

```ts
test("a creator follow surfaces a candidate that isSeriesEntry would have rejected", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  // A standalone with no series relationship: isSeriesEntry rejects it for a series follow
  // because its normalised title matches no known series title, but a creator follow wants
  // everything this person writes.
  const standalone: WorkCandidate = {
    provider: "stub", externalId: "SA-1", title: "An Unrelated Standalone",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };

  await runReleaseCheck(db, [stub([standalone])]);

  const rows = db.select().from(release).all();
  const creatorFollow = db.select().from(follow).all().find((f) => f.targetType === "creator")!;
  expect(rows.filter((r) => r.followId === creatorFollow.id).map((r) => r.title))
    .toContain("An Unrelated Standalone");
});

test("a creator follow is still bounded by the recency floor", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  const old: WorkCandidate = {
    provider: "stub", externalId: "SA-OLD", title: "An Old Standalone",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 2019,
  };

  await runReleaseCheck(db, [stub([old])]);

  expect(db.select().from(release).all().map((r) => r.title)).not.toContain("An Old Standalone");
});

test("a creator follow does not enqueue a book already in the library", async () => {
  const db = createTestDb();
  seedDresden(db);  // seeds "Storm Front" and "Fool Moon" as read
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  const owned: WorkCandidate = {
    provider: "stub", externalId: "SF-AGAIN", title: "Storm Front",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };

  await runReleaseCheck(db, [stub([owned])]);

  const creatorFollow = db.select().from(follow).all().find((f) => f.targetType === "creator")!;
  expect(db.select().from(release).all().filter((r) => r.followId === creatorFollow.id)).toHaveLength(0);
});

test("an archived creator follow is not swept", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "archived");
  const fresh: WorkCandidate = {
    provider: "stub", externalId: "SA-2", title: "Another Standalone",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };

  await runReleaseCheck(db, [stub([fresh])]);

  expect(db.select().from(release).all().map((r) => r.title)).not.toContain("Another Standalone");
});

test("a creator follow whose creator was deleted is skipped without throwing", async () => {
  const db = createTestDb();
  seedDresden(db);
  db.insert(follow).values({ targetType: "creator", targetId: 999999, status: "active" }).run();
  const fresh: WorkCandidate = {
    provider: "stub", externalId: "SA-3", title: "Orphan Follow Book",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };

  const stats = await runReleaseCheck(db, [stub([fresh])]);

  expect(stats.failures).toBe(0);
});
```

Add `creator` to the `../app/db/schema` import at the top of the file, and `setCreatorFollowStatus` to the `../app/lib/follows.server` import. **Task 3 creates `setCreatorFollowStatus`** — if it does not exist yet when you start, create it in `app/lib/follows.server.ts` exactly as Task 3 specifies and say so in your report; Task 3's implementer will then find it already present:

```ts
export function getCreatorFollow(db: Db, creatorId: number) {
  const [row] = db.select().from(follow)
    .where(and(eq(follow.targetType, "creator"), eq(follow.targetId, creatorId))).all();
  return row ?? null;
}

export function setCreatorFollowStatus(db: Db, creatorId: number, status: FollowStatus): void {
  const existing = getCreatorFollow(db, creatorId);
  if (existing) {
    db.update(follow).set({ status, updatedAt: new Date().toISOString() })
      .where(eq(follow.id, existing.id)).run();
  } else {
    db.insert(follow).values({ targetType: "creator", targetId: creatorId, status }).run();
  }
}
```

- [ ] **Step 2: Run them and watch the right ones fail**

Run: `npx vitest run tests/releases.test.ts`
Expected: the first test FAILS (creator follows are not swept at all today, so the standalone never appears). The recency, already-owned, archived and orphan tests may already pass vacuously — they assert absence, and nothing is swept today. They become meaningful once Step 3 lands; keep them.

- [ ] **Step 3: Make the sweep target-type aware**

In `app/lib/releases.server.ts`, add `creator` to the `../db/schema` import.

Change `checkFollow`'s signature so it receives the target type, and replace its series lookup with a branch that computes three things — the authors to search, the known titles, and the accept predicate:

```ts
async function checkFollow(
  db: Db,
  f: { id: number; targetType: string; targetId: number },
  providers: MetadataProvider[],
  opts: { backlist?: boolean; initialState?: "new" | "seen" } = {},
): Promise<CheckResult> {
  // A series follow asks "anything new in this series?" and filters candidates through
  // isSeriesEntry, which guesses at membership because no provider exposes it. A creator
  // follow asks "anything new by this person?", which needs no guessing -- so it accepts
  // everything the shared loop below does not reject for recency or for already being owned.
  let authors: string[];
  let knownTitles: string[];
  let accept: (c: WorkCandidate) => boolean;
  if (f.targetType === "creator") {
    const [c] = db.select().from(creator).where(eq(creator.id, f.targetId)).all();
    if (!c) return { found: 0, unavailable: [] };
    authors = [c.name];
    knownTitles = [];
    accept = () => true;
  } else {
    const [s] = db.select().from(series).where(eq(series.id, f.targetId)).all();
    if (!s) return { found: 0, unavailable: [] };
    authors = seriesAuthors(db, s.id);
    knownTitles = seriesWorkTitles(db, s.id);
    accept = (c) => isSeriesEntry(c, s, authors, knownTitles);
  }
```

Then in the candidate loop replace the `isSeriesEntry` call with the predicate:

```ts
    if (!accept(c)) continue;
```

Leave every other guard in the loop exactly as it is — `seen`, the recency check, `seenTitles`, and both `findWorkByMatchKey` calls. In particular **do not move the recency check**; the comment above it records why its position is load-bearing.

- [ ] **Step 4: Include creator follows in the active set**

Replace `activeSeriesFollows` with `activeFollows`, dropping only the target-type filter:

```ts
function activeFollows(db: Db) {
  return db.select().from(follow).where(eq(follow.status, "active")).all();
}
```

Update `staleActiveFollows` and `runReleaseCheck` to call `activeFollows`. Grep for `activeSeriesFollows` and confirm no caller remains.

**Do not change `nextUpWidget` in `app/lib/dashboard.server.ts`** — its `targetType = 'series'` filter is correct, because it passes `f.targetId` to `seriesProgress()`.

- [ ] **Step 5: Run the tests and watch them pass**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS, including the previously failing creator-follow test.

- [ ] **Step 6: Prove the accept predicate is not vacuous**

Temporarily change the creator branch's `accept = () => true;` to `accept = (c) => isSeriesEntry(c, { name: "x", mediaType: "book" }, authors, knownTitles);`. Run `npx vitest run tests/releases.test.ts`. Expected: the "surfaces a candidate that isSeriesEntry would have rejected" test FAILS. Restore and confirm it passes. Report both results — if it passes either way, the test is not proving the branch.

- [ ] **Step 7: Prove the archived test is not vacuous**

Temporarily change `activeFollows` to drop its `status` filter (`db.select().from(follow).all()`). Run the suite. Expected: the "an archived creator follow is not swept" test FAILS. Restore and confirm. Report both results.

- [ ] **Step 8: Full suite and typecheck**

Run: `npm test` then `npm run typecheck`
Expected: 552 existing + 5 new = 557 passing, typecheck exits 0. If any *other* existing test fails, report it rather than adjusting it — a follow query that now admits creator follows may reach somewhere this plan did not predict.

- [ ] **Step 9: Commit**

```bash
/usr/bin/git add app/lib/releases.server.ts app/lib/follows.server.ts tests/releases.test.ts
/usr/bin/git commit -m "feat: sweep creator follows for new releases"
```

---

### Task 2: Creator-headed groups in the inbox

**Files:**
- Modify: `app/lib/releases.server.ts` — `listInboxCandidates` (around lines 345-357), and the `InboxCandidate` type above it
- Modify: `app/routes/_app.releases.tsx` — the `InboxGroup` type (line 19), the loader's grouping (lines 29-38), and `GroupBlock`'s header (lines 103-109)
- Test: `tests/releases.test.ts`, `tests/routes.releases.test.ts`

**Interfaces:**
- Consumes: creator follows exist and are swept (Task 1).
- Produces: `InboxCandidate` replaces `seriesId: number; seriesName: string` with `targetType: "series" | "creator"; targetId: number; targetName: string`. `app/routes/_app.releases.tsx` consumes those three fields.

- [ ] **Step 1: Write the failing tests**

Append to `tests/releases.test.ts`:

```ts
test("listInboxCandidates returns both series-headed and creator-headed rows", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  const year = new Date().getUTCFullYear();

  await runReleaseCheck(db, [stub([
    { provider: "stub", externalId: "IN-1", title: "Twelve Months", authors: ["Jim Butcher"],
      isbns: [], seriesName: "The Dresden Files", firstPublicationYear: year },
    { provider: "stub", externalId: "IN-2", title: "A Lone Standalone", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: year },
  ])]);

  const rows = listInboxCandidates(db);
  const byType = new Map(rows.map((r) => [r.targetType, r]));
  expect(byType.get("series")?.targetName).toBe("The Dresden Files");
  expect(byType.get("series")?.targetId).toBe(sid);
  expect(byType.get("creator")?.targetName).toBe("Jim Butcher");
  expect(byType.get("creator")?.targetId).toBe(butcher.id);
});

test("listInboxCandidates drops no row when a follow's target name is missing", () => {
  const db = createTestDb();
  seedDresden(db);
  const [f] = db.select().from(follow).all();
  db.insert(release).values({
    followId: f.id, title: "Orphan Row", provider: "stub", providerRef: "OR-1",
    matchKey: matchKey("Orphan Row"), state: "new",
  }).run();
  db.update(follow).set({ targetId: 999999 }).where(eq(follow.id, f.id)).run();

  // A LEFT JOIN must be used, not an inner one: a row whose target vanished still needs
  // triaging, and silently hiding it would leave work the user can never see or clear.
  expect(listInboxCandidates(db).map((r) => r.title)).toContain("Orphan Row");
});
```

Add `listInboxCandidates` and `matchKey` to the imports if absent.

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run tests/releases.test.ts`
Expected: both FAIL — the first because `targetType`/`targetName` do not exist, the second because the current query inner-joins `series`.

- [ ] **Step 3: Rewrite the query and the type**

Replace `InboxCandidate`'s two series fields and the query's join:

```ts
export type InboxCandidate = {
  id: number; title: string; publicationDate: string | null; provider: string;
  language: string | null; state: "new" | "seen";
  followId: number; targetType: "series" | "creator"; targetId: number; targetName: string;
};
```

```ts
export function listInboxCandidates(db: Db): InboxCandidate[] {
  return db.$client.prepare(
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.state, r.language,
            f.id followId, f.target_type targetType, f.target_id targetId,
            COALESCE(s.name, c.name, '(unknown)') targetName,
            json_extract(r.raw_data, '$.authors[0]') author
     FROM release r
     JOIN follow f ON f.id = r.follow_id
     LEFT JOIN series s ON f.target_type = 'series' AND s.id = f.target_id
     LEFT JOIN creator c ON f.target_type = 'creator' AND c.id = f.target_id
     WHERE r.state IN ('new','seen')
     ORDER BY r.publication_date IS NULL, r.publication_date DESC,
              r.created_at DESC, r.id DESC`,
  ).all() as InboxCandidate[];
}
```

Both joins are LEFT and the name is `COALESCE`d so a row whose target vanished still reaches the inbox. An inner join would hide work the user can never clear.

- [ ] **Step 4: Update the inbox route**

In `app/routes/_app.releases.tsx`:

```ts
type InboxGroup = {
  followId: number; targetType: "series" | "creator"; targetId: number;
  targetName: string; rows: InboxCandidate[];
};
```

In the loader's grouping, replace the three series fields with the three target fields, keeping the existing sort (`b.rows.length - a.rows.length || a.targetName.localeCompare(b.targetName)`).

In `GroupBlock`'s header, make the link target depend on the type:

```tsx
        <Link
          to={group.targetType === "creator" ? `/creators/${group.targetId}` : `/series/${group.targetId}`}
          className="hover:text-orange-600 dark:hover:text-orange-400"
        >
          {group.targetName}
        </Link>{" "}
```

Also update the two `aria-label`s that interpolate the group name (`Select all in ${group.seriesName}` becomes `Select all in ${group.targetName}`). Grep the file for `seriesName` and `seriesId` and confirm none remain.

- [ ] **Step 5: Write a route test for the creator group**

Append to `tests/routes.releases.test.ts`, following that file's existing style (it shares one `:memory:` database across the file via `getDb()`, so give any manual `release` insert a `matchKey` computed with `matchKey(...)`, never a hardcoded string):

```ts
test("the inbox groups a creator follow under the creator's name and links to the creator", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Followed Author" }).returning().all();
  const [f] = db.insert(follow).values({
    targetType: "creator", targetId: c.id, status: "active",
  }).returning().all();
  db.insert(release).values({
    followId: f.id, title: "Authored Thing", provider: "stub", providerRef: "AT-1",
    matchKey: matchKey("Authored Thing", "Followed Author"), state: "new",
    rawData: JSON.stringify({
      provider: "stub", externalId: "AT-1", title: "Authored Thing",
      authors: ["Followed Author"], isbns: [],
    }),
  }).run();

  const { loader } = await import("../app/routes/_app.releases");
  const def = await (loader as any)({ request: await authedRequest("http://x/releases") });
  const group = def.groups.find((g: any) => g.followId === f.id);
  expect(group.targetType).toBe("creator");
  expect(group.targetName).toBe("Followed Author");
  expect(group.targetId).toBe(c.id);
});
```

Add `creator` to that file's schema import if absent.

- [ ] **Step 6: Run the tests and watch them pass**

Run: `npx vitest run tests/releases.test.ts tests/routes.releases.test.ts`
Expected: PASS.

- [ ] **Step 7: Prove the LEFT JOIN test is not vacuous**

Temporarily change `LEFT JOIN series` to `JOIN series` and re-run. Expected: the "drops no row when a follow's target name is missing" test FAILS. Restore and confirm it passes. Report both results.

- [ ] **Step 8: Full suite and typecheck**

Run: `npm test` then `npm run typecheck`
Expected: all passing, typecheck exits 0. `npm run typecheck` is the real gate here — renaming the `InboxCandidate` fields will surface every consumer that still reads the old names.

- [ ] **Step 9: Commit**

```bash
/usr/bin/git add app/lib/releases.server.ts app/routes/_app.releases.tsx tests/releases.test.ts tests/routes.releases.test.ts
/usr/bin/git commit -m "feat: show creator-headed groups in the triage inbox"
```

---

### Task 3: Follow a creator from its page

**Files:**
- Modify: `app/lib/follows.server.ts` — add the creator helpers (if Task 1 has not already added them)
- Modify: `app/routes/_app.creators_.$id.tsx` — loader, `follow` intent, and the control
- Test: `tests/follows.test.ts`, `tests/routes.creators-detail.test.ts`

**Interfaces:**
- Produces: `getCreatorFollow(db, creatorId)` returns the follow row or `null`; `setCreatorFollowStatus(db, creatorId, status)` upserts it. Both mirror `getSeriesFollow` / `setSeriesFollowStatus` exactly.
- Produces: the route's loader returns `follow: { id: number; status: FollowStatus } | null` alongside what it already returns.

- [ ] **Step 1: Write the failing helper tests**

Append to `tests/follows.test.ts`, matching its existing style:

```ts
test("setCreatorFollowStatus creates then updates one row", () => {
  const db = createTestDb();
  const [c] = db.insert(creator).values({ name: "Followed Author" }).returning().all();

  setCreatorFollowStatus(db, c.id, "active");
  expect(getCreatorFollow(db, c.id)?.status).toBe("active");

  setCreatorFollowStatus(db, c.id, "archived");
  expect(getCreatorFollow(db, c.id)?.status).toBe("archived");
  expect(db.select().from(follow).all().filter((f) => f.targetType === "creator")).toHaveLength(1);
});

test("a creator follow and a series follow with the same numeric id are distinct", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Shared Id Series" }).returning().all();
  const [c] = db.insert(creator).values({ name: "Shared Id Creator" }).returning().all();
  // Both tables autoincrement from 1, so a creator and a series routinely share an id.
  // follow is keyed (target_type, target_id), and this proves the type half is load-bearing.
  setSeriesFollowStatus(db, s.id, "active");
  setCreatorFollowStatus(db, c.id, "archived");

  expect(getSeriesFollow(db, s.id)?.status).toBe("active");
  expect(getCreatorFollow(db, c.id)?.status).toBe("archived");
});
```

- [ ] **Step 2: Run them and watch them fail (or pass, if Task 1 added the helpers)**

Run: `npx vitest run tests/follows.test.ts`
Expected: FAIL with "setCreatorFollowStatus is not a function" — unless Task 1 already added the helpers, in which case these pass and you say so in your report.

- [ ] **Step 3: Add the helpers**

In `app/lib/follows.server.ts`, directly below `setSeriesFollowStatus`:

```ts
export function getCreatorFollow(db: Db, creatorId: number) {
  const [row] = db.select().from(follow)
    .where(and(eq(follow.targetType, "creator"), eq(follow.targetId, creatorId))).all();
  return row ?? null;
}

export function setCreatorFollowStatus(db: Db, creatorId: number, status: FollowStatus): void {
  const existing = getCreatorFollow(db, creatorId);
  if (existing) {
    db.update(follow).set({ status, updatedAt: new Date().toISOString() })
      .where(eq(follow.id, existing.id)).run();
  } else {
    db.insert(follow).values({ targetType: "creator", targetId: creatorId, status }).run();
  }
}
```

- [ ] **Step 4: Write the failing route test**

Append to `tests/routes.creators-detail.test.ts`. That file uses **dynamic imports inside test bodies** (`await import(...)`) and already has two helpers you must reuse rather than reinvent: `authedRequest(url, init?)`, and `post(id: number, fields: Record<string, string>)` which builds the FormData, imports the action, and passes `params: { id: String(id) }` for you. Note that the file's `beforeAll` sets `DATABASE_PATH = ":memory:"`, so `getDb()` is one shared database for the whole file — use `getDb()`, not `createTestDb()`, to see what the route sees.

```ts
test("follow intent follows, archives, and resumes a creator", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Button Author" }).returning().all();

  const res = await post(c.id, { intent: "follow", status: "active" });
  expect(res.status).toBe(302);
  expect(getCreatorFollow(db, c.id)?.status).toBe("active");

  const { loader } = await import("../app/routes/_app.creators_.$id");
  const def = await (loader as any)({
    request: await authedRequest(`http://x/creators/${c.id}`), params: { id: String(c.id) },
  });
  expect(def.follow?.status).toBe("active");

  await post(c.id, { intent: "follow", status: "archived" });
  expect(getCreatorFollow(db, c.id)?.status).toBe("archived");

  await post(c.id, { intent: "follow", status: "active" });
  expect(getCreatorFollow(db, c.id)?.status).toBe("active");
  expect(db.select().from(follow).all().filter((f) => f.targetType === "creator")).toHaveLength(1);
});

test("follow intent rejects a bad status and an unknown creator", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Guard Author" }).returning().all();

  await expect(post(c.id, { intent: "follow", status: "nonsense" }))
    .rejects.toMatchObject({ status: 400 });
  await expect(post(999999, { intent: "follow", status: "active" }))
    .rejects.toMatchObject({ status: 404 });
});
```

Check how that file's existing tests assert on thrown `Response`s and match their idiom — if they use a different form than `rejects.toMatchObject`, use theirs and say so in your report.

- [ ] **Step 5: Run it and watch it fail**

Run: `npx vitest run tests/routes.creators-detail.test.ts`
Expected: FAIL — there is no `follow` intent on this route.

- [ ] **Step 6: Add the intent and the loader field**

In `app/routes/_app.creators_.$id.tsx`, import the helpers and `FOLLOW_STATUSES`:

```ts
import { FOLLOW_STATUSES, getCreatorFollow, setCreatorFollowStatus, type FollowStatus } from "../lib/follows.server";
```

Add `follow: getCreatorFollow(db, id)` to what the loader returns.

In the action, add a branch mirroring the series page's (`app/routes/_app.series_.$id.tsx:64-74`) — validate the status against `FOLLOW_STATUSES`, confirm the creator exists, then upsert:

```ts
  if (intent === "follow") {
    const status = String(form.get("status"));
    if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) {
      throw new Response("bad status", { status: 400 });
    }
    const [row] = db.select().from(creator).where(eq(creator.id, id)).all();
    if (!row) throw new Response("creator not found", { status: 404 });
    setCreatorFollowStatus(db, id, status as FollowStatus);
    return redirect(`/creators/${id}`);
  }
```

Place it alongside the route's existing intents, following whatever per-branch pattern they already use for obtaining `db` and `id`.

- [ ] **Step 7: Add the control**

Render the three-state control, copying the shape from `app/routes/_app.series_.$id.tsx:238-256` so the two pages behave identically:

```tsx
      <Form method="post" className="mb-6 flex items-center gap-2">
        <input type="hidden" name="intent" value="follow" />
        {follow?.status === "active" ? (
          <>
            <input type="hidden" name="status" value="archived" />
            <Button type="submit" variant="secondary">Archive</Button>
          </>
        ) : follow ? (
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
      </Form>
```

Destructure `follow` from the loader data. The button labels must be exactly "Follow", "Archive" and "Resume watching" — the e2e spec in Task 5 clicks them by text, and `page.click` is **not** strict by default, so a label that collides with another control on the page would be silently mis-clicked.

- [ ] **Step 8: Run the tests and watch them pass**

Run: `npx vitest run tests/follows.test.ts tests/routes.creators-detail.test.ts`
Expected: PASS.

- [ ] **Step 9: Prove the status guard is not vacuous**

Temporarily delete the `FOLLOW_STATUSES` check from the new branch. Run `npx vitest run tests/routes.creators-detail.test.ts`. Expected: the "rejects a bad status" test FAILS. Restore and confirm. Report both results.

- [ ] **Step 10: Full suite and typecheck**

Run: `npm test` then `npm run typecheck`
Expected: all passing, typecheck exits 0.

- [ ] **Step 11: Commit**

```bash
/usr/bin/git add app/lib/follows.server.ts app/routes/_app.creators_.$id.tsx tests/follows.test.ts tests/routes.creators-detail.test.ts
/usr/bin/git commit -m "feat: follow, archive and resume a creator from its page"
```

---

### Task 4: List creator follows on /follows

**Files:**
- Modify: `app/lib/follows.server.ts` — add `listCreatorFollows`
- Modify: `app/routes/_app.follows.tsx` — loader and list rendering
- Test: `tests/follows.test.ts`, `tests/routes.follows.test.ts`

**Why this is in scope:** the spec's slice-2 section names only the Follow button and the `listInboxCandidates` change. This task is a deliberate addition: without it, `/follows` runs a check that sweeps creator follows while refusing to list them, and the only way to archive an author is to remember which creator page you followed from. A page titled "Follows" showing half the follows is a wart, and the fix is one query plus the row rendering that already exists.

**Interfaces:**
- Consumes: `getCreatorFollow` / `setCreatorFollowStatus` (Task 3).
- Produces: `listCreatorFollows(db)` returning `{ id, lastCheckedAt, creatorId, creatorName }[]`, shaped to mirror `listSeriesFollows`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/follows.test.ts`:

```ts
test("listCreatorFollows returns active creator follows only, by name", () => {
  const db = createTestDb();
  const [zoe] = db.insert(creator).values({ name: "Zoe Author" }).returning().all();
  const [amy] = db.insert(creator).values({ name: "Amy Author" }).returning().all();
  const [gone] = db.insert(creator).values({ name: "Archived Author" }).returning().all();
  setCreatorFollowStatus(db, zoe.id, "active");
  setCreatorFollowStatus(db, amy.id, "active");
  setCreatorFollowStatus(db, gone.id, "archived");

  expect(listCreatorFollows(db).map((r) => r.creatorName)).toEqual(["Amy Author", "Zoe Author"]);
});

test("listCreatorFollows does not return series follows", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "A Series" }).returning().all();
  setSeriesFollowStatus(db, s.id, "active");

  expect(listCreatorFollows(db)).toHaveLength(0);
});
```

Note the first test's fixture: "Amy" sorts before "Zoe" but is inserted second, so a pass proves the `ORDER BY` rather than insertion order. Keep that property.

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run tests/follows.test.ts`
Expected: FAIL with "listCreatorFollows is not a function".

- [ ] **Step 3: Add the query**

In `app/lib/follows.server.ts`, below `listSeriesFollows`:

```ts
export function listCreatorFollows(db: Db) {
  return db.$client.prepare(
    `SELECT f.id, f.last_checked_at lastCheckedAt, c.id creatorId, c.name creatorName
     FROM follow f JOIN creator c ON c.id = f.target_id
     WHERE f.target_type = 'creator' AND f.status = 'active'
     ORDER BY c.name`,
  ).all() as { id: number; lastCheckedAt: string | null; creatorId: number; creatorName: string }[];
}
```

- [ ] **Step 4: Write the failing route test**

Append to `tests/routes.follows.test.ts`, in that file's existing style:

```ts
test("the follows page lists creator follows alongside series follows", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Listed Author" }).returning().all();
  setCreatorFollowStatus(db, c.id, "active");

  const { loader } = await import("../app/routes/_app.follows");
  const def = await (loader as any)({ request: await authedRequest("http://x/follows") });

  expect(def.creatorRows.map((r: any) => r.creatorName)).toContain("Listed Author");
});
```

- [ ] **Step 5: Run it and watch it fail**

Run: `npx vitest run tests/routes.follows.test.ts`
Expected: FAIL — the loader returns no `creatorRows`.

- [ ] **Step 6: Render them**

In `app/routes/_app.follows.tsx`, import `listCreatorFollows` and return `creatorRows: listCreatorFollows(db)` from the loader alongside `rows`.

The existing `status` action already takes a `followId` and works for any follow regardless of target type, so **no action change is needed** — verify that by reading it rather than assuming.

Render the creator follows as a second list below the series one, reusing the same `<li>` shape, linking to `/creators/${r.creatorId}` and labelling the section so the two are distinguishable:

```tsx
      {creatorRows.length > 0 ? (
        <>
          <h2 className="mt-6 mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">Authors</h2>
          <ul className="space-y-2">
            {creatorRows.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 text-sm shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
              >
                <span>
                  <Link to={`/creators/${r.creatorId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.creatorName}</Link>
                  {r.lastCheckedAt ? <span className="ml-2 text-gray-500 dark:text-gray-400">checked {r.lastCheckedAt.slice(0, 10)}</span> : null}
                </span>
                <Form method="post">
                  <input type="hidden" name="intent" value="status" />
                  <input type="hidden" name="followId" value={r.id} />
                  <input type="hidden" name="status" value="archived" />
                  <Button type="submit" variant="secondary">Archive</Button>
                </Form>
              </li>
            ))}
          </ul>
        </>
      ) : null}
```

Place it after the existing series `<ul>` and before the empty state. The empty state's condition must now account for both lists: it should show only when `rows.length === 0 && creatorRows.length === 0`.

- [ ] **Step 7: Run the tests and watch them pass**

Run: `npx vitest run tests/follows.test.ts tests/routes.follows.test.ts`
Expected: PASS.

- [ ] **Step 8: Full suite and typecheck**

Run: `npm test` then `npm run typecheck`
Expected: all passing, typecheck exits 0.

- [ ] **Step 9: Commit**

```bash
/usr/bin/git add app/lib/follows.server.ts app/routes/_app.follows.tsx tests/follows.test.ts tests/routes.follows.test.ts
/usr/bin/git commit -m "feat: list creator follows on the follows page"
```

---

### Task 5: Browser coverage and the ROADMAP

**Files:**
- Modify: `e2e/creators.spec.ts`
- Modify: `ROADMAP.md`

**Do not run the e2e suite.** It rebuilds and serves the app; the controller runs it and feeds results back. Write the spec, run `npm run typecheck`, commit, report.

- [ ] **Step 1: Append the e2e spec**

The fixture provider (`app/providers/fixture.server.ts`, active when `FIXTURE_PROVIDERS=1`) returns books by "Steven Brust" with **no** `firstPublicationYear`, so they clear the recency floor by failing open. Append to `e2e/creators.spec.ts`:

```ts
test("follow an author, then see their group in the triage inbox", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // The creators index renders a TABLE, not a list, so reach the row by its link role —
  // the same way the "browse creators, open one, rename it" spec above already does it.
  await page.click("nav >> text=Creators");
  await page.waitForURL(/\/creators/);
  await page.fill('input[name="q"]', "Brust");
  await page.click("button:has-text('Search')");
  const row = page.getByRole("link", { name: "Steven Brust", exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await page.waitForURL(/\/creators\/\d+/);
  const creatorUrl = page.url();

  try {
    await page.click("button:has-text('Follow')");
    await expect(page.locator("button", { hasText: "Archive" })).toBeVisible();

    await page.goto("/follows");
    await expect(page.locator("li", { hasText: "Steven Brust" })).toBeVisible();
    await page.click("button:has-text('Check for new releases')");
    await page.waitForURL(/\/releases/);

    // The group header is the creator's name and links to the creator, not to a series.
    await expect(page.locator("h2 a", { hasText: "Steven Brust" })).toBeVisible();
  } finally {
    // Leave the follow archived so releases.spec.ts, which runs later against the same
    // shared database, does not inherit an extra active follow and extra inbox groups.
    try {
      await page.goto(creatorUrl);
      await page.click("button:has-text('Archive')");
    } catch {
      // Cleanup-only failure must not replace a real assertion error above.
    }
  }

  // An archived follow still exists, so the control offers "Resume watching" -- NOT "Follow",
  // which appears only when no follow row exists at all. Asserting this proves the cleanup
  // actually archived rather than silently failing.
  await expect(page.locator("button", { hasText: "Resume watching" })).toBeVisible();
});
```

If a selector does not match the markup Tasks 2-4 produced, fix it and say what you changed — but do not restructure the test or weaken an assertion. Note that `e2e` specs run alphabetically against one shared database with `workers: 1`, and `creators.spec.ts` runs **before** `releases.spec.ts`, which is why the cleanup matters.

- [ ] **Step 2: Update the ROADMAP**

Read the whole `### Other` section first so the result reads as one backlog, not a changelog. Amend the bullet that currently records slice 1 and lists author follows as open: record that author follows have shipped — a Follow / Archive / Resume watching control on `/creators/:id`, the sweep handling `target_type = 'creator'` by searching the creator's name and keeping everything that clears recency and is not already owned (rather than guessing at series membership), creator-headed groups in the inbox, and creator follows listed on `/follows`. State that **the backlist workspace remains open as slice 3**, reached from "Find their backlist" on `/creators/:id` and the existing "Find missing books" on `/series/:id`, both inserting with `origin = 'backlist'` so results never touch the triage inbox — and that slice 3 is also where `AddStatus` widens to the full `LibraryStatus` vocabulary.

Today is 2026-10-02. Slice 1 was PR #53. **Do not invent a PR number for this branch.**

- [ ] **Step 3: Typecheck and commit**

```bash
npm run typecheck
/usr/bin/git add e2e/creators.spec.ts ROADMAP.md
/usr/bin/git commit -m "test: cover following an author end to end"
```

---

## Verification

- `npm test` — 552 existing plus roughly 13 new.
- `npm run typecheck` — exits 0. This is the real gate for Task 2, where renaming `InboxCandidate`'s fields surfaces every stale consumer.
- `npm run e2e` — 11 specs (10 existing plus the new one). The suite takes about 16 seconds; the controller runs it, never a subagent, because it rebuilds and serves the app.
- Every non-vacuity proof reported with its before and after: Task 1 Steps 6 and 7, Task 2 Step 7, Task 3 Step 9.

## Out of scope

- The backlist workspace at `/follows/:id/backlist`, "Find their backlist", and widening `AddStatus` to the full `LibraryStatus` vocabulary. Slice 3.
- Suggested author follows on the dashboard. `suggestedFollows` is series-only; extending it is worthwhile but independent.
- Changing how `isSeriesEntry` decides for series follows.
- Undo for dismissals or for a follow.
