# Find Missing Series Books Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a series page ask providers "what else belongs here?" on demand, review the answers as checkboxes, and add or dismiss them in bulk — and fix the staleness bug that left newly-followed series unchecked for up to seven days.

**Architecture:** No new pipeline. `checkFollow` already searches by the series' authors, filters, skips anything in the library, and writes `release` rows; `addReleaseToLibrary` already ingests one into the series. This adds a manual trigger, a review UI in series context, one validated filter, and a per-follow staleness predicate.

**Tech Stack:** React Router 7 (SSR, framework mode), React 19, Drizzle ORM over better-sqlite3, Vitest for unit/route tests, Playwright for e2e, Tailwind.

Spec: `docs/superpowers/specs/2026-08-02-find-missing-series-books-design.md`

## Global Constraints

- **Never compare an ISO timestamp against SQLite's `datetime()`.** `follow.last_checked_at` is written with `new Date().toISOString()` → `2026-07-30T16:29:46.814Z`; `datetime('now','-7 days')` → `2026-07-30 16:29:46`. String comparison breaks on the `T`-vs-space at index 10. Build every cutoff in JavaScript.
- **Only filters validated against the real library may exist.** `^(the )?book of ` and ` & ` were tested and rejected — they drop 14 real books (`Locke & Key` vols 2/4/5/6, `Pokémon Omega Ruby & Alpha Sapphire, Vol. 5`, `Legends & Lattes`, `Once & Future`, …) to save one row of review. Do not add them. Do not add a foreign-title regex; `resolveCandidateLanguage` is the validated language signal.
- **Nothing is pre-ticked**, and neither bulk submit button is ever `disabled` — without hydration the count is always 0 and a disabled button would be permanently dead. The empty-selection no-op covers that click.
- **All-or-nothing.** Batch add and batch dismiss validate every id, then write, inside one `db.transaction`.
- **Style.** Match surrounding code: no comments on code you did not change, no type annotations beyond what the file already uses, `Button`/`Input`/`Select` components rather than raw elements (raw `<input type="checkbox">` is correct), dark-mode classes on every colour.
- **Commands.** `npm test`, `npm run typecheck`, `npm run e2e`. Run from the worktree root.

---

### Task 1: Per-follow staleness

**Files:**
- Modify: `app/lib/releases.server.ts` (`runReleaseCheck` :107-129, `isReleaseCheckStale` :139-142)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Produces: `runReleaseCheck(db, providers, opts?: { onlyStale?: boolean })` — the background sweep passes `{ onlyStale: true }`; the manual "Check now" button keeps the default and checks every active follow. `isReleaseCheckStale(db)` now means "at least one active follow is due".

- [ ] **Step 1: Write the failing tests**

Add to `tests/releases.test.ts`. The file already imports `follow`, `jobRun`, `release`, `series`, `createTestDb`, `runReleaseCheck`, `isReleaseCheckStale`, `maybeStartBackgroundReleaseCheck`, and defines `stub()` and `seedDresden()` — reuse them.

```ts
test("a never-checked follow is stale even right after a completed run", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([])]);
  expect(isReleaseCheckStale(db)).toBe(false);

  // A series followed after that run — the Dragaera bug: last_checked_at IS NULL.
  const [s2] = db.insert(series).values({ name: "Newly Followed", mediaType: "book" }).returning().all();
  setSeriesFollowStatus(db, s2.id, "active");

  expect(isReleaseCheckStale(db)).toBe(true);
  expect(sid).toBeGreaterThan(0);
});

test("staleness is per follow, not global", async () => {
  const db = createTestDb();
  seedDresden(db);
  const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
  const [f] = db.select().from(follow).all();

  db.update(follow).set({ lastCheckedAt: iso(3) }).where(eq(follow.id, f.id)).run();
  expect(isReleaseCheckStale(db)).toBe(false);

  db.update(follow).set({ lastCheckedAt: iso(8) }).where(eq(follow.id, f.id)).run();
  expect(isReleaseCheckStale(db)).toBe(true);
});

test("onlyStale skips fresh follows; the default checks everything", async () => {
  const db = createTestDb();
  seedDresden(db);
  await runReleaseCheck(db, [stub([])]);

  const skipped = await runReleaseCheck(db, [stub([])], { onlyStale: true });
  expect(skipped.checked).toBe(0);

  // The manual "Check now" button must still work on a freshly-checked follow.
  const forced = await runReleaseCheck(db, [stub([])]);
  expect(forced.checked).toBe(1);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
npm test -- tests/releases.test.ts
```

Expected: the first two FAIL on the `isReleaseCheckStale` assertions (it still reads `job_run`); the third FAILs because `runReleaseCheck` takes no third argument.

- [ ] **Step 3: Write the implementation**

In `app/lib/releases.server.ts`, replace `isReleaseCheckStale` (`:139-142`) with:

