# Follow Recency and Release Dedupe (Slice 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop the triage inbox regrowing — deduplicate `release` rows on a real match key, bound the routine sweep to recent publications, and retire the 1,095-row untriaged pile.

**Architecture:** Two independent mechanisms. A `recencyFloor()` helper bounds what `checkFollow` enqueues, applied at insert so nothing already queued ever vanishes. Migration `0010` re-keys `release` from `(follow_id, provider, provider_ref)` to `(follow_id, match_key)`, deleting untriaged rows and collapsing duplicates in one ordered unit — using a SQLite UDF so the migration calls the real `matchKey()` rather than an approximation of it.

**Tech Stack:** React Router 8, Drizzle ORM, better-sqlite3, Vitest, Playwright

**Spec:** `docs/superpowers/specs/2026-09-29-follow-model-and-recency-design.md`

**Slice scope:** This plan is slice 1 of 3. It does **not** add author follows (a Follow button on `/creators/:id`, the `listInboxCandidates` change) or the backlist workspace. Those are slices 2 and 3 and have their own plans.

## Global Constraints

- The recency window is applied **at insert, never at display**. Filtering the inbox query by year would make untriaged rows vanish at each new year — decisions never made, disappearing.
- Unknown publication year **fails open** (the candidate is enqueued), matching the existing `ENGLISH_OR_UNKNOWN` precedent for unknown language. Measured cost: 5 rows.
- Retirement **deletes** untriaged rows; it must never mark them `dismissed`. `checkFollow` inserts with `.onConflictDoNothing()`, so any surviving row blocks re-insert regardless of state — dismissing the pile would permanently suppress 1,095 books nobody looked at, including from the later backlist pass meant to bring them back.
- Dismissal keeps meaning "I decided no". That is what stops the sweep resurrecting rejected candidates, and re-keying `release` to make it stick was the point of PR #49.
- Migration `0010` is the only migration. No other file under `drizzle/` is written by hand except as `drizzle-kit generate` produces it.
- Every test asserting a filter must be proven non-vacuous by stubbing the filter out and watching it fail. Six vacuous tests have shipped in this project, the most recent caught in PR #52.
- Never commit or push without explicit user instruction (from the repo's CLAUDE.md). The tasks below each end in a commit, which the executing session is authorised to make on the feature branch; pushing is not.

## Plan decisions

Two places where this plan resolves something the spec left open or got wrong. Both are recorded here because an implementer reading only the spec would do the wrong thing.

**Decision 1 — the retirement runs inside migration `0010`, not as a one-off script.** The spec describes a separate `scripts/` one-off in the style of `cleanup-*-2026-09.ts`. That cannot work, because the steps have a forced order that straddles the migration:

1. `match_key` column must exist before it can be populated;
2. it must be populated before duplicates can be identified;
3. duplicates must be gone before `CREATE UNIQUE INDEX release_match` can succeed;
4. and the untriaged rows should be deleted before step 2, so only 376 rows need keys instead of 1,471.

A script cannot run *between* two migrations — `migrate()` applies every pending migration in one call. So all four steps live in `0010`. Migration `0008` set the precedent for data statements (including `DELETE FROM follow`) in a hand-extended migration. The manual backup step from the spec still applies and appears in the Live run section below.

**Decision 2 — the collapse tie-break is `added` first, then `dismissed`, then lowest id.** The spec says "a row in state `added` or `dismissed`, if the group has one; otherwise the lowest `id`", treating the two decided states as equal. Measured 2026-09-30 against `data/app.db`: **5 groups contain both an `added` and a `dismissed` row** for the same book under the same follow — for example "Hawk" (Steven Brust) is `dismissed` at id 417 and `added` at id 461. Under a lowest-id tie-break the dismissal survives, leaving the record asserting "I decided no" about a book that is in the library. `added` is a fact about the library; `dismissed` is an opinion about a suggestion. The fact wins.

## Measured baseline

Taken 2026-09-30 against `data/app.db`, and verified end-to-end by running the full migration against a throwaway copy:

| | rows |
|---|---|
| `release` total | 1,471 |
| `new` | 1,020 |
| `seen` | 75 |
| `added` | 73 |
| `dismissed` | 303 |
| after deleting untriaged | 376 |
| after collapsing duplicates | **343** (66 added + 277 dismissed) |
| rows with empty `match_key` after backfill | **0** |
| rows with NULL `raw_data` | **0** |

Inbox projection after the first post-migration sweep: **~81 rows**.

## File structure

| file | responsibility | task |
|---|---|---|
| `app/lib/recency.ts` | `recencyFloor()` — client-safe, no `.server` suffix | 1 |
| `app/lib/releases.server.ts` | sweep: recency bound at insert; write `matchKey`/`origin` | 1, 2 |
| `app/db/schema.ts` | `release.matchKey`, `release.origin`, `release_match` index | 2 |
| `app/db/client.server.ts` | register the `app_match_key` UDF before `migrate()` | 2 |
| `drizzle/0010_*.sql` | schema change + retirement + dedupe, in one ordered unit | 2 |
| `tests/recency.test.ts` | `recencyFloor` boundary behaviour | 1 |
| `tests/releases.test.ts` | sweep enqueue rules, dedupe, retirement invariant | 1, 2 |
| `ROADMAP.md` | record what shipped | 3 |

`app/lib/recency.ts` deliberately has no `.server.ts` suffix, following `app/lib/roles.ts` and `app/providers/outage.ts`: it is pure logic with no database or Node dependency, so a future component may import it without pulling a server module into the client bundle.

---

### Task 1: The recency window

**Files:**
- Create: `app/lib/recency.ts`
- Create: `tests/recency.test.ts`
- Modify: `app/lib/releases.server.ts` (the `checkFollow` candidate loop, currently lines 108-133)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Produces: `recencyFloor(now?: Date): number` — the earliest first-publication year the routine sweep will enqueue.
- Produces: `checkFollow` accepts the existing `opts.backlist` flag as the bypass. When `opts.backlist` is true the window is not applied.

- [ ] **Step 1: Write the failing test for the helper**

Create `tests/recency.test.ts`:

```ts
import { expect, test } from "vitest";
import { recencyFloor } from "../app/lib/recency";

test("recencyFloor is one year behind the given date", () => {
  expect(recencyFloor(new Date("2026-09-30T12:00:00Z"))).toBe(2025);
});

test("recencyFloor rolls forward at the year boundary", () => {
  expect(recencyFloor(new Date("2026-12-31T23:59:59Z"))).toBe(2025);
  expect(recencyFloor(new Date("2027-01-01T00:00:01Z"))).toBe(2026);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/recency.test.ts`
Expected: FAIL — cannot resolve `../app/lib/recency`.

- [ ] **Step 3: Write the helper**

Create `app/lib/recency.ts`:

```ts
/**
 * Books first published before this year are not enqueued by the routine sweep.
 *
 * Applied when deciding what to INSERT, never when deciding what to display: a row that
 * entered the queue stays until it is acted on. Filtering the inbox by year would mean
 * that on 1 January every untriaged candidate from two years back silently disappeared.
 */
export function recencyFloor(now = new Date()): number {
  return now.getFullYear() - 1;
}
```

- [ ] **Step 4: Run it and watch it pass**

Run: `npx vitest run tests/recency.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Write the failing sweep tests**

`tests/releases.test.ts` already has the fixtures you need, at the top of the file: `stub(results: WorkCandidate[])` builds a provider, and `seedDresden(db)` creates a followed "The Dresden Files" series and **returns its series id** (not an object). Use those — do not introduce a second fixture style. Append:

```ts
test("the routine sweep enqueues a candidate published this year", async () => {
  const db = createTestDb();
  seedDresden(db);
  const recent: WorkCandidate = {
    provider: "stub", externalId: "R1", title: "Brand New Book", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: new Date().getFullYear(),
  };

  await runReleaseCheck(db, [stub([recent])]);

  expect(db.select().from(release).all().map((r) => r.title)).toContain("Brand New Book");
});

test("the routine sweep skips a candidate first published before the floor", async () => {
  const db = createTestDb();
  seedDresden(db);
  const old: WorkCandidate = {
    provider: "stub", externalId: "O1", title: "Old Backlist Book", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: 2019,
  };

  await runReleaseCheck(db, [stub([old])]);

  expect(db.select().from(release).all()).toHaveLength(0);
});

test("the routine sweep enqueues a candidate whose year is unknown", async () => {
  const db = createTestDb();
  seedDresden(db);
  const undated: WorkCandidate = {
    provider: "stub", externalId: "U1", title: "Year Unknown Book", authors: ["Jim Butcher"],
    isbns: [],
  };

  await runReleaseCheck(db, [stub([undated])]);

  expect(db.select().from(release).all().map((r) => r.title)).toContain("Year Unknown Book");
});

test("a backlist pass is not bounded by the recency floor", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const old: WorkCandidate = {
    provider: "stub", externalId: "O2", title: "Old Backlist Book", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: 2019,
  };

  await checkSeriesNow(db, sid, [stub([old])]);

  expect(db.select().from(release).all().map((r) => r.title)).toContain("Old Backlist Book");
});
```

- [ ] **Step 6: Run them and watch the right ones fail**

Run: `npx vitest run tests/releases.test.ts`
Expected: the "skips a candidate first published before the floor" test FAILS (the sweep currently enqueues everything). The other three should already pass — they assert behaviour that exists today, and exist to prove the bound does not over-reach.

- [ ] **Step 7: Apply the bound at the insert site**

In `app/lib/releases.server.ts`, import the helper:

```ts
import { recencyFloor } from "./recency";
```

Inside `checkFollow`, immediately before the `db.insert(release)` call (after the two `findWorkByMatchKey` guards), add:

```ts
    // The routine sweep asks "did anything NEW come out?", so a book first published
    // before the floor is not enqueued. A backlist pass is a deliberate request for old
    // books and bypasses this. An unknown year fails open, matching ENGLISH_OR_UNKNOWN.
    if (!opts.backlist) {
      const year = c.firstPublicationYear;
      if (year !== undefined && year !== null && year < recencyFloor()) continue;
    }
