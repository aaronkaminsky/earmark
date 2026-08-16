# Photo Capture — Slice 1b (Capture and Review UI) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Slice 1a's scanning pipeline two screens — capture a shelf photograph at `/scan`, review and add the extracted books at `/scan/:batchId`.

**Architecture:** `/scan` resizes the chosen photo in the browser to 2576px on the long edge, prices it per model with the already-shipped `estimateCost`, and posts it to an action that runs `extractBooks` → `createBatchFromPhoto` → `recordVisionUsage` → `processBatch` inline, then redirects. `/scan/:batchId` reads the batch through `scanBatch`, groups rows by the decision each needs, flags candidates already in the library, and submits one bulk add through `addScannedBooks`. A small authed resource route serves the stored photograph, which lives outside `public/`.

**Tech Stack:** TypeScript, React Router 8 (flat file routes, `useSubmit`/`useNavigation`), Drizzle ORM + better-sqlite3, Tailwind, Vitest, Playwright.

Spec: `docs/superpowers/specs/2026-08-15-photo-capture-slice-1b-design.md`
Parent spec: `docs/superpowers/specs/2026-08-13-photo-book-capture-design.md`

## Global Constraints

- **Baseline before this plan: 408 tests passing across 33 files, typecheck clean.** Verified 2026-08-15. Every task must leave the whole suite green.
- Run `npx vitest run <file>` for one file, `npm test` for the suite, `npm run typecheck` before every commit. `npm run typecheck` runs `react-router typegen` first, which is what generates the `./+types/*` modules new routes import — a new route will not typecheck until it has been run once.
- **Never import a `*.server.ts` module from component code.** React Router strips server modules from the client bundle; a component-level import is a build error. Loaders and actions may import them freely. This is why Task 1 exists.
- Client-side estimates come from `app/lib/vision-pricing.ts`, which is client-safe by design. Do not recompute prices anywhere else.
- The submit button on `/scan` renders `disabled` from the server and is enabled only by the resize script. Do not "fix" this — it is both the no-JavaScript guard and the double-charge guard.
- Photo batches never reach `/import` or `/import/:batchId`. Nothing in this plan may relax that.
- `addScannedBooks` re-validates batch ownership, candidate index, and library status server-side. Client-side grouping is convenience; never treat it as the boundary.
- Copy for a failed scan is per `VisionErrorKind`, exhaustively — nine kinds, not the six conditions the parent spec tables. A `Record<VisionErrorKind, string>` makes that a type error to forget.
- Statuses offered in the scan UI are `read`, `in_progress`, `want_to_read`, `abandoned`. `excluded` is a valid library status for validation but is never offered as a scan choice.
- No new npm dependencies. The resize uses `createImageBitmap` + `<canvas>`; the image route uses `node:fs`.

## File Structure

| File | Responsibility | Task |
|---|---|---|
| `app/lib/library-status.ts` | **Create.** Client-safe library-status list and guard, shared by routes and `scan.server.ts` | 1 |
| `app/lib/catalog.server.ts` | **Modify.** Export `findExistingWork`; `ingestCandidate` uses it | 2 |
| `app/lib/scan.server.ts` | **Modify.** Annotate candidates with an existing library entry; carry unavailable providers; add `batchId` to the run summary; add `scanCost` | 3, 4 |
| `app/routes/scans.$batchId.tsx` | **Create.** Authed `image/jpeg` for a batch's stored photograph | 5 |
| `app/routes/_app.scan.tsx` | **Create.** Capture page — loader, action, component | 6, 7, 8 |
| `app/routes/_app.scan_.$batchId.tsx` | **Create.** Review page — loader, action, component | 9, 10, 11 |
| `app/routes/_app.add.tsx` | **Modify.** "Scan a shelf" link | 12 |
| `README.md` | **Modify.** Photographs are sent to the Anthropic API; the two env vars | 12 |
| `app/routes/_app.import_.$batchId.tsx` | **Modify.** Two carried-over review fixes | 13 |
| `e2e/scan.spec.ts`, `playwright.config.ts` | **Create/modify.** End-to-end flow under `FIXTURE_VISION=1` | 14 |

**On component testing:** this project has no component-test setup — `tests/` covers loaders, actions and library modules in a node environment. Tasks 8 and 11 are therefore verified by `npm run typecheck`, `npm run build`, and the Playwright spec in Task 14. Do not add React Testing Library; that is a larger decision than this slice.

---

### Task 1: Client-safe library statuses

**Files:**
- Create: `app/lib/library-status.ts`
- Modify: `app/lib/scan.server.ts:12-19`
- Test: `tests/library-status.test.ts`

**Interfaces:**
- Consumes: `LibraryStatus` (type only) from `app/lib/import.server.ts`
- Produces: `LIBRARY_STATUSES: readonly LibraryStatus[]`, `SCAN_STATUSES: readonly LibraryStatus[]`, `isLibraryStatus(v: string): v is LibraryStatus`

`scan.server.ts` currently keeps this list privately, with a comment noting it duplicates the guard in `_app.series_.$id.tsx`. Both `/scan` routes need it in component code, which cannot import a `.server` module — so it moves to a client-safe home and `scan.server.ts` imports it back.

- [ ] **Step 1: Write the failing test**

Create `tests/library-status.test.ts`:

```ts
import { expect, test } from "vitest";
import { isLibraryStatus, LIBRARY_STATUSES, SCAN_STATUSES } from "../app/lib/library-status";

test("accepts every status the schema allows", () => {
  for (const s of ["want_to_read", "in_progress", "read", "abandoned", "excluded"]) {
    expect(isLibraryStatus(s)).toBe(true);
  }
  expect(LIBRARY_STATUSES).toHaveLength(5);
});

test("rejects anything else", () => {
  expect(isLibraryStatus("readd")).toBe(false);
  expect(isLibraryStatus("")).toBe(false);
  expect(isLibraryStatus("__proto__")).toBe(false);
});

test("the scan picker omits excluded", () => {
  expect(SCAN_STATUSES).toEqual(["read", "in_progress", "want_to_read", "abandoned"]);
  for (const s of SCAN_STATUSES) expect(isLibraryStatus(s)).toBe(true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/library-status.test.ts`
Expected: FAIL — `Failed to resolve import "../app/lib/library-status"`.

- [ ] **Step 3: Write the module**

Create `app/lib/library-status.ts`:

```ts
import type { LibraryStatus } from "./import.server";

/**
 * Client-safe: both /scan routes render these in component code, which cannot
 * import a *.server module. `import.server` is referenced for its type only, and
 * type imports are erased before the client bundle is built.
 */
export const LIBRARY_STATUSES = [
  "want_to_read", "in_progress", "read", "abandoned", "excluded",
] as const satisfies readonly LibraryStatus[];

/** What a scan offers. `excluded` is a valid status but not a thing you choose off a shelf. */
export const SCAN_STATUSES = [
  "read", "in_progress", "want_to_read", "abandoned",
] as const satisfies readonly LibraryStatus[];

export function isLibraryStatus(v: string): v is LibraryStatus {
  return (LIBRARY_STATUSES as readonly string[]).includes(v);
}
```

- [ ] **Step 4: Point `scan.server.ts` at it**

In `app/lib/scan.server.ts`, delete the local `LIBRARY_STATUSES` const and `isLibraryStatus` function (lines 12-19) along with their comment, and add to the imports:

```ts
import { isLibraryStatus } from "./library-status";
```

Leave `import { resolveItemWithCandidate, type LibraryStatus } from "./import.server";` as it is — `LibraryStatus` is still used in the file.

- [ ] **Step 5: Run the tests**

Run: `npx vitest run tests/library-status.test.ts tests/scan.test.ts`
Expected: PASS — 3 new tests, and every existing `scan.test.ts` test still green.

- [ ] **Step 6: Typecheck and commit**

```bash
npm run typecheck
git add app/lib/library-status.ts app/lib/scan.server.ts tests/library-status.test.ts
git commit -m "refactor: move library statuses to a client-safe module"
```

---

### Task 2: `findExistingWork`

**Files:**
- Modify: `app/lib/catalog.server.ts:22-47`
- Test: `tests/catalog.test.ts`

**Interfaces:**
- Produces: `findExistingWork(db: Db, c: WorkCandidate): number | null`

The review loader needs to know whether a candidate is already a work in the catalogue, without creating one. `ingestCandidate` already runs exactly that lookup chain before deciding to insert; this exposes the chain and makes `ingestCandidate` call it, so the two can never drift apart.

- [ ] **Step 1: Write the failing test**

Append to `tests/catalog.test.ts`:

```ts
test("findExistingWork matches an ingested candidate without creating one", async () => {
  const { createTestDb } = await import("../app/db/client.server");
  const { findExistingWork, ingestCandidate } = await import("../app/lib/catalog.server");
  const { work } = await import("../app/db/schema");
  const db = createTestDb();

  const candidate = {
    provider: "openlibrary", externalId: "OL1W", title: "Piranesi",
    authors: ["Susanna Clarke"], isbns: ["9781635575637"],
  };

  expect(findExistingWork(db, candidate)).toBeNull();

  const { workId } = ingestCandidate(db, candidate);

  expect(findExistingWork(db, candidate)).toBe(workId);
  // a different provider id for the same book still matches, by isbn
  expect(findExistingWork(db, { ...candidate, provider: "googlebooks", externalId: "GB9" })).toBe(workId);
  // and by title+author when there is no isbn at all
  expect(findExistingWork(db, {
    ...candidate, provider: "googlebooks", externalId: "GB9", isbns: [],
  })).toBe(workId);
  // the lookup must not have inserted anything
  expect(db.select().from(work).all()).toHaveLength(1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/catalog.test.ts -t findExistingWork`
Expected: FAIL — `findExistingWork is not a function`.

- [ ] **Step 3: Extract the chain**

In `app/lib/catalog.server.ts`, add after `findByIsbns` (line 34):

```ts
/**
 * The identity chain `ingestCandidate` uses, without the insert: external id, then
 * isbn, then title+author. Exported so a caller can ask "do we already have this?"
 * — the scan review list has to answer that for every candidate before anything is
 * added, and must not create works as a side effect of asking.
 */
export function findExistingWork(db: Db, c: WorkCandidate): number | null {
  const isbns = c.isbns.map((i) => cleanIsbn(i)).filter((i): i is string => !!i);
  return (
    findByExternalId(db, c.provider, c.externalId) ??
    findByIsbns(db, isbns) ??
    findWorkByMatchKey(db, matchKey(c.title, c.authors[0]))
  );
}
```

Then replace the chain inside `ingestCandidate` (lines 38-41) with a call to it:

```ts
export function ingestCandidate(db: Db, c: WorkCandidate): { workId: number; created: boolean } {
  const isbns = c.isbns.map((i) => cleanIsbn(i)).filter((i): i is string => !!i);
  const existing = findExistingWork(db, c);
  if (existing) {
```