```ts
const CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

function staleActiveFollows(db: Db) {
  const cutoff = new Date(Date.now() - CHECK_INTERVAL_MS).toISOString();
  return db.select().from(follow)
    .where(and(eq(follow.targetType, "series"), eq(follow.status, "active"))).all()
    .filter((f) => !f.lastCheckedAt || f.lastCheckedAt < cutoff);
}

export function isReleaseCheckStale(db: Db): boolean {
  return staleActiveFollows(db).length > 0;
}
```

The cutoff is built in JavaScript and both sides of the comparison are ISO strings — see the Global Constraints note.

Then in `runReleaseCheck` (`:107`), change the signature and the follow selection:

```ts
export async function runReleaseCheck(
  db: Db,
  providers: MetadataProvider[],
  opts: { onlyStale?: boolean } = {},
): Promise<ReleaseCheckStats> {
```

and replace the `const active = …` query (`:111-112`) with:

```ts
    const active = opts.onlyStale
      ? staleActiveFollows(db)
      : db.select().from(follow)
          .where(and(eq(follow.targetType, "series"), eq(follow.status, "active"))).all();
```

Finally, in `maybeStartBackgroundReleaseCheck` (`:152-156`), pass the flag so the sweep only touches due follows:

```ts
  void runReleaseCheck(db, providers, { onlyStale: true }).catch((e) => console.error("release check failed:", e));
```

Leave `lastReleaseCheckAt` alone — the dashboard's "last checked" line is about the sweep, not any one series.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npm test -- tests/releases.test.ts
```

Expected: PASS, including the pre-existing staleness tests. Two of them are worth watching:

- `"maybeStartBackgroundReleaseCheck starts only when stale and not running"` — after the sweep runs, the single follow is fresh, so `isReleaseCheckStale` is false and the third call still returns false.
- `"runReleaseCheck inserts a release for an unknown series entry"` asserts `isReleaseCheckStale(db)` is `false` after a run — still true for the same reason.

If a pre-existing test fails, read it before changing anything and report what it pins.

- [ ] **Step 5: Check the empty-follows edge**

With no active follows at all, `isReleaseCheckStale` now returns `false` where the old job-run version returned `true`. Confirm no test depends on the old behaviour:

```bash
rg -n "isReleaseCheckStale|maybeStartBackgroundReleaseCheck" tests/
```

If one does, report it rather than editing it — the controller decides.

- [ ] **Step 6: Typecheck, full suite, commit**

```bash
npm run typecheck && npm test
git add app/lib/releases.server.ts tests/releases.test.ts
git commit -m "fix: check follows on a per-follow schedule instead of a global one"
```

---

### Task 2: Variant-title dedupe

**Files:**
- Modify: `app/lib/releases.server.ts` (`checkFollow` :82-102)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Consumes: `stripParentheticals` (`releases.server.ts:21`) and `normalizeSeriesName` (`app/lib/normalize.ts:40`), both already imported in this file.
- Produces: no new exports. `checkFollow` emits at most one release per normalized, parenthetical-stripped title.

- [ ] **Step 1: Write the failing tests**

```ts
test("candidates that differ only by parenthetical or case collapse to one release", async () => {
  const db = createTestDb();
  seedDresden(db);
  const variants: WorkCandidate[] = [
    { provider: "stub", externalId: "V1", title: "Dragon", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 1998 },
    { provider: "stub", externalId: "V2", title: "Dragon (Vlad)", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 2006 },
    { provider: "stub", externalId: "V3", title: "DRAGON", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 1999 },
    { provider: "stub", externalId: "V4", title: "Issola", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 2001 },
  ];
  const stats = await runReleaseCheck(db, [stub(variants)]);
  expect(stats.found).toBe(2);
  expect(db.select().from(release).all().map((r) => r.title).sort()).toEqual(["Dragon", "Issola"]);
});