```

- [ ] **Step 8: Repair the two existing tests the bound breaks**

The bound invalidates fixtures written before it existed. Both of these are damage caused by this task, not unrelated cleanup, so fix them here:

**8a — the shared `twelveMonths` fixture is a time bomb.** At `tests/releases.test.ts:49-52` it hardcodes `firstPublicationYear: 2026` and is used by **29 tests**. It passes today (the floor is 2025) and every one of those 29 breaks on 1 January 2028. Make it permanently recent:

```ts
const twelveMonths: WorkCandidate = {
  provider: "stub", externalId: "N1", title: "Twelve Months", authors: ["Jim Butcher"],
  isbns: [], seriesName: "The Dresden Files", firstPublicationYear: new Date().getFullYear(),
};
```

One test asserts the stored year: `expect(rows[0].publicationDate).toBe("2026")` in "runReleaseCheck inserts a release for an unknown series entry" (around line 64). Change it to `toBe(String(new Date().getFullYear()))`.

**8b — the parenthetical-collapse test breaks immediately.** "candidates that differ only by parenthetical or case collapse to one release" (`tests/releases.test.ts:322`) drives `runReleaseCheck` with years 1998, 2006, 1999 and 2001 — all below the floor, so it would now find 0 instead of 2. The test is about *title* collapsing, not years, so bring its years forward rather than weakening it:

```ts
  const year = new Date().getFullYear();
  const variants: WorkCandidate[] = [
    { provider: "stub", externalId: "V1", title: "Dragon", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: year },
    { provider: "stub", externalId: "V2", title: "Dragon (Vlad)", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: year },
    { provider: "stub", externalId: "V3", title: "DRAGON", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: year },
    { provider: "stub", externalId: "V4", title: "Issola", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: year },
  ];