`isbns` stays — the rest of `ingestCandidate` uses it to write the edition row.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/catalog.test.ts tests/import.test.ts tests/scan.test.ts`
Expected: PASS. `ingestCandidate`'s behaviour is unchanged, so the import and scan suites are the regression check.

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add app/lib/catalog.server.ts tests/catalog.test.ts
git commit -m "feat: expose the existing-work lookup used by ingestCandidate"
```

---

### Task 3: Annotate scanned candidates

**Files:**
- Modify: `app/lib/scan.server.ts:115-146`
- Test: `tests/scan.test.ts`

**Interfaces:**
- Consumes: `findExistingWork` (Task 2)
- Produces:
  ```ts
  export type ScanCandidate = WorkCandidate & { existing: { workId: number; status: string } | null };
  export type ScanItem = {
    id: number; status: string; workId: number | null; book: ExtractedBook;
    candidates: ScanCandidate[]; unavailable: string[];
  };
  ```

`workId` is what lets an added row link to the work it became; it is null until the row is added.

Two additions to what `scanBatch` returns. `existing` is what lets the review page say "already in your library" before anything is added — note it requires a **library entry**, not merely a work: a work can exist because a series release created it, which is not the same as owning or having read it. `unavailable` is what lets a no-match row offer Retry only when a provider was actually down.

- [ ] **Step 1: Write the failing test**

Append to `tests/scan.test.ts`:

```ts
test("scanBatch flags a candidate already in the library", async () => {
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = createTestDb();

  const owned: WorkCandidate = {
    provider: "openlibrary", externalId: "OL7W", title: "Piranesi",
    authors: ["Susanna Clarke"], isbns: [],
  };
  const { workId } = ingestCandidate(db, owned);
  upsertLibraryEntry(db, workId, { status: "read" });

  const { batchId } = createBatchFromPhoto(
    db,
    [{ title: "Piranesi", authors: ["Susanna Clarke"] }, { title: "Unowned", authors: [] }],
    { bytes: jpeg, width: 100, height: 100 },
  );
  const [a, b] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({ status: "needs_review", candidates: JSON.stringify([owned]) })
    .where(eq(importItem.id, a.id)).run();
  db.update(importItem).set({
    status: "needs_review",
    candidates: JSON.stringify([{ ...owned, externalId: "OL8W", title: "Unowned" }]),
  }).where(eq(importItem.id, b.id)).run();

  const found = scanBatch(db, batchId)!;
  expect(found.items[0].candidates[0].existing).toEqual({ workId, status: "read" });
  expect(found.items[1].candidates[0].existing).toBeNull();
});

test("scanBatch reports a work with no library entry as not owned", async () => {
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const db = createTestDb();

  const candidate: WorkCandidate = {
    provider: "openlibrary", externalId: "OL9W", title: "Known But Unowned",
    authors: ["Someone"], isbns: [],
  };
  ingestCandidate(db, candidate); // a work exists; no library entry does

  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Known But Unowned", authors: ["Someone"] }],
    { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({ status: "needs_review", candidates: JSON.stringify([candidate]) })
    .where(eq(importItem.id, item.id)).run();

  expect(scanBatch(db, batchId)!.items[0].candidates[0].existing).toBeNull();
});

test("scanBatch reports the work an added item became", async () => {
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const db = createTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "openlibrary", externalId: "OL-ADDED", title: "Added Already",
    authors: [], isbns: [],
  });

  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Added Already", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(scanBatch(db, batchId)!.items[0].workId).toBeNull();

  db.update(importItem).set({ status: "resolved", workId })
    .where(eq(importItem.id, item.id)).run();
  expect(scanBatch(db, batchId)!.items[0].workId).toBe(workId);
});

test("scanBatch carries the unavailable providers of a requeued item", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({ unavailableProviders: JSON.stringify(["openlibrary"]) })
    .where(eq(importItem.id, item.id)).run();

  expect(scanBatch(db, batchId)!.items[0].unavailable).toEqual(["openlibrary"]);
});

test("scanBatch tolerates unparseable unavailable providers", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({ unavailableProviders: "{not json" })
    .where(eq(importItem.id, item.id)).run();

  expect(scanBatch(db, batchId)!.items[0].unavailable).toEqual([]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/scan.test.ts -t "already in the library"`
Expected: FAIL — `expected undefined to equal { workId: 1, status: 'read' }`.

- [ ] **Step 3: Implement the annotation**

In `app/lib/scan.server.ts`, add to the imports:

```ts
import { findExistingWork } from "./catalog.server";
import { libraryEntry } from "../db/schema";
```

(`libraryEntry` joins the existing `import { importBatch, importItem, jobRun } from "../db/schema";` — extend that line rather than adding a second import from the same module.)

Replace the `ScanItem` type and the `scanBatch` body:

```ts
export type ScanCandidate = WorkCandidate & {
  /**
   * The library entry this candidate resolves to, if any. A work alone is not
   * enough: a work can exist because a series release created it, which says
   * nothing about whether it is on your shelf.
   */
  existing: { workId: number; status: string } | null;
};

export type ScanItem = {
  id: number;
  status: string;
  /** The work this item became once added; null until then. */
  workId: number | null;
  book: ExtractedBook;
  candidates: ScanCandidate[];
  unavailable: string[];
};

export function scanBatch(db: Db, batchId: number): {
  batch: typeof importBatch.$inferSelect;
  items: ScanItem[];
} | null {
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  if (!batch || batch.source !== "photo") return null;
  const items = db.select().from(importItem)
    .where(eq(importItem.batchId, batchId)).all()
    .map((i) => {
      let book: ExtractedBook;
      try {
        book = JSON.parse(i.raw) as ExtractedBook;
      } catch {
        book = { title: i.raw.slice(0, 80), authors: [] };
      }
      let parsed: WorkCandidate[];
      try {
        parsed = i.candidates ? (JSON.parse(i.candidates) as WorkCandidate[]) : [];
      } catch {
        parsed = [];
      }
      let unavailable: string[];
      try {
        unavailable = i.unavailableProviders
          ? (JSON.parse(i.unavailableProviders) as string[])
          : [];
      } catch {
        unavailable = [];
      }
      const candidates = parsed.map((c) => {
        const workId = findExistingWork(db, c);
        const [entry] = workId
          ? db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all()
          : [];
        return { ...c, existing: entry ? { workId, status: entry.status } : null };
      });
      return { id: i.id, status: i.status, workId: i.workId, book, candidates, unavailable };
    });
  return { batch, items };
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/scan.test.ts`
Expected: PASS — the five new tests plus every existing one.

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add app/lib/scan.server.ts tests/scan.test.ts
git commit -m "feat: flag scanned candidates already in the library"
```

---

### Task 4: Attribute a scan's cost to its batch

**Files:**
- Modify: `app/lib/scan.server.ts:32-81`
- Test: `tests/scan.test.ts`

**Interfaces:**
- Produces:
  ```ts
  recordVisionUsage(db: Db, usage: VisionUsage, books: number, batchId?: number): void
  scanCost(db: Db, batchId: number): number | null
  ```

1a records a `job_run` row per scan with no reference to the batch, so the review page can only report the lifetime total. An optional `batchId` on the summary fixes that. `totalVisionSpend`'s structural guard ignores fields it does not know, so old rows keep counting exactly as before — and a scan that produced no books still records spend, with no batch to name.

- [ ] **Step 1: Write the failing test**

Append to `tests/scan.test.ts`:

```ts
test("scanCost prices the run recorded against a batch", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  recordVisionUsage(
    db,
    { model: "claude-sonnet-5", inputTokens: 4784, outputTokens: 900 },
    1,
    batchId,
  );

  const prices = PRICES["claude-sonnet-5"];
  const expected = (4784 / 1e6) * prices.input + (900 / 1e6) * prices.output;
  expect(scanCost(db, batchId)).toBeCloseTo(expected, 10);
  expect(totalVisionSpend(db).usd).toBeCloseTo(expected, 10);
});

test("scanCost is null for a batch with no recorded run", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  expect(scanCost(db, batchId)).toBeNull();
});

test("a scan recorded without a batch still counts toward the total", async () => {
  const db = createTestDb();
  recordVisionUsage(db, { model: "claude-haiku-4-5", inputTokens: 1600, outputTokens: 400 }, 0);
  expect(totalVisionSpend(db).scans).toBe(1);
  expect(scanCost(db, 999)).toBeNull();
});

test("scanCost ignores a run whose served model has no price", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  recordVisionUsage(
    db,
    { servedBy: "claude-something-unpriced", inputTokens: 1000, outputTokens: 100 },
    1,
    batchId,
  );
  expect(scanCost(db, batchId)).toBeNull();
});
```

Add `scanCost` to the existing import from `../app/lib/scan.server` at the top of the file.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/scan.test.ts -t scanCost`
Expected: FAIL — `scanCost is not a function`.

- [ ] **Step 3: Implement**

In `app/lib/scan.server.ts`, add `batchId` to the summary type:

```ts
export type VisionRunSummary = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  inputPricePerMTok?: number;
  outputPricePerMTok?: number;
  books: number;
  /**
   * Absent when the scan produced no books — there is no batch to name, but the
   * scan was still charged for and still belongs in the total.
   */
  batchId?: number;
};
```

Extend `recordVisionUsage`:

```ts
export function recordVisionUsage(
  db: Db,
  usage: VisionUsage,
  books: number,
  batchId?: number,
): void {
  const prices = usage.model ? PRICES[usage.model] : undefined;
  const summary: VisionRunSummary = {
    model: usage.model ?? usage.servedBy,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    inputPricePerMTok: prices?.input,
    outputPricePerMTok: prices?.output,
    books,
    ...(batchId === undefined ? {} : { batchId }),
  };
  db.insert(jobRun).values({
    type: "vision_scan",
    status: "done",
    summary: JSON.stringify(summary),
    finishedAt: new Date().toISOString(),
  }).run();
}
```

Add `scanCost` directly below `totalVisionSpend`:

```ts
/**
 * What one scan cost, from its own stored price snapshot. Null when no run names
 * this batch (a batch from before this was recorded) or when the served model had
 * no price to snapshot — the same structural guard totalVisionSpend applies. Null
 * means "cannot say", and the caller must not render it as zero.
 */
export function scanCost(db: Db, batchId: number): number | null {
  const rows = db.$client.prepare(
    `SELECT summary FROM job_run
     WHERE type = 'vision_scan' AND status = 'done' AND summary IS NOT NULL
     ORDER BY started_at DESC, id DESC`,
  ).all() as { summary: string }[];

  const n = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

  for (const row of rows) {
    let s: VisionRunSummary;
    try {
      s = JSON.parse(row.summary) as VisionRunSummary;
    } catch {
      continue;
    }
    if (s.batchId !== batchId) continue;
    if (!n(s.inputTokens) || !n(s.outputTokens) || !n(s.inputPricePerMTok) || !n(s.outputPricePerMTok)) {
      return null;
    }
    return actualCost(
      { inputTokens: s.inputTokens, outputTokens: s.outputTokens },
      { input: s.inputPricePerMTok, output: s.outputPricePerMTok },
    );
  }
  return null;
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/scan.test.ts`
Expected: PASS, including the pre-existing `totalVisionSpend` tests.

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add app/lib/scan.server.ts tests/scan.test.ts
git commit -m "feat: attribute a vision run to its batch and price it"
```

---

### Task 5: The scan image route

**Files:**
- Create: `app/routes/scans.$batchId.tsx`
- Test: `tests/routes.scan-image.test.ts`

**Interfaces:**
- Produces: `GET /scans/:batchId` → `image/jpeg`, or 404

Deliberately outside the `_app.` layout — this returns bytes, not a page. The file lives under `scansDir()`, which is not served statically, so this route is the only way to see it, and it requires a session.

- [ ] **Step 1: Write the failing test**

Create `tests/routes.scan-image.test.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { beforeAll, beforeEach, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});
beforeEach(() => {
  process.env.SCANS_DIR = mkdtempSync(join(tmpdir(), "scans-"));
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

test("serves the stored photograph for a photo batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { loader } = await import("../app/routes/scans.$batchId");

  const { batchId } = createBatchFromPhoto(
    getDb(), [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 10, height: 10 },
  );

  const res: any = await (loader as any)({
    request: await authedRequest(`http://x/scans/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("image/jpeg");
  expect(Buffer.from(await res.arrayBuffer())).toEqual(jpeg);
});

test("requires a session", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { loader } = await import("../app/routes/scans.$batchId");

  const { batchId } = createBatchFromPhoto(
    getDb(), [{ title: "Anything", authors: [] }], { bytes: jpeg, width: 10, height: 10 },
  );

  let caught: any;
  try {
    await (loader as any)({
      request: new Request(`http://x/scans/${batchId}`),
      params: { batchId: String(batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(302);
  expect(caught.headers.get("Location")).toBe("/login");
});

test("404s for a non-photo batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { loader } = await import("../app/routes/scans.$batchId");

  const [batch] = getDb().insert(importBatch).values({ source: "sjpl" }).returning().all();

  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest(`http://x/scans/${batch.id}`),
      params: { batchId: String(batch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("404s when the file is gone", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { loader } = await import("../app/routes/scans.$batchId");

  const [batch] = getDb().insert(importBatch)
    .values({ source: "photo", imagePath: "/nowhere/at/all.jpg" }).returning().all();

  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest(`http://x/scans/${batch.id}`),
      params: { batchId: String(batch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("404s for a batch id that is not a number", async () => {
  const { loader } = await import("../app/routes/scans.$batchId");
  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest("http://x/scans/nope"),
      params: { batchId: "nope" },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/routes.scan-image.test.ts`
Expected: FAIL — `Failed to resolve import "../app/routes/scans.$batchId"`.

- [ ] **Step 3: Write the route**

Create `app/routes/scans.$batchId.tsx`:

```tsx
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import type { Route } from "./+types/scans.$batchId";
import { getDb } from "../db/client.server";
import { importBatch } from "../db/schema";
import { requireAuth } from "../lib/auth.server";

/**
 * The scan image lives under SCANS_DIR, outside public/, so this is the only way
 * to see it — and it needs the same session every other page does. Outside the
 * _app layout on purpose: it returns bytes, not a page.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const batchId = Number(params.batchId);
  if (!Number.isInteger(batchId)) throw new Response("not found", { status: 404 });

  const db = getDb();
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  if (!batch || batch.source !== "photo" || !batch.imagePath) {
    throw new Response("not found", { status: 404 });
  }

  let bytes: Buffer;
  try {
    bytes = readFileSync(batch.imagePath);
  } catch {
    // The row can outlive its file — a restored database, a cleared volume.
    throw new Response("not found", { status: 404 });
  }

  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(bytes.byteLength),
      // Private: it is one user's photograph, and it never changes once written.
      "Cache-Control": "private, max-age=3600",
    },
  });
}
```

- [ ] **Step 4: Run the tests**

Run: `npm run typecheck && npx vitest run tests/routes.scan-image.test.ts`
Expected: typegen writes `.react-router/types/app/routes/+types/scans.$batchId.ts`, then 5 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add app/routes/scans.\$batchId.tsx tests/routes.scan-image.test.ts
git commit -m "feat: serve a scan's photograph behind auth"
```

---

### Task 6: `/scan` loader

**Files:**
- Create: `app/routes/_app.scan.tsx`
- Test: `tests/routes.scan.test.ts`

**Interfaces:**
- Consumes: `totalVisionSpend` (1a), `anthropicApiKey`/`defaultVisionModel`/`fixtureVision` (1a), `VISION_MODELS`/`PRICES` (1a)
- Produces: loader data
  ```ts
  {
    configured: boolean;
    defaultModel: VisionModel;
    models: { id: VisionModel; label: string; prices: { input: number; output: number } }[];
    spend: { usd: number; scans: number; since: string | null };
  }
  ```

This task creates the file with a loader and a placeholder component; Task 7 adds the action and Task 8 replaces the component. A missing key is reported here rather than after a photograph has been taken — but `FIXTURE_VISION=1` needs no key, which is what lets the e2e run.

- [ ] **Step 1: Write the failing test**

Create `tests/routes.scan.test.ts`:

```ts
import bcrypt from "bcryptjs";
import { afterEach, beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.FIXTURE_VISION;
  delete process.env.VISION_MODEL;
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

test("loader reports a missing key", async () => {
  const { loader } = await import("../app/routes/_app.scan");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.configured).toBe(false);
});

test("loader reports configured when a key is set", async () => {
  process.env.ANTHROPIC_API_KEY = "sk-test";
  const { loader } = await import("../app/routes/_app.scan");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.configured).toBe(true);
});

test("fixture mode needs no key", async () => {
  process.env.FIXTURE_VISION = "1";
  const { loader } = await import("../app/routes/_app.scan");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.configured).toBe(true);
});

test("loader offers exactly the three allowlisted models with their prices", async () => {
  const { loader } = await import("../app/routes/_app.scan");
  const { PRICES } = await import("../app/lib/vision-pricing");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });

  expect(data.models.map((m: any) => m.id))
    .toEqual(["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"]);
  for (const m of data.models) {
    expect(m.prices).toEqual(PRICES[m.id as keyof typeof PRICES]);
    expect(typeof m.label).toBe("string");
  }
  expect(data.defaultModel).toBe("claude-opus-5");
});

test("loader honours VISION_MODEL as the default", async () => {
  process.env.VISION_MODEL = "claude-haiku-4-5";
  const { loader } = await import("../app/routes/_app.scan");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.defaultModel).toBe("claude-haiku-4-5");
});

test("loader reports the running spend", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { recordVisionUsage } = await import("../app/lib/scan.server");
  const { loader } = await import("../app/routes/_app.scan");

  recordVisionUsage(getDb(), { model: "claude-haiku-4-5", inputTokens: 1600, outputTokens: 400 }, 2);

  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.spend.scans).toBe(1);
  expect(data.spend.usd).toBeGreaterThan(0);
});

test("loader requires a session", async () => {
  const { loader } = await import("../app/routes/_app.scan");
  let caught: any;
  try {
    await (loader as any)({ request: new Request("http://x/scan") });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(302);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/routes.scan.test.ts`
Expected: FAIL — `Failed to resolve import "../app/routes/_app.scan"`.

- [ ] **Step 3: Write the loader**

Create `app/routes/_app.scan.tsx`:

```tsx
import type { Route } from "./+types/_app.scan";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { anthropicApiKey, defaultVisionModel, fixtureVision } from "../lib/config.server";
import { totalVisionSpend } from "../lib/scan.server";
import { PRICES, VISION_MODELS, type VisionModel } from "../lib/vision-pricing";

const MODEL_LABELS: Record<VisionModel, string> = {
  "claude-opus-5": "Opus 5",
  "claude-sonnet-5": "Sonnet 5",
  "claude-haiku-4-5": "Haiku 4.5",
};

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  return {
    // Fixture mode calls no API, so it needs no key — that is what lets the e2e run.
    configured: anthropicApiKey() !== undefined || fixtureVision(),
    defaultModel: defaultVisionModel(),
    models: VISION_MODELS.map((id) => ({ id, label: MODEL_LABELS[id], prices: PRICES[id] })),
    spend: totalVisionSpend(db),
  };
}

export default function ScanPage() {
  return <PageHeader title="Scan" />;
}
```

- [ ] **Step 4: Run the tests**

Run: `npm run typecheck && npx vitest run tests/routes.scan.test.ts`
Expected: 7 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.scan.tsx tests/routes.scan.test.ts
git commit -m "feat: add the /scan loader"
```

---

### Task 7: `/scan` action

**Files:**
- Modify: `app/routes/_app.scan.tsx`
- Test: `tests/routes.scan.test.ts`

**Interfaces:**
- Consumes: `extractBooks`, `VisionError`, `VisionErrorKind` (1a); `createBatchFromPhoto`, `recordVisionUsage` (1a, extended in Task 4); `processBatch` (1a); `isLibraryStatus` (Task 1)
- Produces: action data `{ error: string } | { empty: true }`, or a redirect to `/scan/:batchId?status=<status>`

Order is load-bearing: the batch is created before usage is recorded, so the run can name it. A scan that yields no books still records what it cost, because you were charged for it.

- [ ] **Step 1: Add the vision mock to the test file**

The action's failure paths need `extractBooks` to behave differently per test. This project mocks
with `vi.mock(path, factory)` — it never spies on ESM exports, because Vitest's ESM namespaces are
not reliably configurable. A factory over a hoisted holder gives per-test control while keeping the
real `VisionError` class, so the action's `instanceof` check still matches.

Add at the very top of `tests/routes.scan.test.ts`, above `beforeAll`:

```ts
import type { Extraction } from "../app/providers/vision.server";

/** vi.mock factories are hoisted above imports, so the holder must be too. */
const vision = vi.hoisted(() => ({ impl: null as null | (() => Promise<Extraction>) }));

vi.mock("../app/providers/vision.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/providers/vision.server")>();
  return {
    ...actual,
    extractBooks: (
      image: Parameters<typeof actual.extractBooks>[0],
      opts: Parameters<typeof actual.extractBooks>[1],
    ) => (vision.impl ? vision.impl() : actual.extractBooks(image, opts)),
  };
});
```

and reset it in the existing `afterEach`:

```ts
afterEach(() => {
  vision.impl = null;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.FIXTURE_VISION;
  delete process.env.VISION_MODEL;
});
```

With `impl` null the real `extractBooks` runs, which under `FIXTURE_VISION=1` returns the three
fixture books and touches no network.

- [ ] **Step 2: Write the failing tests**

Append to `tests/routes.scan.test.ts`:

```ts
function scanForm(over: Record<string, string> = {}) {
  const form = new FormData();
  form.set("image", new File([Buffer.from([0xff, 0xd8, 0xff, 0xe0])], "s.jpg", { type: "image/jpeg" }));
  form.set("width", "2576");
  form.set("height", "1932");
  form.set("model", "claude-sonnet-5");
  form.set("status", "read");
  for (const [k, v] of Object.entries(over)) form.set(k, v);
  return form;
}

test("action rejects a model outside the allowlist", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", {
      method: "POST", body: scanForm({ model: "gpt-4o" }),
    }),
  });
  expect(res).toMatchObject({ error: expect.stringContaining("model") });
});

test("action rejects an oversized photo", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const form = scanForm();
  form.set(
    "image",
    new File([Buffer.alloc(9 * 1024 * 1024)], "big.jpg", { type: "image/jpeg" }),
  );
  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", { method: "POST", body: form }),
  });
  expect(res).toMatchObject({ error: expect.stringContaining("too large") });
});

test("action rejects an oversized body before parsing it", async () => {
  process.env.FIXTURE_VISION = "1";
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const { action } = await import("../app/routes/_app.scan");
  const cookie = (await createSessionCookie("pw"))!;

  // `content-length` is a forbidden header name, so a real Request will not carry a
  // hand-set one — the guard is exercised through the minimal shape the action uses.
  let parsed = false;
  const request = {
    headers: new Headers({ Cookie: cookie, "content-length": String(9 * 1024 * 1024) }),
    formData: async () => {
      parsed = true;
      return scanForm();
    },
  };

  const res: any = await (action as any)({ request });
  expect(res).toMatchObject({ error: expect.stringContaining("too large") });
  expect(parsed).toBe(false);
});

test("action rejects a non-image upload", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const form = scanForm();
  form.set("image", new File([Buffer.from("nope")], "s.txt", { type: "text/plain" }));
  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", { method: "POST", body: form }),
  });
  expect(res).toMatchObject({ error: expect.stringContaining("image") });
});

test("action rejects missing dimensions", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", {
      method: "POST", body: scanForm({ width: "0" }),
    }),
  });
  expect(res).toMatchObject({ error: expect.stringContaining("dimensions") });
});