// Guards the filters that were tested against the real library and rejected. Both of these
// are real books in the library (Locke & Key vol 4; The book of hidden things). Reintroducing
// an omnibus regex on "book of" or " & " would drop 14 real books to save one row of review.
test("titles containing ' & ' or starting 'The book of' are not filtered out", async () => {
  const db = createTestDb();
  seedDresden(db);
  const survivors: WorkCandidate[] = [
    { provider: "stub", externalId: "S1", title: "Locke & Key, Vol. 4", authors: ["Jim Butcher"], isbns: [] },
    { provider: "stub", externalId: "S2", title: "The book of hidden things", authors: ["Jim Butcher"], isbns: [] },
  ];
  const stats = await runReleaseCheck(db, [stub(survivors)]);
  expect(stats.found).toBe(2);
  expect(db.select().from(release).all().map((r) => r.title).sort())
    .toEqual(["Locke & Key, Vol. 4", "The book of hidden things"]);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
npm test -- tests/releases.test.ts
```

Expected: the first FAILS with `found` of 4 instead of 2 (all four variants inserted). The second should already PASS — it is a regression guard, not a driver. Confirm it passes now, so a later failure means someone reintroduced a rejected filter.

- [ ] **Step 3: Write the implementation**

In `checkFollow`, add a title-level guard beside the existing per-ref one. The loop currently opens (`:83-89`):

```ts
  const seen = new Set<string>();
  for (const c of candidates) {
    const ref = `${c.provider}|${c.externalId}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    if (!isSeriesEntry(c, s, authors, knownTitles)) continue;
```

Change it to:

```ts
  const seen = new Set<string>();
  const seenTitles = new Set<string>();
  for (const c of candidates) {
    const ref = `${c.provider}|${c.externalId}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    if (!isSeriesEntry(c, s, authors, knownTitles)) continue;
    const titleKey = normalizeSeriesName(stripParentheticals(c.title));
    if (seenTitles.has(titleKey)) continue;
    seenTitles.add(titleKey);
```

Order matters twice: the title guard runs **after** the per-ref guard so two providers returning the same book still collapse, and **after** `isSeriesEntry` so a filtered-out candidate does not consume the title slot its accepted twin needs.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npm test -- tests/releases.test.ts
```

Expected: PASS, including every pre-existing test in the file.

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck && npm test
git add app/lib/releases.server.ts tests/releases.test.ts
git commit -m "fix: collapse candidates that differ only by parenthetical or case"
```

---

### Task 3: Candidate library functions

**Files:**
- Modify: `app/lib/releases.server.ts` (add exports)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Consumes: `checkFollow` (module-private, `:67`), `addReleaseToLibrary` (`:158`), `getSeriesFollow` / `setSeriesFollowStatus` from `app/lib/follows.server.ts`.
- Produces, all used by Task 4:
  ```ts
  checkSeriesNow(db: Db, seriesId: number, providers: MetadataProvider[]): Promise<number>
  seriesCandidates(db: Db, seriesId: number): CandidateRow[]
  addReleasesToSeries(db: Db, releaseIds: number[]): void
  dismissReleases(db: Db, releaseIds: number[]): void
  releaseIdsForSeries(db: Db, seriesId: number): number[]
  ```
  where `CandidateRow` is `{ id: number; title: string; publicationDate: string | null; provider: string; language: string | null; state: string }`.

`releases.server.ts` does not currently import from `follows.server.ts`. It is safe: `follows.server.ts` imports only drizzle and the schema, so there is no cycle.

- [ ] **Step 1: Write the failing tests**

Add `checkSeriesNow, seriesCandidates, addReleasesToSeries, dismissReleases, releaseIdsForSeries` to the existing `../app/lib/releases.server` import in `tests/releases.test.ts`.

```ts
test("checkSeriesNow follows an unfollowed series and returns what it found", async () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "B1", title: "Jhereg", authors: ["Steven Brust"],
    isbns: [], seriesName: "Dragaera", seriesPosition: 1,
  });
  upsertLibraryEntry(db, workId, { status: "read" });
  const s = db.select().from(series).all().find((x) => x.name === "Dragaera")!;
  expect(getSeriesFollow(db, s.id)).toBeNull();

  const found = await checkSeriesNow(db, s.id, [stub([
    { provider: "stub", externalId: "B2", title: "Issola", authors: ["Steven Brust"], isbns: [], firstPublicationYear: 2001 },
  ])]);

  expect(found).toBe(1);
  const f = getSeriesFollow(db, s.id);
  expect(f?.status).toBe("active");
  expect(seriesCandidates(db, s.id).map((c) => c.title)).toEqual(["Issola"]);
});

test("checkSeriesNow reuses an existing follow rather than creating a second", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  expect(db.select().from(follow).all()).toHaveLength(1);
});

test("seriesCandidates shows new and seen rows, ordered by year, and hides added and dismissed", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([
    { provider: "stub", externalId: "C1", title: "Later Book", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 2030 },
    { provider: "stub", externalId: "C2", title: "Earlier Book", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 2020 },
  ])]);
  expect(seriesCandidates(db, sid).map((c) => c.title)).toEqual(["Earlier Book", "Later Book"]);

  const ids = seriesCandidates(db, sid).map((c) => c.id);
  dismissReleases(db, [ids[0]]);
  expect(seriesCandidates(db, sid).map((c) => c.title)).toEqual(["Later Book"]);
});

test("addReleasesToSeries links every selected candidate into the series", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([
    { provider: "stub", externalId: "A1", title: "Alpha Book", authors: ["Jim Butcher"], isbns: [] },
    { provider: "stub", externalId: "A2", title: "Beta Book", authors: ["Jim Butcher"], isbns: [] },
  ])]);
  const ids = seriesCandidates(db, sid).map((c) => c.id);

  addReleasesToSeries(db, ids);

  expect(seriesCandidates(db, sid)).toHaveLength(0);
  expect(db.select().from(release).all().every((r) => r.state === "added")).toBe(true);
  const linked = db.select().from(seriesWork).where(eq(seriesWork.seriesId, sid)).all();
  expect(linked).toHaveLength(4); // 2 seeded + 2 added
});