```

Do not touch any test that drives `checkSeriesNow` — backlist passes bypass the floor by design, and the test at line 440 using years 2030 and 2020 is correct as written. If any *other* existing test fails after the bound lands, report it rather than adjusting it: an unexpected failure means the bound reaches somewhere this plan did not predict.

- [ ] **Step 9: Run the tests and watch them pass**

Run: `npx vitest run tests/releases.test.ts tests/recency.test.ts`
Expected: PASS, including the previously failing skip test and both repaired tests.

- [ ] **Step 10: Prove the skip test is not vacuous**

Temporarily change `year < recencyFloor()` to `false && year < recencyFloor()`. Run `npx vitest run tests/releases.test.ts`. Expected: the skip test FAILS. Restore the line and confirm it passes again. Report both results — a bound that cannot fail its own test is not a bound.

- [ ] **Step 11: Full suite and typecheck**

Run: `npm test` then `npm run typecheck`
Expected: all tests pass (537 existing + 6 new = 543), typecheck exits 0. If the count is lower than 543, a test was lost rather than repaired — stop and report.

- [ ] **Step 12: Commit**

```bash
/usr/bin/git add app/lib/recency.ts tests/recency.test.ts app/lib/releases.server.ts tests/releases.test.ts
/usr/bin/git commit -m "feat: bound the routine sweep to recent publications"
```

---

### Task 2: Re-key release on match_key

**Files:**
- Modify: `app/db/schema.ts:117-128` (the `release` table)
- Modify: `app/db/client.server.ts:12-22` (the `create` function)
- Create: `drizzle/0010_<generated-name>.sql` (via `drizzle-kit`, then hand-extended)
- Modify: `app/lib/releases.server.ts` (the `db.insert(release)` call in `checkFollow`)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Consumes: `matchKey(title, author?)` from `app/lib/normalize.ts` — already exported, signature `(title: string, author?: string) => string`.
- Produces: `release.matchKey` (text, not null) and `release.origin` (text, not null, `'sweep' | 'backlist'`). Slice 3's backlist workspace filters on `origin`.
- Produces: a SQLite UDF named `app_match_key(title, author)` registered on every connection. **It must never be removed** — migration `0010` calls it, and that migration re-runs on every fresh database, including every `createTestDb()` and every e2e reset.

- [ ] **Step 1: Write the failing dedupe tests**

Append to `tests/releases.test.ts`, using the file's existing `stub()` and `seedDresden()` helpers (`seedDresden` returns the series id). `eq` and `dismissReleases` are already imported at the top of the file.

```ts
test("the same book seen on a later run under a different provider stays one row", async () => {
  const db = createTestDb();
  seedDresden(db);
  const year = new Date().getFullYear();
  const fromAlpha: WorkCandidate = {
    provider: "alpha", externalId: "A1", title: "Shared Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: year,
  };
  const fromBeta: WorkCandidate = {
    provider: "beta", externalId: "B9", title: "Shared Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: year,
  };

  // Two SEPARATE runs. checkFollow's in-run `seenTitles` guard spans every provider in a
  // single run, so passing both at once would collapse them without the new key proving
  // anything. Across runs that guard is gone, and the old (follow, provider, provider_ref)
  // index does not match either -- so only the match_key uniqueness keeps this at one row.
  await runReleaseCheck(db, [stub([fromAlpha])]);
  await runReleaseCheck(db, [stub([fromBeta])]);

  expect(db.select().from(release).all()).toHaveLength(1);
});