test("action stages a batch and redirects carrying the status", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { scanCost } = await import("../app/lib/scan.server");

  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", {
      method: "POST", body: scanForm({ status: "want_to_read" }),
    }),
  });

  expect(res.status).toBe(302);
  const location = res.headers.get("Location") as string;
  expect(location).toMatch(/^\/scan\/\d+\?status=want_to_read$/);

  const batchId = Number(location.split("/")[2].split("?")[0]);
  const [batch] = getDb().select().from(importBatch).all();
  expect(batch.source).toBe("photo");
  expect(batch.imageWidth).toBe(2576);
  expect(batch.imageHeight).toBe(1932);
  // the run was recorded against the batch, so the review page can price it
  expect(scanCost(getDb(), batchId)).toBeGreaterThan(0);
});

test("action falls back to read for a status outside the allowlist", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", {
      method: "POST", body: scanForm({ status: "devoured" }),
    }),
  });
  expect(res.headers.get("Location")).toMatch(/\?status=read$/);
});

test("zero books creates no batch but still records the spend", async () => {
  process.env.FIXTURE_VISION = "1";
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { totalVisionSpend } = await import("../app/lib/scan.server");
  const { action } = await import("../app/routes/_app.scan");

  vision.impl = async () => ({
    books: [],
    usage: { model: "claude-sonnet-5", inputTokens: 4784, outputTokens: 100 },
  });

  const before = getDb().select().from(importBatch).all().length;
  const spendBefore = totalVisionSpend(getDb()).usd;

  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", { method: "POST", body: scanForm() }),
  });

  expect(res).toMatchObject({ empty: true });
  expect(getDb().select().from(importBatch).all()).toHaveLength(before);
  expect(totalVisionSpend(getDb()).usd).toBeGreaterThan(spendBefore);
});

test("each vision failure renders its own copy", async () => {
  const { VisionError } = await import("../app/providers/vision.server");
  const { action } = await import("../app/routes/_app.scan");
  process.env.FIXTURE_VISION = "1";

  const seen = new Set<string>();
  const kinds = [
    "not_configured", "key_rejected", "billing", "rate_limited", "overloaded",
    "unreachable", "refused", "truncated", "bad_response",
  ] as const;

  for (const kind of kinds) {
    vision.impl = async () => {
      throw new VisionError(kind, "boom");
    };
    const res: any = await (action as any)({
      request: await authedRequest("http://x/scan", { method: "POST", body: scanForm() }),
    });
    expect(res.error, kind).toEqual(expect.any(String));
    expect(res.error.length, kind).toBeGreaterThan(10);
    seen.add(res.error);
  }
  // nine kinds, nine distinct messages — no copy shared between two conditions
  expect(seen.size).toBe(kinds.length);
});

test("a charged failure still records its usage", async () => {
  process.env.FIXTURE_VISION = "1";
  const { getDb } = await import("../app/db/client.server");
  const { totalVisionSpend } = await import("../app/lib/scan.server");
  const { VisionError } = await import("../app/providers/vision.server");
  const { action } = await import("../app/routes/_app.scan");

  vision.impl = async () => {
    throw new VisionError("truncated", "cut off", {
      usage: { model: "claude-opus-5", inputTokens: 4784, outputTokens: 4096 },
    });
  };

  const before = totalVisionSpend(getDb()).usd;
  await (action as any)({
    request: await authedRequest("http://x/scan", { method: "POST", body: scanForm() }),
  });
  expect(totalVisionSpend(getDb()).usd).toBeGreaterThan(before);
});
```

Add `vi` to the vitest import at the top of the file: `import { afterEach, beforeAll, expect, test, vi } from "vitest";`

- [ ] **Step 3: Run tests to verify they fail**

Run: `npx vitest run tests/routes.scan.test.ts -t action`
Expected: FAIL — `action is not a function`.

- [ ] **Step 4: Write the action**

Add to `app/routes/_app.scan.tsx` — extend the existing imports and add the action below the loader:

```tsx
import { redirect } from "react-router";
import { getProviders } from "../providers/index.server";
import { extractBooks, VisionError, type ImageMediaType, type VisionErrorKind } from "../providers/vision.server";
import { processBatch } from "../lib/import.server";
import { createBatchFromPhoto, recordVisionUsage, totalVisionSpend } from "../lib/scan.server";
import { isLibraryStatus } from "../lib/library-status";
import { isVisionModel } from "../lib/vision-pricing";
```

```tsx
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

const MEDIA_TYPES: readonly ImageMediaType[] = [
  "image/jpeg", "image/png", "image/gif", "image/webp",
];

function isMediaType(v: string): v is ImageMediaType {
  return (MEDIA_TYPES as readonly string[]).includes(v);
}

/**
 * One message per kind, exhaustively — the Record makes a new VisionErrorKind a
 * type error rather than a silently generic message. `not_configured` normally
 * never reaches here (the loader renders that state instead) but is covered
 * anyway, since a key can be removed between page load and submit.
 */
const ERROR_COPY: Record<VisionErrorKind, string> = {
  not_configured:
    "ANTHROPIC_API_KEY is not set. See the README for how to configure scanning.",
  key_rejected:
    "The Anthropic API key was rejected. Check it hasn't been revoked or rotated.",
  billing:
    "Anthropic billing needs attention — check your account at console.anthropic.com.",
  rate_limited: "Too many scans just now. Wait a moment and try again.",
  overloaded: "Anthropic is busy right now. This one is worth retrying.",
  unreachable: "Could not reach the Anthropic API. Check this machine's connectivity.",
  refused: "The model declined to read this photograph. Try a different photo.",
  truncated:
    "That was too much shelf for one photo. Photograph a narrower section and try again.",
  bad_response: "The API returned something unreadable. Try that scan again.",
};

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);

  // Cheap guard first: refuse an oversized body before buffering it into memory.
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_UPLOAD_BYTES) {
    return { error: "That photo is too large — 8 MB is the limit after resizing." };
  }

  const form = await request.formData();

  const model = String(form.get("model") ?? "");
  if (!isVisionModel(model)) return { error: "Pick one of the offered models." };

  const image = form.get("image");
  if (!(image instanceof File) || image.size === 0) {
    return { error: "Choose a photo to scan." };
  }
  if (image.size > MAX_UPLOAD_BYTES) {
    return { error: "That photo is too large — 8 MB is the limit after resizing." };
  }
  if (!isMediaType(image.type)) {
    return { error: "That file is not an image the API can read." };
  }

  const width = Number(form.get("width"));
  const height = Number(form.get("height"));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return { error: "The photo's dimensions were missing — reselect the photo and try again." };
  }

  const rawStatus = String(form.get("status") ?? "");
  const status = isLibraryStatus(rawStatus) ? rawStatus : "read";

  const bytes = Buffer.from(await image.arrayBuffer());

  const db = getDb();
  let extraction;
  try {
    extraction = await extractBooks(
      { data: bytes.toString("base64"), mediaType: image.type },
      { model },
    );
  } catch (e) {
    if (e instanceof VisionError) {
      // A refusal or a truncated response was still billed. Record it before reporting.
      if (e.usage) recordVisionUsage(db, e.usage, 0);
      return { error: ERROR_COPY[e.kind] };
    }
    throw e;
  }

  const { books, usage } = extraction;

  if (!books.length) {
    // Charged either way, so it belongs in the total — with no batch to name.
    recordVisionUsage(db, usage, 0);
    return { empty: true as const };
  }

  // Batch first, so the usage record can name it and the review page can price the scan.
  const { batchId } = createBatchFromPhoto(db, books, { bytes, width, height });
  recordVisionUsage(db, usage, books.length, batchId);
  await processBatch(db, batchId, getProviders(db));

  return redirect(`/scan/${batchId}?status=${status}`);
}
```

- [ ] **Step 5: Run the tests**

Run: `npm run typecheck && npx vitest run tests/routes.scan.test.ts`
Expected: 17 tests PASS (7 loader, 10 action).

- [ ] **Step 6: Commit**

```bash
git add app/routes/_app.scan.tsx tests/routes.scan.test.ts
git commit -m "feat: stage a scan from an uploaded photograph"
```

---

### Task 8: `/scan` capture UI

**Files:**
- Modify: `app/routes/_app.scan.tsx`
- Verified by: `npm run typecheck`, `npm run build`, and Task 14's e2e

**Interfaces:**
- Consumes: the loader and action from Tasks 6-7; `estimateCost`, `formatUsd` (client-safe, 1a); `SCAN_STATUSES` (Task 1)

The one page in this app that needs JavaScript. Everything that follows exists to make that a stated, explained condition rather than a dead button.

- [ ] **Step 1: Replace the placeholder component**

In `app/routes/_app.scan.tsx`, add to the imports:

```tsx
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Form, Link, useActionData, useLoaderData, useNavigation, useSubmit } from "react-router";
import { Camera } from "lucide-react";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Select } from "../components/Select";
import { SCAN_STATUSES } from "../lib/library-status";
import { estimateCost, formatUsd } from "../lib/vision-pricing";
```

Replace `ScanPage` entirely:

```tsx
/** Matches Opus 5's high-resolution ceiling, so stored pixels are what the model saw. */
const MAX_EDGE = 2576;
const JPEG_QUALITY = 0.85;