test("addReleasesToSeries writes nothing when one id is not a release", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  const [good] = seriesCandidates(db, sid).map((c) => c.id);

  expect(() => addReleasesToSeries(db, [good, 999999])).toThrow();

  expect(seriesCandidates(db, sid)).toHaveLength(1);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, sid)).all()).toHaveLength(2);
});

test("dismissReleases writes nothing when one id is not a release", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  const [good] = seriesCandidates(db, sid).map((c) => c.id);

  expect(() => dismissReleases(db, [good, 999999])).toThrow();

  expect(seriesCandidates(db, sid)).toHaveLength(1);
});

test("releaseIdsForSeries scopes ids to that series' follow", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  const ids = seriesCandidates(db, sid).map((c) => c.id);
  expect(releaseIdsForSeries(db, sid)).toEqual(ids);
  expect(releaseIdsForSeries(db, 999999)).toEqual([]);
});
```

Add `getSeriesFollow` to the existing `../app/lib/follows.server` import at the top of the test file.

- [ ] **Step 2: Run the tests to verify they fail**

```bash
npm test -- tests/releases.test.ts
```

Expected: FAIL — the new functions do not exist (import or "is not a function" errors).

- [ ] **Step 3: Write the implementation**

Add to the imports at the top of `app/lib/releases.server.ts`:

```ts
import { getSeriesFollow, setSeriesFollowStatus } from "./follows.server";
```

Add these exports after `addReleaseToLibrary` (`:175`):

```ts
export async function checkSeriesNow(
  db: Db,
  seriesId: number,
  providers: MetadataProvider[],
): Promise<number> {
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  if (!s) throw new Error("series not found");
  let f = getSeriesFollow(db, seriesId);
  if (!f || f.status !== "active") {
    setSeriesFollowStatus(db, seriesId, "active");
    f = getSeriesFollow(db, seriesId)!;
  }
  return checkFollow(db, f, providers);
}

export function seriesCandidates(db: Db, seriesId: number) {
  return db.$client.prepare(
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.language, r.state
     FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'series'
     WHERE f.target_id = ? AND r.state IN ('new', 'seen')
     ORDER BY r.publication_date IS NULL, r.publication_date, r.title COLLATE NOCASE`,
  ).all(seriesId) as {
    id: number; title: string; publicationDate: string | null;
    provider: string; language: string | null; state: string;
  }[];
}

export function releaseIdsForSeries(db: Db, seriesId: number): number[] {
  return (db.$client.prepare(
    `SELECT r.id FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'series'
     WHERE f.target_id = ? AND r.state IN ('new', 'seen')`,
  ).all(seriesId) as { id: number }[]).map((r) => r.id);
}

export function addReleasesToSeries(db: Db, releaseIds: number[]): void {
  db.transaction(() => {
    for (const id of releaseIds) addReleaseToLibrary(db, id);
  });
}

export function dismissReleases(db: Db, releaseIds: number[]): void {
  db.transaction(() => {
    for (const id of releaseIds) {
      const res = db.update(release)
        .set({ state: "dismissed", updatedAt: new Date().toISOString() })
        .where(eq(release.id, id)).run();
      if (res.changes === 0) throw new Error("release not found");
    }
  });
}
```

`addReleaseToLibrary` already throws on an unknown id, which is what makes the batch roll back.

Note `checkSeriesNow` does **not** catch provider errors — it lets them propagate so the caller can distinguish "provider down" from "found nothing". `checkFollow` sets `last_checked_at` only on its final line, so a throw leaves the follow due and the background sweep retries. Task 4 does the catching.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npm test -- tests/releases.test.ts
```

Expected: PASS.

- [ ] **Step 5: Typecheck, full suite, commit**

```bash
npm run typecheck && npm test
git add app/lib/releases.server.ts tests/releases.test.ts
git commit -m "feat: per-series candidate lookup, batch add and batch dismiss"
```

---

### Task 4: Series route intents

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` (imports :1-19, loader :31-47, action :49-148)
- Test: `tests/routes.series.test.ts`

**Interfaces:**
- Consumes: `checkSeriesNow`, `seriesCandidates`, `addReleasesToSeries`, `dismissReleases`, `releaseIdsForSeries` from Task 3; `getProviders` from `app/providers/index.server.ts`; the existing `backToSeries` helper (`:21-29`).
- Produces: three POST intents — `find_missing` (no fields), `add_candidates` and `dismiss_candidates` (both read repeated `releaseId` fields). Loader gains `candidates` and `findError`.

- [ ] **Step 1: Write the failing tests**

Add to `tests/routes.series.test.ts`. The file already defines `authedRequest` and imports `getDb`, `series`, `seriesWork`, `work`, `eq`.

```ts
test("find_missing follows the series, records candidates, and redirects back", async () => {
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Find Missing Series", mediaType: "book" }).returning().all();
  const [w] = db.insert(work).values({ title: "Anchor Book", mediaType: "book" }).returning().all();
  db.insert(seriesWork).values({ seriesId: s.id, workId: w.id }).run();

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "find_missing");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}`);
  const { getSeriesFollow } = await import("../app/lib/follows.server");
  expect(getSeriesFollow(db, s.id)?.status).toBe("active");
});