test("running the sweep twice does not duplicate a candidate", async () => {
  const db = createTestDb();
  seedDresden(db);
  const repeat: WorkCandidate = {
    provider: "stub", externalId: "P1", title: "Repeat Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: new Date().getFullYear(),
  };

  await runReleaseCheck(db, [stub([repeat])]);
  await runReleaseCheck(db, [stub([repeat])]);

  expect(db.select().from(release).all()).toHaveLength(1);
});

test("a dismissed candidate is not re-enqueued by a later sweep", async () => {
  const db = createTestDb();
  seedDresden(db);
  const rejected: WorkCandidate = {
    provider: "stub", externalId: "J1", title: "Rejected Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: new Date().getFullYear(),
  };
  await runReleaseCheck(db, [stub([rejected])]);
  const [row] = db.select().from(release).all();
  dismissReleases(db, [row.id]);

  await runReleaseCheck(db, [stub([rejected])]);

  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].state).toBe("dismissed");
});

test("a deleted candidate IS re-enqueued by a later backlist pass", async () => {
  // The invariant that forces retirement to delete rather than dismiss: a row nobody
  // triaged carries no decision, so it must be free to come back when asked for.
  const db = createTestDb();
  const sid = seedDresden(db);
  const old: WorkCandidate = {
    provider: "stub", externalId: "K1", title: "Old Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: 2019,
  };
  await checkSeriesNow(db, sid, [stub([old])]);
  const [row] = db.select().from(release).all();
  db.delete(release).where(eq(release.id, row.id)).run();

  await checkSeriesNow(db, sid, [stub([old])]);

  expect(db.select().from(release).all()).toHaveLength(1);
});