type Resized = { blob: Blob; width: number; height: number };

async function resizeToJpeg(file: File): Promise<Resized> {
  // from-image so a phone's EXIF rotation is baked in — a sideways shelf reads badly.
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("this browser could not prepare the photo");
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
  );
  if (!blob) throw new Error("this browser could not encode the photo");
  return { blob, width, height };
}

export default function ScanPage() {
  const { configured, defaultModel, models, spend } = useLoaderData<typeof loader>();
  const data = useActionData<typeof action>();
  const navigation = useNavigation();
  const submit = useSubmit();

  const [model, setModel] = useState(defaultModel);
  const [preview, setPreview] = useState<{ url: string; width: number; height: number; bytes: number } | null>(null);
  const [prepError, setPrepError] = useState<string | null>(null);
  const resized = useRef<Resized | null>(null);

  const busy = navigation.state !== "idle";

  if (!configured) {
    return (
      <div>
        <PageHeader title="Scan" />
        <EmptyState
          icon={Camera}
          tone="warning"
          message="Scanning needs ANTHROPIC_API_KEY. See the README for how to set it."
        />
      </div>
    );
  }

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    setPrepError(null);
    try {
      const out = await resizeToJpeg(file);
      resized.current = out;
      setPreview((old) => {
        if (old) URL.revokeObjectURL(old.url);
        return {
          url: URL.createObjectURL(out.blob),
          width: out.width,
          height: out.height,
          bytes: out.blob.size,
        };
      });
    } catch (err) {
      resized.current = null;
      setPreview(null);
      setPrepError(err instanceof Error ? err.message : String(err));
    }
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const out = resized.current;
    if (!out) return;
    const body = new FormData(e.currentTarget);
    body.delete("photo"); // the original, full-size file — never sent
    body.set("image", out.blob, "scan.jpg");
    body.set("width", String(out.width));
    body.set("height", String(out.height));
    submit(body, { method: "post", encType: "multipart/form-data" });
  }

  return (
    <div>
      <PageHeader title="Scan" />

      <Form method="post" encType="multipart/form-data" onSubmit={onSubmit} className="max-w-md space-y-4">
        <label className="block cursor-pointer rounded-xl border-2 border-dashed border-gray-300 p-6 text-center dark:border-gray-700">
          <input type="file" name="photo" accept="image/*" capture="environment" className="sr-only" onChange={onPick} />
          {preview ? (
            <img src={preview.url} alt="" className="mx-auto max-h-56 rounded-lg" />
          ) : (
            <span className="flex flex-col items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
              <Camera className="h-8 w-8" aria-hidden="true" />
              <span className="font-medium text-gray-700 dark:text-gray-200">Take a photo of a shelf</span>
              <span>or choose one from this device</span>
            </span>
          )}
        </label>

        {preview ? (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {preview.width} × {preview.height} · {Math.round(preview.bytes / 1024)} KB after resizing
          </p>
        ) : null}

        <fieldset>
          <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
            Model
          </legend>
          <div className="space-y-1.5">
            {models.map((m) => {
              const range = preview ? estimateCost(preview.width, preview.height, m.id) : null;
              return (
                <label
                  key={m.id}
                  className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm has-[:checked]:border-orange-500 has-[:checked]:bg-orange-50 dark:border-gray-700 dark:has-[:checked]:bg-orange-900/20"
                >
                  <input
                    type="radio"
                    name="model"
                    value={m.id}
                    checked={model === m.id}
                    onChange={() => setModel(m.id)}
                  />
                  {m.label}
                  <span className="ml-auto tabular-nums text-gray-500 dark:text-gray-400">
                    {range ? `${formatUsd(range.low)}–${formatUsd(range.high)}` : "—"}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <label className="block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
            Add these as
          </span>
          <Select name="status" defaultValue="read" className="w-full">
            {SCAN_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
        </label>

        <Button type="submit" disabled={!preview || busy} className="w-full">
          {busy ? "Scanning…" : "Scan"}
        </Button>
        {busy ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Reading the shelf — this takes a few seconds. Don't leave the page.
          </p>
        ) : null}

        <noscript>
          <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
            Scanning needs JavaScript: your browser resizes the photo before it is sent, so a scan
            cannot start without it. Enable JavaScript for this site, or{" "}
            <Link to="/add" className="underline">add books by searching</Link> in the meantime.
          </p>
        </noscript>

        {prepError ? (
          <p className="text-sm text-red-600 dark:text-red-400">{prepError}</p>
        ) : null}
        {data && "error" in data && data.error ? (
          <p className="text-sm text-red-600 dark:text-red-400">{data.error}</p>
        ) : null}
        {data && "empty" in data ? (
          <p className="text-sm text-amber-600 dark:text-amber-400">
            No books found in that photo. More light, straighter on, and closer to the spines
            usually fixes it.
          </p>
        ) : null}

        <p className="border-l-2 border-orange-500/50 pl-2 text-xs text-gray-500 dark:text-gray-400">
          Photos are sent to the Anthropic API.
        </p>
        {spend.scans > 0 ? (
          <p className="text-center text-xs text-gray-500 dark:text-gray-400">
            {formatUsd(spend.usd)} across {spend.scans} scan{spend.scans === 1 ? "" : "s"}
            {spend.since ? ` since ${spend.since.slice(0, 10)}` : ""}
          </p>
        ) : null}
      </Form>
    </div>
  );
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: clean. If `imageOrientation` is rejected, the DOM lib is out of date — do **not** cast it away; report it, since dropping it silently breaks rotated phone photos.

- [ ] **Step 3: Build**

Run: `npm run build`
Expected: success. A failure mentioning a `.server` module means a server import leaked into component scope — `library-status.ts` and `vision-pricing.ts` are the client-safe ones.

- [ ] **Step 4: Look at it**

Run: `FIXTURE_VISION=1 npm run dev`, log in, open `/scan`. Confirm: prices read `—` before a photo; picking one fills them in and enables the button; the button reads "Scanning…" while it works. This is a look, not a test — Task 14 is the test.

- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.scan.tsx
git commit -m "feat: build the scan capture page"
```

---

### Task 9: `/scan/:batchId` loader

**Files:**
- Create: `app/routes/_app.scan_.$batchId.tsx`
- Test: `tests/routes.scan-batch.test.ts`

**Interfaces:**
- Consumes: `scanBatch` (Task 3), `scanCost`/`totalVisionSpend` (Task 4), `isLibraryStatus` (Task 1)
- Produces: loader data
  ```ts
  {
    batchId: number;
    status: LibraryStatus;               // default for every row's picker
    groups: { key: GroupKey; items: ScanItem[] }[];
    cost: number | null;
    spend: { usd: number; scans: number; since: string | null };
  }
  ```
  with `type GroupKey = "pick" | "ready" | "owned" | "no_match" | "added"`, exported for the component.

Grouping lives in the loader so it can be tested without rendering. Candidate count decides first: an item with several candidates always needs a choice, even when one of them is already owned.

- [ ] **Step 1: Write the failing test**

Create `tests/routes.scan-batch.test.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, expect, test } from "vitest";
import type { WorkCandidate } from "../app/providers/types";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});
beforeEach(() => {
  process.env.SCANS_DIR = mkdtempSync(join(tmpdir(), "scans-"));
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function candidate(over: Partial<WorkCandidate> = {}): WorkCandidate {
  return {
    provider: "openlibrary", externalId: "OL1W", title: "Piranesi",
    authors: ["Susanna Clarke"], isbns: [], ...over,
  };
}

/** Builds a batch whose items cover every group the page renders. */
async function fixture() {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = getDb();

  const owned = candidate({ externalId: "OL-OWNED", title: "Owned Book" });
  const { workId } = ingestCandidate(db, owned);
  upsertLibraryEntry(db, workId, { status: "read" });

  const { batchId } = createBatchFromPhoto(db, [
    { title: "Ambiguous", authors: [] },
    { title: "Ready", authors: [] },
    { title: "Owned Book", authors: [] },
    { title: "Missing", authors: [] },
  ], { bytes: jpeg, width: 2576, height: 1932 });

  const items = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  const set = (id: number, values: Record<string, unknown>) =>
    db.update(importItem).set(values).where(eq(importItem.id, id)).run();

  set(items[0].id, {
    status: "needs_review",
    candidates: JSON.stringify([
      candidate({ externalId: "OL-A", title: "Ambiguous One" }),
      candidate({ externalId: "OL-B", title: "Ambiguous Two" }),
    ]),
  });
  set(items[1].id, {
    status: "needs_review",
    candidates: JSON.stringify([candidate({ externalId: "OL-R", title: "Ready" })]),
  });
  set(items[2].id, { status: "needs_review", candidates: JSON.stringify([owned]) });
  set(items[3].id, { status: "unresolved", error: "no match" });

  return { batchId, items, workId };
}

function groupOf(data: any, key: string) {
  return data.groups.find((g: any) => g.key === key)?.items ?? [];
}

test("groups every row by the decision it needs", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });

  expect(groupOf(data, "pick").map((i: any) => i.book.title)).toEqual(["Ambiguous"]);
  expect(groupOf(data, "ready").map((i: any) => i.book.title)).toEqual(["Ready"]);
  expect(groupOf(data, "owned").map((i: any) => i.book.title)).toEqual(["Owned Book"]);
  expect(groupOf(data, "no_match").map((i: any) => i.book.title)).toEqual(["Missing"]);
  expect(groupOf(data, "added")).toEqual([]);
});

test("an owned book reports the entry it already has", async () => {
  const { batchId, workId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });

  expect(groupOf(data, "owned")[0].candidates[0].existing).toEqual({ workId, status: "read" });
});

test("a multi-candidate row stays under pick even when one candidate is owned", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  const db = getDb();

  const owned = candidate({ externalId: "OL-DUP", title: "Owned Twice" });
  const { workId } = ingestCandidate(db, owned);
  upsertLibraryEntry(db, workId, { status: "read" });

  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Owned Twice", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({
    status: "needs_review",
    candidates: JSON.stringify([owned, candidate({ externalId: "OL-OTHER", title: "Other" })]),
  }).where(eq(importItem.id, item.id)).run();

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });

  expect(groupOf(data, "pick")).toHaveLength(1);
  expect(groupOf(data, "owned")).toHaveLength(0);
  expect(groupOf(data, "pick")[0].candidates[0].existing).not.toBeNull();
});