test("add_candidates rejects a release id from another series and writes nothing", async () => {
  const db = getDb();
  const [mine] = db.insert(series).values({ name: "Mine Series", mediaType: "book" }).returning().all();
  const [theirs] = db.insert(series).values({ name: "Theirs Series", mediaType: "book" }).returning().all();
  const { setSeriesFollowStatus } = await import("../app/lib/follows.server");
  setSeriesFollowStatus(db, mine.id, "active");
  setSeriesFollowStatus(db, theirs.id, "active");
  const { getSeriesFollow } = await import("../app/lib/follows.server");
  const theirFollow = getSeriesFollow(db, theirs.id)!;
  const { release } = await import("../app/db/schema");
  const [foreign] = db.insert(release).values({
    followId: theirFollow.id, title: "Not Yours", provider: "stub", providerRef: "NY1",
    rawData: JSON.stringify({ provider: "stub", externalId: "NY1", title: "Not Yours", authors: [], isbns: [] }),
  }).returning().all();

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_candidates");
  form.append("releaseId", String(foreign.id));
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${mine.id}`, { method: "POST", body: form }),
      params: { id: String(mine.id) },
    });
  } catch (e) { caught = e; }

  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
  expect(db.select().from(release).where(eq(release.id, foreign.id)).all()[0].state).toBe("new");
});

test("add_candidates and dismiss_candidates with nothing selected are no-ops", async () => {
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Empty Select Series", mediaType: "book" }).returning().all();
  const { action } = await import("../app/routes/_app.series_.$id");
  for (const intent of ["add_candidates", "dismiss_candidates"]) {
    const form = new FormData();
    form.set("intent", intent);
    const res = (await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    })) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(`/series/${s.id}`);
  }
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, s.id)).all()).toHaveLength(0);
});

test("add_candidates rejects a non-integer release id", async () => {
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Junk Release Series", mediaType: "book" }).returning().all();
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_candidates");
  form.append("releaseId", "not-a-number");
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

These tests use the real provider registry only via `find_missing`; `getProviders` returns the fixture provider under test config, so no network call is made. If `find_missing` turns out to attempt a live request in the unit-test environment, stop and report it — do not add a network mock without checking with the controller.

- [ ] **Step 2: Run the tests to verify they fail**

```bash
npm test -- tests/routes.series.test.ts
```

Expected: FAIL with 400 "bad intent" from the action's fallthrough.

- [ ] **Step 3: Write the implementation**

Extend the imports in `app/routes/_app.series_.$id.tsx`:

```ts
import {
  addReleasesToSeries, checkSeriesNow, dismissReleases, releaseIdsForSeries, seriesCandidates,
} from "../lib/releases.server";
import { getProviders } from "../providers/index.server";
```

In the loader, add to the returned object:

```ts
    candidates: seriesCandidates(db, seriesId),
    findError: url.searchParams.get("findError") === "1",
```

Add these branches to the action, before the final `merge` handling:

```ts
  if (intent === "find_missing") {
    const seriesId = Number(params.id);
    const db = getDb();
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    try {
      await checkSeriesNow(db, seriesId, getProviders(db));
    } catch {
      return redirect(`/series/${seriesId}?findError=1`);
    }
    return backToSeries(seriesId, form);
  }

  if (intent === "add_candidates" || intent === "dismiss_candidates") {
    const seriesId = Number(params.id);
    const db = getDb();
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    const releaseIds = form.getAll("releaseId").map((v) => Number(v));
    if (releaseIds.some((n) => !Number.isInteger(n) || n <= 0)) {
      throw new Response("bad release", { status: 400 });
    }
    if (!releaseIds.length) return backToSeries(seriesId, form);
    const allowed = new Set(releaseIdsForSeries(db, seriesId));
    if (releaseIds.some((id) => !allowed.has(id))) {
      throw new Response("release does not belong to this series", { status: 400 });
    }
    if (intent === "add_candidates") addReleasesToSeries(db, releaseIds);
    else dismissReleases(db, releaseIds);
    return backToSeries(seriesId, form);
  }
```

The `allowed` check is the security boundary: it makes a release id from another series' follow unusable here, which is what the second test pins.

A provider failure redirects with `findError=1` rather than throwing, so the page renders with a message instead of an error screen — `checkFollow` sets `last_checked_at` only on success, so the background sweep retries on its own.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npm test -- tests/routes.series.test.ts
```

Expected: PASS, with every pre-existing test in the file still green.

- [ ] **Step 5: Typecheck, full suite, commit**

```bash
npm run typecheck && npm test
git add app/routes/_app.series_.\$id.tsx tests/routes.series.test.ts
git commit -m "feat: find_missing, add_candidates and dismiss_candidates intents"
```

---

### Task 5: Candidate review UI

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` (component :150 onwards)
- Modify: `e2e/series-pickers.spec.ts`
- Modify: `ROADMAP.md`

**Interfaces:**
- Consumes: `p.candidates` and `p.findError` from Task 4's loader; the `find_missing`, `add_candidates` and `dismiss_candidates` intents.
- Produces: nothing consumed by later tasks.

- [ ] **Step 1: Add a second, independent selection state**

The component already holds one selection set for the work picker (`:154-165`, named `selectedRaw` / `selected` / `checkedCount` / `allChecked` / `toggle`). The candidate list needs its own. **Do not reuse or rename the existing ones** — two independent lists on one page.

Add directly beneath the existing block, mirroring its shape exactly:

```tsx
  const [candSelectedRaw, setCandSelected] = useState<ReadonlySet<number>>(new Set());
  const candIds = p.candidates.map((c) => c.id);
  const candSelected = new Set([...candSelectedRaw].filter((id) => candIds.includes(id)));
  if (candSelected.size !== candSelectedRaw.size) setCandSelected(candSelected);
  const candChecked = candIds.filter((id) => candSelected.has(id)).length;
  const candAllChecked = candIds.length > 0 && candChecked === candIds.length;
  const candToggle = (id: number) => setCandSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
```

- [ ] **Step 2: Add the trigger button**

Inside the existing toolbar `<div className="mb-6 flex flex-wrap gap-3">` (`:174`), after the follow form, add:

```tsx
        <Form method="post">
          <input type="hidden" name="intent" value="find_missing" />
          <Button type="submit" variant="secondary">Find missing books</Button>
        </Form>
```

- [ ] **Step 3: Add the candidate section**

Insert immediately before the "Merge this series into another" `<section>` near the end of the component:

```tsx
      {p.findError ? (
        <p className="mb-6 text-sm text-red-600 dark:text-red-400">
          Couldn't reach the metadata provider. Try again in a moment.
        </p>
      ) : null}

      {p.candidates.length ? (
        <section className="mb-6">
          <h2 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
            Possible missing books
          </h2>
          <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
            Found by searching this series' authors. Books by the same author often aren't part of
            the series — tick only the ones that belong, and dismiss the rest so they stop coming back.
          </p>
          <Form method="post">
            <label className="mb-2 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
              <input
                type="checkbox"
                className="h-4 w-4 accent-orange-600"
                ref={(el) => { if (el) el.indeterminate = candChecked > 0 && !candAllChecked; }}
                checked={candAllChecked}
                onChange={() => setCandSelected(candAllChecked ? new Set() : new Set(candIds))}
              />
              Select all
            </label>
            <ul className="space-y-2 text-sm">
              {p.candidates.map((c) => (
                <li key={c.id}>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox" name="releaseId" value={c.id}
                      className="h-4 w-4 accent-orange-600"
                      checked={candSelected.has(c.id)}
                      onChange={() => candToggle(c.id)}
                      aria-label={`Select ${c.title}`}
                    />
                    <span>
                      {c.publicationDate ? `${c.publicationDate} · ` : ""}{c.title}{" "}
                      <span className="text-gray-500 dark:text-gray-400">[{c.provider}]</span>
                      {c.language && c.language !== "en" ? (
                        <Badge tone="dismissed">{c.language}</Badge>
                      ) : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="submit" name="intent" value="add_candidates" variant="secondary" size="sm">
                {candChecked ? `Add ${candChecked} selected to this series` : "Add selected to this series"}
              </Button>
              <Button type="submit" name="intent" value="dismiss_candidates" variant="secondary" size="sm">
                {candChecked ? `Dismiss ${candChecked} selected` : "Dismiss selected"}
              </Button>
            </div>
          </Form>
        </section>
      ) : null}
```

Two buttons in one form, distinguished by `name="intent"` on each — no hidden intent input here. Neither is `disabled`. A non-English candidate is labelled, never hidden (PR #22's flag-don't-drop rule).

- [ ] **Step 4: Verify typecheck and the unit suite**

```bash
npm run typecheck && npm test
```

Expected: PASS. Do **not** start a dev server — the controller does the interactive check.

- [ ] **Step 5: Extend the e2e spec**

In `e2e/series-pickers.spec.ts`, after the existing assertions and before the merge-filter block, add a candidate round-trip. The fixture provider resolves Dune titles by author "Frank Herbert", so a Herbert-authored series yields candidates:

```ts
  // Find missing books: the fixture provider answers an author search for this series.
  await page.getByRole("button", { name: "Find missing books" }).click();
  await page.waitForURL(/\/series\/\d+(\?|$)/);

  const candidateBoxes = page.locator('input[name="releaseId"]');
  if (await candidateBoxes.count() > 0) {
    await page.getByLabel("Select all").last().check();
    await expect(page.getByRole("button", { name: /^Dismiss \d+ selected$/ })).toBeVisible();
    await page.getByRole("button", { name: /^Dismiss \d+ selected$/ }).click();
    await page.waitForURL(/\/series\/\d+(\?|$)/);
    // Dismissed candidates must not come back on a second look.
    await page.getByRole("button", { name: "Find missing books" }).click();
    await page.waitForURL(/\/series\/\d+(\?|$)/);
    await expect(page.locator('input[name="releaseId"]')).toHaveCount(0);
  }
```

The `if` guard is deliberate: the e2e specs share one database and the fixture provider's catalogue is small, so this series may legitimately have zero candidates. The assertions that matter — that dismissal sticks — run whenever candidates exist. **If the guard means the block never executes, say so in your report** rather than leaving a test that silently proves nothing; the controller will decide whether to seed a dedicated series.

`locator.count()` does not auto-wait, so the `waitForURL` above it is load-bearing.

- [ ] **Step 6: Run the e2e suite**

```bash
npm run e2e
```

Expected: PASS, all specs. If Playwright reports missing browsers, run `npx playwright install` first.

- [ ] **Step 7: Strike the backlog line**

In `ROADMAP.md`, delete this line in full:

```
- Usability, brainstorm how to bulk add books in a series when they were not included in the original import.  For example, search for all Dragaera series books by Steven Brust and add them to the correct series, instead of having to add each missing book individually.
```

Leave every other backlog line untouched.

- [ ] **Step 8: Commit**

```bash
git add app/routes/_app.series_.\$id.tsx e2e/series-pickers.spec.ts ROADMAP.md
git commit -m "feat: review and bulk-add missing series books on the series page"
```

---

### Task 6: Real-corpus acceptance

**Files:** none committed. This task produces a report, not a diff.

The spec requires this and it is the only check that exercises live provider data against the real library. It is what proved the Dragaera case in the first place.

**Worktree gotcha:** `data/` is gitignored, so it does **not exist** in this worktree. Copy from the absolute root-checkout path, and never touch the original.

- [ ] **Step 1: Take a consistent copy and record its checksum**

```bash
mkdir -p /tmp/acceptance
sqlite3 /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db \
  ".backup '/tmp/acceptance/app.db'"
shasum -a 256 /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db | tee /tmp/acceptance/before.sha
```

`.backup` reads without writing. Record the checksum **before** running anything else — `git status data/` is vacuous here because the directory is gitignored and absent.

- [ ] **Step 2: Run `checkSeriesNow` against the copy**

Write a throwaway script under `/tmp/acceptance/` that sets `DATABASE_PATH=/tmp/acceptance/app.db`, imports `checkSeriesNow` and `seriesCandidates` from `app/lib/releases.server`, and runs them for series **160** (`Dragaera Series`) with the real providers from `getProviders`. Run it with `npx tsx`.

- [ ] **Step 3: Assert on the output**

Report the candidate count and full title list. Expected, from the live Open Library check done during design (100 rows returned of 112 matched):

- Roughly 35-45 candidates after filtering and dedupe — the design measured 39.
- The list **must** contain most of: Issola, Dzur, Jhegaala, Iorich, Tiassa, Hawk, Vallista, Tsalmoth, Lyorn, and a `Dragon` variant.
- Exactly one `Dragon` row — `Dragon`, `Dragon (Vlad)` and `DRAGON` must have collapsed.
- Titles containing ` & ` or beginning "The book of" **may** appear. That is correct behaviour, not a defect.

A materially different count is a finding worth reporting, not something to tune the filters until it matches. Provider data changes; the point of the check is that the wanted books are reachable.

- [ ] **Step 4: Prove the original was untouched**

```bash
shasum -a 256 /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db
diff <(cut -d' ' -f1 /tmp/acceptance/before.sha) <(shasum -a 256 /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db | cut -d' ' -f1) && echo "UNCHANGED"
```

Must print `UNCHANGED`. Then delete the copy and the script:

```bash
rm -rf /tmp/acceptance
```

- [ ] **Step 5: Report**

Include in your report: the candidate count, the full title list, the `Dragon` dedupe check, and the before/after checksum comparison. No commit for this task.

---

### Task 7: Backlist search mode

**Files:**
- Modify: `app/providers/types.ts` (the `searchWorks` signature)
- Modify: `app/providers/openlibrary.server.ts` (:41)
- Modify: `app/providers/googlebooks.server.ts` (:50)
- Modify: `app/lib/releases.server.ts` (`checkFollow`, `checkSeriesNow`)
- Test: `tests/openlibrary.test.ts`, `tests/googlebooks.test.ts`, `tests/releases.test.ts`

**Why this exists:** Task 6's real-corpus run returned **12 candidates for Dragaera, not the 39 the spec measured**, and missed Issola (2001), Dzur (2006), Jhegaala (2008) and Iorich (2010) — four of the ten wanted books.

Root cause: both providers' author-only search is tuned for release detection, asking for the *newest* 25 results:

```ts
// openlibrary.server.ts:41
if (a) return query(db, `author:"${a}"`, { sort: "new", limit: 25 });
// googlebooks.server.ts:50
if (a) return query(db, `inauthor:"${a}"`, { orderBy: "newest", maxResults: 25 });
```

That is right for "what's new by this author" and exactly wrong for "what old books am I missing" — newest-first with a cap of 25 systematically excludes the backlist. Open Library reports `numFound: 112` for Steven Brust; the app sees 25 of them, dominated by recent reprints.

The spec's 39-candidate figure was measured with a raw `limit=100` curl, so it described data the app never actually requested.

**Interfaces:**
- Produces: `searchWorks(q: { title?: string; author?: string; backlist?: boolean })`. `backlist: true` means "I want depth, not recency." Release detection keeps the existing behaviour by omitting it.
- `checkFollow(db, f, providers, opts?: { backlist?: boolean })` — `checkSeriesNow` passes `{ backlist: true }`; `runReleaseCheck` does not.

- [ ] **Step 1: Write the failing tests**

In `tests/openlibrary.test.ts`, add a test asserting that an author-only search **with** `backlist: true` requests no `sort` parameter and a limit of 100, while the same search without it still requests `sort=new` and `limit=25`. Follow the file's existing pattern for asserting on the outgoing URL.

In `tests/googlebooks.test.ts`, the equivalent: `backlist: true` requests no `orderBy` and `maxResults=40` (40 is the Google Books API's per-request maximum — do not ask for 100 here); without it, `orderBy=newest` and `maxResults=25`.

In `tests/releases.test.ts`, add a test proving the flag is threaded through, not just accepted: a stub provider that records the `backlist` value it was called with, asserting it is `true` when invoked via `checkSeriesNow` and falsy when invoked via `runReleaseCheck`.

- [ ] **Step 2: Run the tests to verify they fail**

```bash
npm test -- tests/openlibrary.test.ts tests/googlebooks.test.ts tests/releases.test.ts
```

Expected: FAIL on the new assertions (the flag is ignored, so both branches request the same URL).

- [ ] **Step 3: Widen the interface**

`app/providers/types.ts`:

```ts
  searchWorks(q: { title?: string; author?: string; backlist?: boolean }): Promise<WorkCandidate[]>;
```

- [ ] **Step 4: Implement in both real providers**

`app/providers/openlibrary.server.ts`:

```ts
    async searchWorks({ title, author, backlist }) {
      const t = title?.replace(/"/g, "");
      const a = author?.replace(/"/g, "");
      if (t && a) return query(db, `title:"${t}" author:"${a}"`);
      if (t) return query(db, `title:"${t}"`);
      if (a) return query(db, `author:"${a}"`, backlist ? { limit: 100 } : { sort: "new", limit: 25 });
      return [];
    },
```

`app/providers/googlebooks.server.ts`:

```ts
    async searchWorks({ title, author, backlist }) {
      const t = title?.replace(/"/g, "");
      const a = author?.replace(/"/g, "");
      if (t && a) return query(db, `intitle:"${t}" inauthor:"${a}"`);
      if (t) return query(db, `intitle:"${t}"`);
      if (a) return query(db, `inauthor:"${a}"`, backlist ? { maxResults: 40 } : { orderBy: "newest", maxResults: 25 });
      return [];
    },
```

`app/providers/fixture.server.ts` needs no change — it destructures only `title` and `author`, and structural typing accepts the extra field.

- [ ] **Step 5: Thread the flag through `checkFollow`**

In `app/lib/releases.server.ts`, give `checkFollow` an options parameter and pass it to the provider call:

```ts
async function checkFollow(
  db: Db,
  f: { id: number; targetId: number },
  providers: MetadataProvider[],
  opts: { backlist?: boolean } = {},
): Promise<number> {
```

and at the search site:

```ts
      candidates.push(...(await p.searchWorks({ author, backlist: opts.backlist })));
```

Then `checkSeriesNow` passes the flag:

```ts
  return checkFollow(db, f, providers, { backlist: true });
```

`runReleaseCheck` calls `checkFollow` unchanged, so release detection keeps requesting the newest 25.

- [ ] **Step 6: Run the tests to verify they pass**

```bash
npm test
```

Expected: PASS, including every pre-existing provider test. The caching layer keys on the URL, so a changed URL means a fresh cache entry — if a pre-existing test asserts on a cached response, read it before changing anything.

- [ ] **Step 7: Typecheck and commit**

```bash
npm run typecheck && npm test
git add app/providers/types.ts app/providers/openlibrary.server.ts app/providers/googlebooks.server.ts app/lib/releases.server.ts tests/
git commit -m "feat: request depth rather than recency when hunting a series' backlist"
```

- [ ] **Step 8: Re-run the real-corpus check**

Repeat Task 6 against a fresh copy of the real database, with the same safety rules (checksum before and after, delete the copy, never point `DATABASE_PATH` at the original). Report the new candidate count and which of Issola, Dzur, Jhegaala and Iorich now appear.

This is the acceptance criterion for the whole feature: those four books were unreachable before this task.

---

## Verification

From the worktree root:

```bash
npm run typecheck && npm test && npm run e2e
```

All three must pass. Paste the real output — do not summarise it as "tests pass".