test("sweep rows are marked origin 'sweep' and backlist rows 'backlist'", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const fresh: WorkCandidate = {
    provider: "stub", externalId: "S1", title: "New One", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: new Date().getFullYear(),
  };
  const old: WorkCandidate = {
    provider: "stub", externalId: "S2", title: "Old One", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: 2019,
  };
  await runReleaseCheck(db, [stub([fresh])]);
  await checkSeriesNow(db, sid, [stub([old])]);

  const rows = db.select().from(release).all();
  expect(rows.find((r) => r.title === "New One")?.origin).toBe("sweep");
  expect(rows.find((r) => r.title === "Old One")?.origin).toBe("backlist");
});
```

**Which of these five are load-bearing.** Only the first genuinely requires the new key: "running the sweep twice" is already blocked today by the old `(follow_id, provider, provider_ref)` index, and the dismissed/deleted pair assert the retirement invariant rather than the key. They are all kept — the last two pin behaviour the retirement depends on and are cheap — but if the *first* test passes before your schema change, stop and report. That would mean the dedupe is being proven by the wrong mechanism, which is how five of this project's six vacuous tests got in.

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run tests/releases.test.ts`
Expected: the two-provider test FAILS (two rows today, because uniqueness is on `provider_ref`), and the `origin` test FAILS (no such column). The dismissed and deleted tests may already pass; keep them — they pin the invariant the retirement depends on.

- [ ] **Step 3: Update the schema**

In `app/db/schema.ts`, change the `release` table to add two columns and swap the index:

```ts
export const release = sqliteTable("release", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  followId: integer("follow_id").notNull().references(() => follow.id),
  title: text("title").notNull(),
  provider: text("provider").notNull(),
  providerRef: text("provider_ref").notNull(),
  matchKey: text("match_key").notNull().default(""),
  origin: text("origin", { enum: ["sweep", "backlist"] }).notNull().default("sweep"),
  publicationDate: text("publication_date"),
  language: text("language"),
  state: text("state", { enum: ["new", "seen", "added", "dismissed"] }).notNull().default("new"),
  rawData: text("raw_data"),
  ...timestamps,
}, (t) => [uniqueIndex("release_match").on(t.followId, t.matchKey)]);
```

`provider` and `providerRef` stay: they are the provenance of whichever row won.

- [ ] **Step 4: Register the UDF before migrate()**

In `app/db/client.server.ts`, add the import:

```ts
import { matchKey } from "../lib/normalize";
```

and inside `create()`, between the `foreign_keys` pragma and the `drizzle(...)` call:

```ts
  // Migration 0010 backfills release.match_key by calling this. normalizeSeriesName uses
  // Unicode property escapes (\p{L}, \p{N}) that SQLite cannot express, so the migration
  // calls the real function rather than an approximation of it -- an approximate key would
  // silently break every dismissal it failed to match. Registered before migrate() because
  // the migration runs during it. Do not remove: 0010 re-runs on every fresh database,
  // including each createTestDb() and every e2e reset.
  sqlite.function("app_match_key", (title: unknown, author: unknown) =>
    matchKey(String(title ?? ""), author == null ? undefined : String(author)));
```

- [ ] **Step 5: Generate the migration**

Run: `npx drizzle-kit generate`

This writes `drizzle/0010_<name>.sql` and updates `drizzle/meta/_journal.json`. It will contain the two `ALTER TABLE ... ADD` statements, a `DROP INDEX release_ref`, and a `CREATE UNIQUE INDEX release_match`. Do not accept it as generated — the next step reorders it and inserts the data statements between.