test("carries a valid status through and falls back on a bad one", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const good: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}?status=want_to_read`),
    params: { batchId: String(batchId) },
  });
  expect(good.status).toBe("want_to_read");

  const bad: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}?status=devoured`),
    params: { batchId: String(batchId) },
  });
  expect(bad.status).toBe("read");

  const absent: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(absent.status).toBe("read");
});

test("reports this scan's cost when one was recorded", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { recordVisionUsage } = await import("../app/lib/scan.server");
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  recordVisionUsage(
    getDb(), { model: "claude-sonnet-5", inputTokens: 4784, outputTokens: 900 }, 4, batchId,
  );

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.cost).toBeGreaterThan(0);
  expect(data.spend.scans).toBe(1);
});

test("cost is null, not zero, when no run named the batch", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.cost).toBeNull();
});

test("404s for an sjpl batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const [batch] = getDb().insert(importBatch).values({ source: "sjpl" }).returning().all();

  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest(`http://x/scan/${batch.id}`),
      params: { batchId: String(batch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("requires a session", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  let caught: any;
  try {
    await (loader as any)({
      request: new Request(`http://x/scan/${batchId}`),
      params: { batchId: String(batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(302);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/routes.scan-batch.test.ts`
Expected: FAIL — `Failed to resolve import "../app/routes/_app.scan_.$batchId"`.

- [ ] **Step 3: Write the loader**

Create `app/routes/_app.scan_.$batchId.tsx`:

```tsx
import type { Route } from "./+types/_app.scan_.$batchId";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { isLibraryStatus } from "../lib/library-status";
import { scanBatch, scanCost, totalVisionSpend, type ScanItem } from "../lib/scan.server";

export type GroupKey = "pick" | "ready" | "owned" | "no_match" | "added";

export const GROUP_LABELS: Record<GroupKey, string> = {
  pick: "Pick a match",
  ready: "Ready to add",
  owned: "Already in your library",
  no_match: "No match",
  added: "Added",
};

/** The order the work needs doing: decisions first, settled rows last. */
const GROUP_ORDER: GroupKey[] = ["pick", "ready", "owned", "no_match", "added"];

/**
 * Candidate count decides before ownership does: a row with two candidates needs a
 * choice whether or not one of them is already on the shelf.
 */
function groupOf(item: ScanItem): GroupKey {
  if (item.status === "resolved" || item.status === "auto" || item.status === "duplicate") {
    return "added";
  }
  if (!item.candidates.length) return "no_match";
  if (item.candidates.length > 1) return "pick";
  return item.candidates[0].existing ? "owned" : "ready";
}

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const batchId = Number(params.batchId);
  if (!Number.isInteger(batchId)) throw new Response("not found", { status: 404 });

  const db = getDb();
  const found = scanBatch(db, batchId);
  if (!found) throw new Response("not found", { status: 404 });

  // The capture page's choice rides the URL: no item carries a library status until
  // it is added, so there is nowhere to store it. A stale or hand-typed value is
  // harmless because it is validated here.
  const raw = new URL(request.url).searchParams.get("status") ?? "";
  const status = isLibraryStatus(raw) ? raw : "read";

  const groups = GROUP_ORDER.map((key) => ({
    key,
    items: found.items.filter((i) => groupOf(i) === key),
  }));

  return {
    batchId,
    status,
    groups,
    cost: scanCost(db, batchId),
    spend: totalVisionSpend(db),
  };
}

export default function ScanBatchPage() {
  return <PageHeader title="Scan" />;
}
```

- [ ] **Step 4: Run the tests**

Run: `npm run typecheck && npx vitest run tests/routes.scan-batch.test.ts`
Expected: 8 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.scan_.\$batchId.tsx tests/routes.scan-batch.test.ts
git commit -m "feat: group a scanned batch for review"
```

---

### Task 10: `/scan/:batchId` action

**Files:**
- Modify: `app/routes/_app.scan_.$batchId.tsx`
- Test: `tests/routes.scan-batch.test.ts`

**Interfaces:**
- Consumes: `addScannedBooks` (1a), `retryItem`/`processBatch` (1a)
- Produces: action data `{ error: string } | { added: number } | null`

Two intents. `add` collects the checked rows; `retry` re-runs resolution for one item — and, like every other item lookup in this codebase now, scopes it to the batch in the URL rather than trusting the posted id.

- [ ] **Step 1: Write the failing tests**

Append to `tests/routes.scan-batch.test.ts`:

```ts
function addForm(rows: { itemId: number; candidateIndex: number; status: string }[]) {
  const form = new FormData();
  form.set("intent", "add");
  for (const r of rows) {
    form.set(`include.${r.itemId}`, "on");
    form.set(`candidate.${r.itemId}`, String(r.candidateIndex));
    form.set(`status.${r.itemId}`, r.status);
  }
  return form;
}

test("add attaches only the checked rows, with their own statuses", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem, libraryEntry, work } = await import("../app/db/schema");
  const { batchId, items } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, {
      method: "POST",
      body: addForm([
        { itemId: items[0].id, candidateIndex: 1, status: "want_to_read" },
        { itemId: items[1].id, candidateIndex: 0, status: "read" },
      ]),
    }),
    params: { batchId: String(batchId) },
  });

  expect(res).toMatchObject({ added: 2 });

  const db = getDb();
  const rows = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(rows.find((r) => r.id === items[0].id)!.status).toBe("resolved");
  expect(rows.find((r) => r.id === items[1].id)!.status).toBe("resolved");
  expect(rows.find((r) => r.id === items[3].id)!.status).toBe("unresolved");

  const titles = db.select().from(work).all().map((w) => w.title);
  expect(titles).toContain("Ambiguous Two"); // candidateIndex 1, not 0
  const entries = db.select().from(libraryEntry).all();
  const ambiguous = db.select().from(work).all().find((w) => w.title === "Ambiguous Two")!;
  expect(entries.find((e) => e.workId === ambiguous.id)!.status).toBe("want_to_read");
});

test("added rows move to the added group", async () => {
  const { batchId, items } = await fixture();
  const { action, loader } = await import("../app/routes/_app.scan_.$batchId");

  await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, {
      method: "POST",
      body: addForm([{ itemId: items[1].id, candidateIndex: 0, status: "read" }]),
    }),
    params: { batchId: String(batchId) },
  });

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(groupOf(data, "added").map((i: any) => i.book.title)).toEqual(["Ready"]);
  expect(groupOf(data, "ready")).toEqual([]);
});

test("add with nothing checked reports it rather than throwing", async () => {
  const { batchId } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const form = new FormData();
  form.set("intent", "add");

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, { method: "POST", body: form }),
    params: { batchId: String(batchId) },
  });
  expect(res).toMatchObject({ error: expect.stringContaining("Nothing") });
});

test("add refuses an item belonging to another batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem, libraryEntry } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { batchId } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const db = getDb();

  const other = createBatchFromPhoto(
    db, [{ title: "Elsewhere", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [foreign] = db.select().from(importItem).where(eq(importItem.batchId, other.batchId)).all();
  db.update(importItem).set({
    status: "needs_review", candidates: JSON.stringify([candidate({ externalId: "OL-X" })]),
  }).where(eq(importItem.id, foreign.id)).run();

  const before = db.select().from(libraryEntry).all().length;

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, {
      method: "POST",
      body: addForm([{ itemId: foreign.id, candidateIndex: 0, status: "read" }]),
    }),
    params: { batchId: String(batchId) },
  });

  expect(res).toMatchObject({ error: expect.any(String) });
  expect(db.select().from(libraryEntry).all()).toHaveLength(before);
});

test("add refuses a status outside the allowlist and adds nothing", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { libraryEntry } = await import("../app/db/schema");
  const { batchId, items } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");

  const before = getDb().select().from(libraryEntry).all().length;

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, {
      method: "POST",
      body: addForm([
        { itemId: items[1].id, candidateIndex: 0, status: "read" },
        { itemId: items[2].id, candidateIndex: 0, status: "devoured" },
      ]),
    }),
    params: { batchId: String(batchId) },
  });

  expect(res).toMatchObject({ error: expect.any(String) });
  // addScannedBooks runs in one transaction: a bad row rolls the good one back too
  expect(getDb().select().from(libraryEntry).all()).toHaveLength(before);
});

test("retry refuses an item from another batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { batchId } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const db = getDb();

  const other = createBatchFromPhoto(
    db, [{ title: "Elsewhere", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [foreign] = db.select().from(importItem).where(eq(importItem.batchId, other.batchId)).all();
  db.update(importItem).set({ status: "unresolved" }).where(eq(importItem.id, foreign.id)).run();

  const form = new FormData();
  form.set("retryItemId", String(foreign.id));

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/scan/${batchId}`, { method: "POST", body: form }),
      params: { batchId: String(batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);

  const [after] = db.select().from(importItem).where(eq(importItem.id, foreign.id)).all();
  expect(after.status).toBe("unresolved");
});

test("retry requeues an item in this batch and reprocesses it", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { batchId, items } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const db = getDb();

  db.update(importItem).set({ unavailableProviders: JSON.stringify(["openlibrary"]) })
    .where(eq(importItem.id, items[3].id)).run();

  const form = new FormData();
  form.set("retryItemId", String(items[3].id));

  const res: any = await (action as any)({
    request: await authedRequest(`http://x/scan/${batchId}`, { method: "POST", body: form }),
    params: { batchId: String(batchId) },
  });

  expect(res).toBeNull();
  // processBatch ran again: the item is no longer sitting on its stale outage record
  const [after] = db.select().from(importItem).where(eq(importItem.id, items[3].id)).all();
  expect(after.status).not.toBe("pending");
});

test("an unknown intent 400s", async () => {
  const { batchId } = await fixture();
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  const form = new FormData();
  form.set("intent", "delete-everything");

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/scan/${batchId}`, { method: "POST", body: form }),
      params: { batchId: String(batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("the action 404s on an sjpl batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { action } = await import("../app/routes/_app.scan_.$batchId");

  const [batch] = getDb().insert(importBatch).values({ source: "sjpl" }).returning().all();
  const form = new FormData();
  form.set("intent", "add");

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/scan/${batch.id}`, { method: "POST", body: form }),
      params: { batchId: String(batch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/routes.scan-batch.test.ts -t add`
Expected: FAIL — `action is not a function`.

- [ ] **Step 3: Write the action**

In `app/routes/_app.scan_.$batchId.tsx`, extend the imports:

```tsx
import { and, eq } from "drizzle-orm";
import { importItem } from "../db/schema";
import { processBatch, retryItem } from "../lib/import.server";
import { getProviders } from "../providers/index.server";
import { addScannedBooks, scanBatch, scanCost, totalVisionSpend, type ScanItem } from "../lib/scan.server";
```

Add below the loader:

```tsx
export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const batchId = Number(params.batchId);
  if (!Number.isInteger(batchId)) throw new Response("not found", { status: 404 });

  const db = getDb();
  // Guard above the intent chain, not inside one branch: this route only ever
  // operates on photo batches, and that should not depend on a check in another file.
  if (!scanBatch(db, batchId)) throw new Response("not found", { status: 404 });

  const form = await request.formData();

  // Retry is a submit button inside the same form as Add — a button carries one
  // name/value pair, so the item id travels as the value under its own name rather
  // than as a second field. Its presence is the intent.
  const retryRaw = form.get("retryItemId");
  if (retryRaw !== null) {
    const itemId = Number(retryRaw);
    const [item] = db.select().from(importItem)
      .where(and(eq(importItem.id, itemId), eq(importItem.batchId, batchId))).all();
    if (!item) throw new Response("item not found", { status: 404 });
    retryItem(db, item.id);
    await processBatch(db, batchId, getProviders(db));
    return null;
  }

  const intent = String(form.get("intent"));

  if (intent === "add") {
    const choices: { itemId: number; candidateIndex: number; status: string }[] = [];
    for (const key of form.keys()) {
      const match = /^include\.(\d+)$/.exec(key);
      if (!match) continue;
      const itemId = Number(match[1]);
      choices.push({
        itemId,
        candidateIndex: Number(form.get(`candidate.${itemId}`)),
        status: String(form.get(`status.${itemId}`) ?? "read"),
      });
    }
    if (!choices.length) return { error: "Nothing was selected." };

    try {
      // Validates batch ownership, candidate index and status itself, in one
      // transaction — a bad row takes the whole submission with it rather than
      // adding half a shelf.
      const added = addScannedBooks(db, batchId, choices);
      return { added };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  throw new Response("bad intent", { status: 400 });
}
```

- [ ] **Step 4: Run the tests**

Run: `npm run typecheck && npx vitest run tests/routes.scan-batch.test.ts`
Expected: 17 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.scan_.\$batchId.tsx tests/routes.scan-batch.test.ts
git commit -m "feat: add scanned books in one submission"
```

---

### Task 11: `/scan/:batchId` review UI

**Files:**
- Modify: `app/routes/_app.scan_.$batchId.tsx`
- Verified by: `npm run typecheck`, `npm run build`, and Task 14's e2e

**Interfaces:**
- Consumes: the loader and action from Tasks 9-10; `SCAN_STATUSES` (Task 1); `formatUsd` (1a)

- [ ] **Step 1: Replace the placeholder component**

Extend the imports:

```tsx
import { Form, Link, useActionData, useLoaderData } from "react-router";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { CoverThumb } from "../components/CoverThumb";
import { Select } from "../components/Select";
import { SCAN_STATUSES } from "../lib/library-status";
import { formatUsd } from "../lib/vision-pricing";
import { providerLabels } from "../providers/outage";
```

Replace `ScanBatchPage`:

```tsx
export default function ScanBatchPage() {
  const { batchId, status, groups, cost, spend } = useLoaderData<typeof loader>();
  const data = useActionData<typeof action>();

  const selectable = groups
    .filter((g) => g.key === "pick" || g.key === "ready" || g.key === "owned")
    .flatMap((g) => g.items);

  return (
    <div>
      <PageHeader title={`Scan #${batchId}`} />

      <details className="mb-6">
        <summary className="cursor-pointer text-sm text-gray-500 dark:text-gray-400">
          Show the photo
        </summary>
        <img src={`/scans/${batchId}`} alt="The scanned shelf" className="mt-2 max-h-96 rounded-xl" />
      </details>

      {data && "error" in data && data.error ? (
        <p className="mb-4 text-sm text-red-600 dark:text-red-400">
          Nothing was added — {data.error}
        </p>
      ) : null}
      {data && "added" in data ? (
        <p className="mb-4 text-sm text-green-700 dark:text-green-400">
          Added {data.added} book{data.added === 1 ? "" : "s"}.
        </p>
      ) : null}

      <Form method="post">
        {groups.map((group) => {
          if (!group.items.length) return null;
          return (
            <section key={group.key} className="mb-6">
              <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
                {GROUP_LABELS[group.key]} <Badge>{group.items.length}</Badge>
              </h2>
              <ul className="space-y-2">
                {group.items.map((item) => {
                  const addable = group.key === "pick" || group.key === "ready" || group.key === "owned";
                  const top = item.candidates[0];
                  return (
                    <li
                      key={item.id}
                      className="rounded-xl bg-white p-3 text-sm shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
                    >
                      <div className="flex items-center gap-3">
                        {addable ? (
                          <input
                            type="checkbox"
                            name={`include.${item.id}`}
                            defaultChecked={group.key !== "owned"}
                            aria-label={`Add ${top?.title ?? item.book.title}`}
                          />
                        ) : null}
                        <CoverThumb coverUrl={top?.coverUrl} mediaType={top?.mediaType ?? "book"} />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium">
                            {item.workId ? (
                              <Link to={`/works/${item.workId}`} className="hover:text-orange-600 dark:hover:text-orange-400">
                                {top?.title ?? item.book.title}
                              </Link>
                            ) : (
                              top?.title ?? item.book.title
                            )}
                            {top?.authors.length ? ` — ${top.authors.join(", ")}` : ""}
                            {top ? (
                              <span className="ml-1 text-gray-500 dark:text-gray-400">[{top.provider}]</span>
                            ) : null}
                          </div>
                          <div className="text-xs italic text-gray-500 dark:text-gray-400">
                            read as: “{item.book.title}
                            {item.book.authors.length ? ` · ${item.book.authors.join(", ")}` : ""}”
                          </div>
                          {group.key === "owned" && top?.existing ? (
                            <div className="mt-1">
                              <Badge tone={top.existing.status}>
                                Already in your library — {top.existing.status}
                              </Badge>
                            </div>
                          ) : null}
                          {group.key === "no_match" ? (
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <Link
                                to={`/add?q=${encodeURIComponent(item.book.title)}${
                                  item.book.authors[0]
                                    ? `&author=${encodeURIComponent(item.book.authors[0])}`
                                    : ""
                                }`}
                                className="text-xs underline hover:text-orange-600 dark:hover:text-orange-400"
                              >
                                Search for it
                              </Link>
                              {item.unavailable.length ? (
                                <>
                                  <span className="text-xs text-amber-600 dark:text-amber-400">
                                    {providerLabels(item.unavailable)} unavailable during the run
                                  </span>
                                  {/* Only offered here: retrying a clean miss misses identically. */}
                                  <Button
                                    type="submit"
                                    name="retryItemId"
                                    value={item.id}
                                    variant="secondary"
                                    size="sm"
                                  >
                                    Retry
                                  </Button>
                                </>
                              ) : null}
                            </div>
                          ) : null}
                          {group.key === "pick" ? (
                            <div className="mt-2 space-y-1">
                              {item.candidates.map((c, idx) => (
                                <label key={idx} className="flex items-center gap-2 text-xs">
                                  <input
                                    type="radio"
                                    name={`candidate.${item.id}`}
                                    value={idx}
                                    defaultChecked={idx === 0}
                                  />
                                  {c.title} — {c.authors.join(", ")} [{c.provider}]
                                  {c.existing ? (
                                    <Badge tone={c.existing.status}>in library</Badge>
                                  ) : null}
                                </label>
                              ))}
                            </div>
                          ) : (
                            <input type="hidden" name={`candidate.${item.id}`} value="0" />
                          )}
                        </div>
                        {addable ? (
                          <Select name={`status.${item.id}`} defaultValue={status}>
                            {SCAN_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                          </Select>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}

        {selectable.length ? (
          <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-orange-50 p-3 text-sm dark:bg-orange-900/20">
            <span className="text-gray-600 dark:text-gray-300">
              {cost !== null ? `This scan cost ${formatUsd(cost)}. ` : ""}
              {formatUsd(spend.usd)} across {spend.scans} scan{spend.scans === 1 ? "" : "s"}.
            </span>
            <Button type="submit" name="intent" value="add">Add books</Button>
          </div>
        ) : null}
      </Form>

      <p className="mt-6 text-sm">
        <Link to="/scan" className="underline hover:text-orange-600 dark:hover:text-orange-400">
          Scan another shelf
        </Link>
      </p>
    </div>
  );
}
```

Note the hidden `candidate.<id>` for single-candidate rows: `addScannedBooks` needs an index for every checked row, and a row with one candidate has no radio to supply it.

Both submit buttons live in the one form and discriminate by name: *Add books* posts `intent=add`, a *Retry* button posts `retryItemId=<id>`. That is why there is no hidden `intent` input — a hidden field would win over the Retry button's own name and every retry would submit as an add.

- [ ] **Step 2: Typecheck and build**

Run: `npm run typecheck && npm run build`
Expected: both clean.

- [ ] **Step 3: Look at it**

Run: `FIXTURE_VISION=1 npm run dev`, scan a photo, and confirm the groups render in order, the owned row is unchecked, and "Show the photo" displays the image.

- [ ] **Step 4: Commit**

```bash
git add app/routes/_app.scan_.\$batchId.tsx
git commit -m "feat: build the scan review page"
```

---

### Task 12: Entry point and README

**Files:**
- Modify: `app/routes/_app.add.tsx:102-108`
- Modify: `README.md`
- Test: `tests/routes.add.test.ts` (no change needed — this is a render-only change; verified by typecheck, build, and Task 14)

- [ ] **Step 1: Add the link**

In `app/routes/_app.add.tsx`, extend the existing hint paragraph below the search form:

```tsx
      <p className="mb-6 -mt-4 text-sm text-gray-500 dark:text-gray-400">
        Grouping books you already have into a series?{" "}
        <Link to="/series/new" className="underline hover:text-orange-600 dark:hover:text-orange-400">
          Create a series
        </Link>
        . Adding a whole shelf at once?{" "}
        <Link to="/scan" className="underline hover:text-orange-600 dark:hover:text-orange-400">
          Scan a photo
        </Link>
        .
      </p>
```

- [ ] **Step 2: Document the dependency**

Add to `README.md`, in the configuration section alongside the other environment variables:

```markdown
### Scanning a shelf by photograph

`/add` → "Scan a photo" opens `/scan`, where a photograph of a bookshelf is turned into
reviewable library rows.

**Photographs are sent to the Anthropic API.** That is inherent to the feature. A scan costs
single-digit cents and the running total is shown on the scan page.

| Variable | Meaning |
|---|---|
| `ANTHROPIC_API_KEY` | Required for scanning. Without it `/scan` says so instead of offering the camera. |
| `VISION_MODEL` | Optional. One of `claude-opus-5` (default), `claude-sonnet-5`, `claude-haiku-4-5`; also selectable per scan. |
| `SCANS_DIR` | Optional. Where scanned photographs are stored; defaults to `data/scans`. |
| `FIXTURE_VISION` | Set to `1` to run the whole flow against fixture data with no API key and no network. |

`/scan` is the one page in this app that requires JavaScript: the photo is resized in your
browser before it is sent.
```

- [ ] **Step 3: Verify and commit**

Run: `npm run typecheck && npm run build && npx vitest run tests/routes.add.test.ts`
Expected: clean, and the existing `/add` tests still pass.

```bash
git add app/routes/_app.add.tsx README.md
git commit -m "docs: link scanning from /add and document the API dependency"
```

---

### Task 13: Carried-over fixes on `/import/:batchId`

**Files:**
- Modify: `app/routes/_app.import_.$batchId.tsx:61-104`
- Test: `tests/routes.import.test.ts`

Both findings are from 1a's review, recorded on the ROADMAP's Slice 1b line. `skip` and `retry` take an unscoped `itemId`, so a POST to any batch URL can skip or reset any item in the database. And the photo-batch guard sits inside the `resolve` branch, relying on `processBatch`'s `!isPhoto` gate in a different file to keep the other intents honest.

- [ ] **Step 1: Write the failing tests**

Append to `tests/routes.import.test.ts`:

```ts
test("skip refuses an item from another batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const { eq } = await import("drizzle-orm");
  const { action } = await import("../app/routes/_app.import_.$batchId");
  const db = getDb();

  const a = createBatchFromJsonl(db, '{"title":"A / X.","authors":[],"isbns":[],"series":[]}');
  const b = createBatchFromJsonl(db, '{"title":"B / Y.","authors":[],"isbns":[],"series":[]}');
  const [itemInB] = db.select().from(importItem).where(eq(importItem.batchId, b.batchId)).all();

  const form = new FormData();
  form.set("intent", "skip");
  form.set("itemId", String(itemInB.id));

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/import/${a.batchId}`, { method: "POST", body: form }),
      params: { batchId: String(a.batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);

  const [after] = db.select().from(importItem).where(eq(importItem.id, itemInB.id)).all();
  expect(after.status).toBe("pending");
});

test("retry refuses an item from another batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const { eq } = await import("drizzle-orm");
  const { action } = await import("../app/routes/_app.import_.$batchId");
  const db = getDb();

  const a = createBatchFromJsonl(db, '{"title":"C / X.","authors":[],"isbns":[],"series":[]}');
  const b = createBatchFromJsonl(db, '{"title":"D / Y.","authors":[],"isbns":[],"series":[]}');
  const [itemInB] = db.select().from(importItem).where(eq(importItem.batchId, b.batchId)).all();
  db.update(importItem).set({ status: "unresolved" }).where(eq(importItem.id, itemInB.id)).run();

  const form = new FormData();
  form.set("intent", "retry");
  form.set("itemId", String(itemInB.id));

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/import/${a.batchId}`, { method: "POST", body: form }),
      params: { batchId: String(a.batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);

  const [after] = db.select().from(importItem).where(eq(importItem.id, itemInB.id)).all();
  expect(after.status).toBe("unresolved");
});

test("every intent 404s on a photo batch, not just resolve", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { eq } = await import("drizzle-orm");
  const { action } = await import("../app/routes/_app.import_.$batchId");
  const db = getDb();

  process.env.SCANS_DIR = process.env.SCANS_DIR ?? ".";
  const { batchId } = createBatchFromPhoto(
    db,
    [{ title: "Anything", authors: [] }],
    { bytes: Buffer.from([0xff, 0xd8]), width: 10, height: 10 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();

  for (const intent of ["skip", "retry", "retry_degraded", "resolve"]) {
    const form = new FormData();
    form.set("intent", intent);
    form.set("itemId", String(item.id));
    form.set("candidateIndex", "0");

    let caught: any;
    try {
      await (action as any)({
        request: await authedRequest(`http://x/import/${batchId}`, { method: "POST", body: form }),
        params: { batchId: String(batchId) },
      });
    } catch (e) {
      caught = e;
    }
    expect(caught, intent).toBeInstanceOf(Response);
    expect(caught.status, intent).toBe(404);
  }
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/routes.import.test.ts -t "another batch"`
Expected: FAIL — no Response is thrown; the item in batch B is skipped and reset.

- [ ] **Step 3: Hoist the guard and scope the lookups**

Replace the action in `app/routes/_app.import_.$batchId.tsx` (lines 61-104):

```tsx
export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const batchId = Number(params.batchId);

  // Above the intent chain, not inside one branch: this route is the SJPL triage
  // table, and photo batches belong to /scan/:batchId, whose resolve defaults differ
  // (source "vision", per-book status). A POST runs before the loader's own guard, so
  // this is the only thing standing in the way. Self-contained on purpose — it must
  // not depend on processBatch's !isPhoto gate in another file.
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  if (batch?.source === "photo") throw new Response("not found", { status: 404 });

  const form = await request.formData();
  const intent = String(form.get("intent"));

  /** Every per-item intent scopes to the batch in the URL; a bare item id is not authority. */
  function itemInBatch(id: number) {
    const [item] = db.select().from(importItem)
      .where(and(eq(importItem.id, id), eq(importItem.batchId, batchId))).all();
    if (!item) throw new Response("item not found", { status: 404 });
    return item;
  }

  if (intent === "resolve") {
    const item = itemInBatch(Number(form.get("itemId")));
    const candidates = JSON.parse(item.candidates ?? "[]") as WorkCandidate[];
    const rawCandidateIndex = form.get("candidateIndex");
    if (rawCandidateIndex === null || rawCandidateIndex === "") {
      throw new Response("bad candidate index", { status: 400 });
    }
    const candidateIndex = Number(rawCandidateIndex);
    if (!Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= candidates.length) {
      throw new Response("bad candidate index", { status: 400 });
    }
    resolveItemWithCandidate(db, item.id, candidates[candidateIndex]);
  } else if (intent === "skip") {
    skipItem(db, itemInBatch(Number(form.get("itemId"))).id);
  } else if (intent === "retry") {
    retryItem(db, itemInBatch(Number(form.get("itemId"))).id);
    await processBatch(db, batchId, getProviders(db));
  } else if (intent === "retry_degraded") {
    db.update(importItem).set({
      status: "pending", error: null, candidates: null, unavailableProviders: null,
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(importItem.batchId, batchId),
      isNotNull(importItem.unavailableProviders),
    )).run();
    await processBatch(db, batchId, getProviders(db));
  } else {
    throw new Response("bad intent", { status: 400 });
  }
  return null;
}
```

- [ ] **Step 4: Run the tests**

Run: `npm run typecheck && npx vitest run tests/routes.import.test.ts`
Expected: PASS, including the pre-existing "resolve with unknown itemId 404s" and "resolve with missing candidateIndex 400s".

- [ ] **Step 5: Commit**

```bash
git add app/routes/_app.import_.\$batchId.tsx tests/routes.import.test.ts
git commit -m "fix: scope import item intents to their batch and guard photo batches once"
```

---

### Task 14: End-to-end

**Files:**
- Create: `e2e/scan.spec.ts`
- Modify: `playwright.config.ts`

**Notes for the implementer:**
- The e2e suite shares one database (`data/e2e.db`) across specs — do not assume an empty library.
- In a fresh worktree, `npm ci` must be run there before Playwright works; the root checkout's `node_modules` is not shared.
- No binary fixture: the spec draws a large canvas in the page and hands it to the file input as a `File`, which exercises the real resize path (3000px down to 2576px).
- `FIXTURE_VISION=1` returns three books — *Dune*, *Jhereg*, and *A Book Nobody Stocks*. With `FIXTURE_PROVIDERS=1` the first two resolve and the third does not, so one run covers both an addable row and a no-match row.

- [ ] **Step 1: Give the dev server the fixture flags**

In `playwright.config.ts`, add to `webServer.env`:

```ts
      FIXTURE_VISION: "1",
      SCANS_DIR: "data/e2e-scans",
```

- [ ] **Step 2: Write the spec**

Create `e2e/scan.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("login → scan → review → add", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/add");
  await page.click("text=Scan a photo");
  await page.waitForURL("/scan");

  // Before a photo, no estimate and no way to spend money.
  await expect(page.locator("button[type=submit]")).toBeDisabled();

  // A 3000px canvas, so the browser genuinely has to resize it down to 2576.
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 3000;
    canvas.height = 2000;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#777";
    ctx.fillRect(0, 0, 3000, 2000);
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b!), "image/jpeg", 0.9),
    );
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "shelf.jpg", { type: "image/jpeg" }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });

  // The resize reports its result and the estimates stop reading "—".
  await expect(page.locator("body")).toContainText("2576 × 1717");
  await expect(page.locator("button[type=submit]")).toBeEnabled();

  await page.click("button[type=submit]");
  await page.waitForURL(/\/scan\/\d+\?status=read/);

  await expect(page.locator("h1")).toContainText("Scan #");
  await expect(page.locator("body")).toContainText("Ready to add");
  await expect(page.locator("body")).toContainText("No match");
  // the fixture's unresolvable spine offers a search instead of a dead end
  await expect(page.locator("a", { hasText: "Search for it" }).first()).toBeVisible();

  const dune = page.locator("li", { hasText: "Dune" }).first();
  await dune.locator("select").selectOption("want_to_read");

  await page.click("button:has-text('Add books')");
  await expect(page.locator("body")).toContainText("Added");

  await page.goto("/?q=dune");
  await expect(page.locator("table")).toContainText("Dune");
});
```

- [ ] **Step 3: Run it**

Run: `npm run e2e -- scan.spec.ts`
Expected: 1 test PASS. If the resize assertion fails on the exact dimensions, print what the page reports and check the rounding — `Math.round(2000 * 2576/3000)` is 1717.

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck && npm run e2e`
Expected: all Vitest files green (408 baseline plus this slice's additions), typecheck clean, all Playwright specs green.

- [ ] **Step 5: Commit**

```bash
git add e2e/scan.spec.ts playwright.config.ts
git commit -m "test: end-to-end scan from photo to added books"
```

---

## Spec Coverage

| Spec section | Task |
|---|---|
| Entry from `/add`, nav untouched | 12 |
| Blocking scan, pending state, disabled submit | 7, 8 |
| Estimates only after a photo | 8 |
| Cover art on review rows | 11 |
| Grouped by state | 9, 11 |
| Duplicates flagged and unchecked | 2, 3, 9, 11 |
| Search link, outage-only retry | 10, 11 |
| Adding keeps you on the batch | 10, 11 |
| Scanned photo viewable | 5, 11 |
| No-JavaScript explained | 8 |
| Status query parameter | 7, 9 |
| Per-scan cost | 4, 9, 11 |
| Six error conditions (nine kinds) | 6, 7 |
| Carried-over 1a review fixes | 13 |
| README note | 12 |
| Testing plan | every task, plus 14 |