- [ ] **Step 6: Hand-extend the migration**

Rewrite the body of `drizzle/0010_<name>.sql` to exactly this, keeping whatever filename `drizzle-kit` chose:

```sql
ALTER TABLE `release` ADD `match_key` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `release` ADD `origin` text DEFAULT 'sweep' NOT NULL;--> statement-breakpoint
DELETE FROM `release` WHERE `state` IN ('new', 'seen');--> statement-breakpoint
UPDATE `release` SET `match_key` = app_match_key(`title`, json_extract(`raw_data`, '$.authors[0]'));--> statement-breakpoint
DELETE FROM `release` WHERE `id` NOT IN (
  SELECT `id` FROM (
    SELECT `id`, ROW_NUMBER() OVER (
      PARTITION BY `follow_id`, `match_key`
      ORDER BY (`state` = 'added') DESC, (`state` = 'dismissed') DESC, `id` ASC
    ) rn FROM `release`
  ) WHERE rn = 1
);--> statement-breakpoint
DROP INDEX `release_ref`;--> statement-breakpoint
CREATE UNIQUE INDEX `release_match` ON `release` (`follow_id`,`match_key`);
```

The order is load-bearing and each step depends on the one before it:

1. add the columns, so there is somewhere to put the key;
2. **delete untriaged rows** — the retirement. Never `UPDATE ... SET state = 'dismissed'`: `checkFollow` inserts with `.onConflictDoNothing()`, so a surviving row blocks re-insert whatever its state, and dismissing the pile would permanently suppress 1,095 books nobody ever looked at;
3. backfill the key for the 376 survivors via the UDF;
4. collapse duplicates — `added` beats `dismissed` beats lowest id, because a book being in the library is a fact while a dismissal is an opinion about a suggestion, and 5 real groups hold both;
5. drop the old index, create the new one — only safe once duplicates are gone.

- [ ] **Step 7: Write the match key and origin on insert**

In `app/lib/releases.server.ts`, add `matchKey` and `origin` to the `db.insert(release).values({...})` call in `checkFollow`:

```ts
    const res = db.insert(release).values({
      followId: f.id,
      title: c.title,
      provider: c.provider,
      providerRef: c.externalId,
      matchKey: matchKey(c.title, c.authors[0]),
      origin: opts.backlist ? "backlist" : "sweep",
      publicationDate: c.firstPublicationYear ? String(c.firstPublicationYear) : null,
      language: resolveCandidateLanguage(c),
      rawData: JSON.stringify(c),
      state: opts.initialState ?? "new",
    }).onConflictDoNothing().run();
```

`matchKey` is already imported in this file.

- [ ] **Step 8: Run the tests and watch them pass**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS, including the two-provider and `origin` tests.

- [ ] **Step 9: Prove the dedupe test is not vacuous**

Temporarily change the insert's `matchKey:` value to `` `${c.provider}|${c.externalId}` `` — a per-provider key, which is what the old behaviour amounted to. Run `npx vitest run tests/releases.test.ts`. Expected: the two-provider test FAILS with two rows. Restore the real call and confirm it passes. Report both results.

- [ ] **Step 10: Verify the migration against a copy of the real database**

Do **not** run this against `data/app.db`. Make a throwaway copy and migrate that:

```bash
sqlite3 data/app.db ".backup /tmp/migration-probe.db"
DATABASE_PATH=/tmp/migration-probe.db npx tsx -e "import('./app/db/client.server.ts').then(m => { m.getDb(); console.log('migrated'); })"
sqlite3 -header -column /tmp/migration-probe.db "SELECT state, count(*) rows FROM release GROUP BY state;"
sqlite3 /tmp/migration-probe.db "SELECT count(*) AS empty_keys FROM release WHERE match_key = '';"
sqlite3 /tmp/migration-probe.db "SELECT count(*) AS collisions FROM (SELECT follow_id, match_key FROM release GROUP BY 1,2 HAVING count(*) > 1);"
```

Expected, from the measured baseline: 343 rows (66 `added`, 277 `dismissed`), 0 empty keys, 0 collisions. If the numbers differ, stop and report — do not adjust the expectations to match the output.

- [ ] **Step 11: Full suite and typecheck**

Run: `npm test` then `npm run typecheck`
Expected: all tests pass, typecheck exits 0.

- [ ] **Step 12: Commit**

```bash
/usr/bin/git add app/db/schema.ts app/db/client.server.ts drizzle/ app/lib/releases.server.ts tests/releases.test.ts
/usr/bin/git commit -m "feat: re-key release on match_key and retire the untriaged pile"
```

---

### Task 3: Record it

**Files:**
- Modify: `ROADMAP.md` (the triage-inbox bullet, currently line 57)

**Interfaces:**
- Consumes: nothing. Documentation only.

- [ ] **Step 1: Update the triage-inbox bullet**

Read the whole `### Other` section first so the result reads as one backlog rather than a changelog.

The bullet at line 57 currently ends by describing two still-open items: **author follows** and **what a series follow should contribute to the inbox**. Amend it to record that the second one is now answered and shipped:

- A series follow contributes only books first published in `recencyFloor()` or later — a rolling `currentYear - 1`, applied at insert so nothing already queued disappears when the year turns.
- `release` is re-keyed to `unique(follow_id, match_key)`, so the same book from two providers is one row rather than two. This was **563 of 1,095 rows**.
- The untriaged pile was deleted (not dismissed — dismissal blocks re-insert, which would have suppressed books nobody triaged), leaving the 343 rows that carry real decisions.
- Designed in `docs/superpowers/specs/2026-09-29-follow-model-and-recency-design.md`; migration `0010`.
- **Author follows remain open**, and are slice 2. What is left is a Follow button on `/creators/:id` and the `listInboxCandidates` change — it hard-filters `f.target_type = 'series'` and inner-joins `series` for the group header.
- The backlist workspace is slice 3.

Today is 2026-09-30. Do **not** invent a PR number for this branch; slices 1-3 of the creators work were PRs #50, #51 and #52.

- [ ] **Step 2: Commit**

```bash
/usr/bin/git add ROADMAP.md
/usr/bin/git commit -m "docs: record the recency window and release dedupe"
```

---

## Live run (controller, after the branch merges)

Not a task — the executing session must not touch `data/app.db`. These are the steps for the human afterwards.

1. Take a WAL-safe backup. A plain `cp` silently omits the WAL, which cost a backup during the creator merge:
   ```bash
   sqlite3 data/app.db ".backup data/app.db.pre-recency-20260930.bak"
   sqlite3 data/app.db.pre-recency-20260930.bak "SELECT count(*) FROM work;"   # must match live
   ```
2. Start the app. Migration `0010` runs on the first query: it deletes the untriaged rows, backfills keys, collapses duplicates and swaps the index.
3. Confirm the shape:
   ```bash
   sqlite3 -header -column data/app.db "SELECT state, count(*) rows FROM release GROUP BY state;"
   ```
   Expected: 66 `added`, 277 `dismissed`, nothing else.
4. Run a release check from `/follows`, then confirm the inbox is in the expected range:
   ```bash
   sqlite3 data/app.db "SELECT count(*) FROM release WHERE state IN ('new','seen');"
   ```
   Expected: roughly 81, and certainly not four figures.

## Verification

- `npm test` — 537 existing plus 11 new (6 in Task 1, 5 in Task 2) = 548.
- `npm run typecheck` — exits 0.
- `npm run e2e` — 10 specs. The suite takes about 16 seconds; the controller runs it, not a subagent, because it rebuilds and serves the app.
- Both non-vacuity proofs from Task 1 Step 9 and Task 2 Step 9 reported with their before/after results.
- The migration probe from Task 2 Step 10 reporting 343 / 0 / 0.

## Out of scope for this slice

- Author follows: the Follow button on `/creators/:id`, and `listInboxCandidates` dropping its `target_type = 'series'` filter. Slice 2.
- The backlist workspace at `/follows/:id/backlist`, and widening `AddStatus` to the full `LibraryStatus` vocabulary. Slice 3.
- Changing how `isSeriesEntry` decides. A separate question, and a smaller one once volume drops.
- Undo for dismissals, and fuzzy duplicate review (one case in 1,095 rows).
