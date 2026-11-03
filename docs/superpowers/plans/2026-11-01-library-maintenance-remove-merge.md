# Library maintenance slice 1: Remove and Merge — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** add **Remove from library** and **Merge into another book…** to the work page. Every merge then combines the two library entries instead of silently dropping one.

**Architecture:**
- **Pure layer:** combining rules and display types live in `app/lib/merge-entries.ts`, which has no DB access and is safe to import from components.
- **DB layer:** `deleteWork` and the changed `mergeWorks` live in `app/lib/catalog.server.ts`. The read-only `workSnapshot` and `mergePreview` live in a new `app/lib/work-maintenance.server.ts`.
- **Route:** `app/routes/_app.works.$id.tsx` gains two intents and some loader data.
- **UI:** a new `app/components/LibraryMaintenance.tsx` holds the controls, so the route file (already 330 lines) doesn't grow much.

**Tech Stack:** React Router 8 (loaders/actions, `Form`), better-sqlite3 + drizzle, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-01-library-maintenance-remove-merge-design.md`

## Global Constraints

**UI copy, verbatim:**
- Remove disclosure label: `Remove from library…`
- Merge disclosure label: `Merge into another book…`
- History checkbox label: `I understand this book's read history will be deleted`
- 400 when the history confirm is missing: `Tick the confirmation to delete read history`
- No-undo sentence, used in both confirms: `There is no undo; the nightly backup is the only copy.`
- Merge search placeholder and aria-label: `Search your library by title or author`
- Dashboard notice after a remove: `Removed "<title>"`
- Work-page notice after a merge: `Merged "<title>" into this book.`

**Behaviour:**
- Status rank: read 5 > in_progress 4 > want_to_read 3 > abandoned 2 > excluded 1. On a tie, the kept work's status wins.
- The merge search runs only when `mergeQ` is at least 2 characters after trimming. It shows at most 10 results and never the current work.
- Foreign keys are ON in every DB, `createTestDb()` included, so delete order matters.
- No migration is needed. Do not touch `drizzle/`.

**Tests:**
- Every expect-empty assertion needs a positive control.
- Every ordering or precedence test needs input where the naive order gives the wrong answer.

**Commands:**
- Unit: `npx vitest run <file>`
- Full: `npm test`
- Typecheck: `npm run typecheck`
- e2e: `caffeinate -i npx playwright test e2e/<file>`. An e2e failure that coincides with a `pmset -g log` Sleep entry is environmental; re-run once.

---

## File structure

| File | Responsibility |
|---|---|
| `app/lib/merge-entries.ts` (new) | Pure: `EntryLike`, `SeriesLinkLike`, `WorkSnapshot`, `MergeOutcome`, `MergePreview`, `MergeCandidate` types; `STATUS_RANK`, `STATUS_LABEL`; `combineEntries`, `combineSeriesLinks`, `eventsText`, `seriesText`, `removalSummaryText`, `NO_UNDO` |
| `app/lib/catalog.server.ts` | `mergeWorks` combines entries; new `deleteWork` |
| `app/lib/series.server.ts` | `undoLastMerge` skips stored works that no longer exist |
| `app/lib/work-maintenance.server.ts` (new) | `workSnapshot`, `mergePreview` (read-only) |
| `app/routes/_app.works.$id.tsx` | loader: `snapshot`, `mergeQ`, `mergeResults`, `mergePreview`; actions `remove_work`, `merge_work`; merged notice; renders `LibraryMaintenance` |
| `app/components/LibraryMaintenance.tsx` (new) | the Remove and Merge disclosures and the preview |
| `app/routes/_app._index.tsx` | the "Removed" notice |
| `app/providers/fixture.server.ts` | reserved "Maint" fixture books for the e2e |
| `tests/merge-entries.test.ts` (new) | pure-function tests |
| `tests/catalog.test.ts` | `mergeWorks` combine test |
| `tests/work-delete.test.ts` (new) | `deleteWork` + undo-after-delete |
| `tests/work-maintenance.test.ts` (new) | `workSnapshot`, `mergePreview` |
| `tests/routes.works.test.ts` | route tests for the new intents and loader data |
| `e2e/library-maintenance.spec.ts` (new) | remove + merge end to end |
| `ROADMAP.md` | mark the two items shipped |

---

### Task 1: Pure combining rules and display helpers

**Files:**
- Create: `app/lib/merge-entries.ts`
- Test: `tests/merge-entries.test.ts`

**Interfaces:**
- Consumes: `LibraryStatus` type from `app/lib/import.server.ts`. Use a type-only import; it's erased at runtime, so there's no import cycle.
- Produces:
  - **types:** `EntryLike`, `SeriesLinkLike`, `WorkSnapshot`, `MergeOutcome`, `MergePreview`, `MergeCandidate`;
  - **constants:** `STATUS_RANK`, `STATUS_LABEL`, `NO_UNDO`;
  - **functions:**
    - `combineEntries(kept: EntryLike | null, other: EntryLike | null): EntryLike | null`
    - `combineSeriesLinks(kept: SeriesLinkLike[], other: SeriesLinkLike[]): SeriesLinkLike[]`
    - `eventsText(count: number, last: string | null): string`
    - `seriesText(s: { seriesName: string; position: number | null }): string`
    - `removalSummaryText(s: WorkSnapshot): string`

- [ ] **Step 1: Write the failing tests**

Create `tests/merge-entries.test.ts`:

```ts
import { describe, expect, test } from "vitest";
import {
  combineEntries, combineSeriesLinks, eventsText, removalSummaryText,
  type EntryLike, type WorkSnapshot,
} from "../app/lib/merge-entries";

const e = (status: EntryLike["status"], extra: Partial<EntryLike> = {}): EntryLike => ({
  status, rating: null, notes: null, statusOverridden: false, ...extra,
});

describe("combineEntries status", () => {
  // Each pair is tried both ways round, so a rule of "kept always wins" or
  // "other always wins" fails at least one of them.
  test.each([
    ["excluded", "read", "read"],
    ["read", "excluded", "read"],
    ["want_to_read", "in_progress", "in_progress"],
    ["in_progress", "want_to_read", "in_progress"],
    ["abandoned", "want_to_read", "want_to_read"],
    ["want_to_read", "abandoned", "want_to_read"],
    ["excluded", "abandoned", "abandoned"],
    ["abandoned", "excluded", "abandoned"],
    ["in_progress", "read", "read"],
  ] as const)("kept %s + other %s -> %s", (kept, other, want) => {
    expect(combineEntries(e(kept), e(other))!.status).toBe(want);
  });

  test("a tie keeps the kept entry's statusOverridden", () => {
    const out = combineEntries(e("read", { statusOverridden: true }), e("read", { statusOverridden: false }))!;
    expect(out.statusOverridden).toBe(true);
    const flipped = combineEntries(e("read", { statusOverridden: false }), e("read", { statusOverridden: true }))!;
    expect(flipped.statusOverridden).toBe(false);
  });

  test("statusOverridden comes from the entry whose status won", () => {
    const out = combineEntries(e("excluded", { statusOverridden: true }), e("read", { statusOverridden: false }))!;
    expect(out).toMatchObject({ status: "read", statusOverridden: false });
  });
});

describe("combineEntries rating", () => {
  test("the kept rating wins over the other's", () => {
    expect(combineEntries(e("read", { rating: 2 }), e("read", { rating: 5 }))!.rating).toBe(2);
  });
  test("a null kept rating takes the other's", () => {
    expect(combineEntries(e("read"), e("read", { rating: 4 }))!.rating).toBe(4);
  });
  test("both null stays null", () => {
    expect(combineEntries(e("read"), e("read"))!.rating).toBeNull();
  });
});

describe("combineEntries notes", () => {
  test("different notes are joined, kept first, with a blank line", () => {
    expect(combineEntries(e("read", { notes: "mine" }), e("read", { notes: "theirs" }))!.notes).toBe("mine\n\ntheirs");
  });
  test("identical notes (after trimming) are not duplicated", () => {
    expect(combineEntries(e("read", { notes: " same " }), e("read", { notes: "same" }))!.notes).toBe("same");
  });
  test("whitespace-only notes count as none", () => {
    expect(combineEntries(e("read", { notes: "   " }), e("read", { notes: "theirs" }))!.notes).toBe("theirs");
    expect(combineEntries(e("read", { notes: "mine" }), e("read", { notes: "\n" }))!.notes).toBe("mine");
  });
  test("neither side has notes -> null", () => {
    expect(combineEntries(e("read", { notes: "" }), e("read"))!.notes).toBeNull();
  });
});

describe("combineEntries with a missing side", () => {
  test("only kept -> kept unchanged", () => {
    const kept = e("abandoned", { rating: 3, notes: " raw " });
    expect(combineEntries(kept, null)).toEqual(kept);
  });
  test("only other -> other unchanged", () => {
    const other = e("in_progress", { rating: 1, notes: "x" });
    expect(combineEntries(null, other)).toEqual(other);
  });
  test("both null -> null", () => {
    expect(combineEntries(null, null)).toBeNull();
  });
});

describe("combineSeriesLinks", () => {
  test("the kept position wins, a null kept position takes the other's, and other-only series are appended", () => {
    const out = combineSeriesLinks(
      [
        { seriesId: 1, seriesName: "A", position: 2 },
        { seriesId: 2, seriesName: "B", position: null },
      ],
      [
        { seriesId: 3, seriesName: "C", position: 7 },
        { seriesId: 2, seriesName: "B", position: 5 },
        { seriesId: 1, seriesName: "A", position: 9 },
      ],
    );
    expect(out).toEqual([
      { seriesId: 1, seriesName: "A", position: 2 },
      { seriesId: 2, seriesName: "B", position: 5 },
      { seriesId: 3, seriesName: "C", position: 7 },
    ]);
  });

  test("does not mutate its inputs", () => {
    const kept = [{ seriesId: 2, seriesName: "B", position: null }];
    combineSeriesLinks(kept, [{ seriesId: 2, seriesName: "B", position: 5 }]);
    expect(kept[0].position).toBeNull();
  });
});

describe("display text", () => {
  test("eventsText", () => {
    expect(eventsText(0, null)).toBe("no read events");
    expect(eventsText(1, null)).toBe("1 read event");
    expect(eventsText(2, "2021-04-03T10:00:00.000Z")).toBe("2 read events, last 2021-04-03");
  });

  test("removalSummaryText lists status, events, series and editions", () => {
    const s: WorkSnapshot = {
      id: 1, title: "T", mediaType: "book", firstPublicationYear: null, authors: [],
      isbns: ["9780000000001"], editionCount: 1,
      entry: { status: "read", rating: null, notes: null, statusOverridden: false },
      eventCount: 2, lastReadAt: "2021-04-03",
      series: [
        { seriesId: 1, seriesName: "The Thursday Murder Club", position: 2 },
        { seriesId: 2, seriesName: "Loose", position: null },
      ],
      links: [],
    };
    expect(removalSummaryText(s)).toBe(
      "status Read · 2 read events, last 2021-04-03 · The Thursday Murder Club #2 · Loose · 1 edition (9780000000001)",
    );
    expect(removalSummaryText({ ...s, entry: null, eventCount: 0, lastReadAt: null, series: [], isbns: [], editionCount: 0 }))
      .toBe("no library status · no read events · 0 editions");
  });
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run tests/merge-entries.test.ts`
Expected: FAIL. The module `../app/lib/merge-entries` can't be resolved.

- [ ] **Step 3: Implement**

Create `app/lib/merge-entries.ts`:

```ts
import type { LibraryStatus } from "./import.server";

// Pure rules shared by mergeWorks (server) and the merge preview (UI). No DB access here, so a
// component can import the types and helpers.

export type EntryLike = { status: LibraryStatus; rating: number | null; notes: string | null; statusOverridden: boolean };
export type SeriesLinkLike = { seriesId: number; seriesName: string; position: number | null };

export type WorkSnapshot = {
  id: number;
  title: string;
  mediaType: string;
  firstPublicationYear: number | null;
  authors: string[];
  isbns: string[];
  editionCount: number;
  entry: EntryLike | null;
  eventCount: number;
  lastReadAt: string | null;
  series: SeriesLinkLike[];
  links: { provider: string; value: string }[];
};

export type MergeOutcome = { entry: EntryLike | null; eventCount: number; series: SeriesLinkLike[] };

export type MergePreview = {
  current: WorkSnapshot;
  other: WorkSnapshot;
  defaultKeepId: number;
  /** Keyed by the id of the work that would be kept. */
  outcomes: Record<number, MergeOutcome>;
};

export type MergeCandidate = { workId: number; title: string; authors: string[]; status: string };

export const STATUS_RANK: Record<LibraryStatus, number> = {
  read: 5, in_progress: 4, want_to_read: 3, abandoned: 2, excluded: 1,
};

export const STATUS_LABEL: Record<LibraryStatus, string> = {
  read: "Read", in_progress: "In progress", want_to_read: "Want to read", abandoned: "Abandoned", excluded: "Excluded",
};

export const NO_UNDO = "There is no undo; the nightly backup is the only copy.";

function cleanNotes(notes: string | null): string | null {
  const t = notes?.trim();
  return t ? t : null;
}

/** The entry a merge leaves on the kept work. The furthest-along status wins, ties go to kept. */
export function combineEntries(kept: EntryLike | null, other: EntryLike | null): EntryLike | null {
  if (!kept) return other;
  if (!other) return kept;
  const statusFrom = STATUS_RANK[other.status] > STATUS_RANK[kept.status] ? other : kept;
  const a = cleanNotes(kept.notes);
  const b = cleanNotes(other.notes);
  const notes = a && b ? (a === b ? a : `${a}\n\n${b}`) : (a ?? b);
  return {
    status: statusFrom.status,
    statusOverridden: statusFrom.statusOverridden,
    rating: kept.rating ?? other.rating,
    notes,
  };
}

/** Mirrors mergeWorks's series handling: kept position wins, a null one is filled from the other. */
export function combineSeriesLinks(kept: SeriesLinkLike[], other: SeriesLinkLike[]): SeriesLinkLike[] {
  const out = kept.map((l) => ({ ...l }));
  for (const o of other) {
    const k = out.find((l) => l.seriesId === o.seriesId);
    if (!k) out.push({ ...o });
    else if (k.position === null && o.position !== null) k.position = o.position;
  }
  return out;
}

export function eventsText(count: number, last: string | null): string {
  if (count === 0) return "no read events";
  const base = `${count} read event${count === 1 ? "" : "s"}`;
  return last ? `${base}, last ${last.slice(0, 10)}` : base;
}

export function seriesText(s: { seriesName: string; position: number | null }): string {
  return s.position === null ? s.seriesName : `${s.seriesName} #${s.position}`;
}

export function removalSummaryText(s: WorkSnapshot): string {
  const parts = [
    s.entry ? `status ${STATUS_LABEL[s.entry.status]}` : "no library status",
    eventsText(s.eventCount, s.lastReadAt),
    ...s.series.map(seriesText),
    `${s.editionCount} edition${s.editionCount === 1 ? "" : "s"}${s.isbns.length ? ` (${s.isbns.join(", ")})` : ""}`,
  ];
  return parts.join(" · ");
}
```

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npx vitest run tests/merge-entries.test.ts`
Expected: PASS. All tests green.

- [ ] **Step 5: Commit**

```bash
git add app/lib/merge-entries.ts tests/merge-entries.test.ts
git commit -m "feat: pure rules for combining two works' library entries and series links"
```

---

### Task 2: `mergeWorks` combines both entries

**Files:**
- Modify: `app/lib/catalog.server.ts`. In the `mergeWorks` library-entry block (around lines 189-195), replace the `else if (sourceEntry)` delete branch.
- Test: `tests/catalog.test.ts`

**Interfaces:**
- Consumes: `combineEntries` from `app/lib/merge-entries.ts` (Task 1).
- Produces: `mergeWorks(db, targetId, sourceId)`, with an unchanged signature. When both works have an entry, the target's entry becomes `combineEntries(target, source)` and the source's entry is deleted.

- [ ] **Step 1: Write the failing test**

Append to `tests/catalog.test.ts`. The imports already include `libraryEntry`, `ingestCandidate`, `upsertLibraryEntry` and `mergeWorks`.

```ts
test("mergeWorks combines both library entries: furthest status, kept rating else other's, notes joined", () => {
  const db = createTestDb();
  const { workId: targetId } = ingestCandidate(db, {
    provider: "t", externalId: "LC1", title: "Combine Alpha", authors: ["A"], isbns: [],
  });
  const { workId: sourceId } = ingestCandidate(db, {
    provider: "t", externalId: "LC2", title: "Combine Beta", authors: ["A"], isbns: [],
  });
  // The target is behind on status and has no rating, so keeping the target entry as-is (today's
  // behaviour) fails every assertion below.
  upsertLibraryEntry(db, targetId, { status: "want_to_read", notes: "from target" });
  upsertLibraryEntry(db, sourceId, { status: "read", rating: 4, notes: "from source", statusOverridden: true });

  mergeWorks(db, targetId, sourceId);

  const entries = db.select().from(libraryEntry).all();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    workId: targetId, status: "read", rating: 4, notes: "from target\n\nfrom source", statusOverridden: true,
  });
});
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `npx vitest run tests/catalog.test.ts -t "combines both library entries"`
Expected: FAIL. `status` is `"want_to_read"`.

- [ ] **Step 3: Implement**

In `app/lib/catalog.server.ts`, add next to the other imports:

```ts
import { combineEntries } from "./merge-entries";
```

Then replace this block in `mergeWorks`:

```ts
    if (sourceEntry && !targetEntry) {
      db.update(libraryEntry).set({ workId: targetId }).where(eq(libraryEntry.id, sourceEntry.id)).run();
    } else if (sourceEntry) {
      db.delete(libraryEntry).where(eq(libraryEntry.id, sourceEntry.id)).run();
    }
```

with:

```ts
    if (sourceEntry && !targetEntry) {
      db.update(libraryEntry).set({ workId: targetId }).where(eq(libraryEntry.id, sourceEntry.id)).run();
    } else if (sourceEntry && targetEntry) {
      const combined = combineEntries(targetEntry, sourceEntry)!;
      db.delete(libraryEntry).where(eq(libraryEntry.id, sourceEntry.id)).run();
      upsertLibraryEntry(db, targetId, {
        status: combined.status, rating: combined.rating, notes: combined.notes, statusOverridden: combined.statusOverridden,
      });
    }
```

`upsertLibraryEntry` is defined earlier in the same file and stamps `updatedAt`.

- [ ] **Step 4: Run the catalog tests and watch them pass**

Run: `npx vitest run tests/catalog.test.ts`
Expected: PASS, including the existing "keeps the target's library entry when both have one" test. Read beats want_to_read, so that test still holds.

- [ ] **Step 5: Commit**

```bash
git add app/lib/catalog.server.ts tests/catalog.test.ts
git commit -m "fix: merging two works combines their library entries instead of dropping the source's"
```

---

### Task 3: `deleteWork`, and an undo that survives it

**Files:**
- Modify: `app/lib/catalog.server.ts`. Add `deleteWork` after `mergeWorks`.
- Modify: `app/lib/series.server.ts`. In `undoLastMerge`, add `work` to the schema import.
- Test: `tests/work-delete.test.ts` (new)

**Interfaces:**
- Consumes: nothing new.
- Produces: `deleteWork(db: Db, workId: number): void`. It throws `Error("work not found")` when the work doesn't exist. It runs in one transaction.

- [ ] **Step 1: Write the failing tests**

Create `tests/work-delete.test.ts`:

```ts
import { and, eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import {
  consumptionEvent, creator, edition, externalId, follow, importBatch, importItem,
  libraryEntry, release, series, seriesWork, work, workCreator,
} from "../app/db/schema";
import { addConsumptionEvent, deleteWork, ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { searchLibrary } from "../app/lib/search.server";
import { mergeSeries, undoLastMerge } from "../app/lib/series.server";

function seedTwo() {
  const db = createTestDb();
  const mk = (n: string, title: string, isbn: string) => {
    const { workId } = ingestCandidate(db, {
      provider: "openlibrary", externalId: `/works/OLDEL${n}W`, title, authors: ["Shared Author"],
      isbns: [isbn], seriesName: "Shared Series", seriesPosition: Number(n),
    });
    const [ed] = db.select().from(edition).where(eq(edition.workId, workId)).all();
    db.insert(externalId).values({ entityType: "edition", entityId: ed.id, provider: "hardcover", value: `ED-${n}` }).run();
    upsertLibraryEntry(db, workId, { status: "read", notes: `notes ${title}` });
    addConsumptionEvent(db, workId, { source: "manual", occurredAt: "2021-04-03", editionId: ed.id });
    return { workId, editionId: ed.id };
  };
  const a = mk("1", "Deletable Omnibus", "9780000000011");
  const b = mk("2", "Survivor Book", "9780000000028");
  const [batch] = db.insert(importBatch).values({ source: "sjpl" }).returning().all();
  const [itemA] = db.insert(importItem).values({ batchId: batch.id, raw: "{}", workId: a.workId, status: "auto" }).returning().all();
  const [itemB] = db.insert(importItem).values({ batchId: batch.id, raw: "{}", workId: b.workId, status: "auto" }).returning().all();
  const [s] = db.select().from(series).where(eq(series.name, "Shared Series")).all();
  const [f] = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().all();
  db.insert(release).values({ followId: f.id, provider: "fixture", providerRef: "R1", title: "Some Release", matchKey: "some release", state: "dismissed" }).run();
  return { db, a, b, itemA, itemB, seriesId: s.id };
}

test("deleteWork removes every row attached to the work, and nothing attached to its neighbour", () => {
  const { db, a, b, itemA, itemB, seriesId } = seedTwo();

  deleteWork(db, a.workId);

  const byWork = (w: number) => ({
    work: db.select().from(work).where(eq(work.id, w)).all().length,
    editions: db.select().from(edition).where(eq(edition.workId, w)).all().length,
    events: db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, w)).all().length,
    creators: db.select().from(workCreator).where(eq(workCreator.workId, w)).all().length,
    series: db.select().from(seriesWork).where(eq(seriesWork.workId, w)).all().length,
    entry: db.select().from(libraryEntry).where(eq(libraryEntry.workId, w)).all().length,
    workIds: db.select().from(externalId).where(and(eq(externalId.entityType, "work"), eq(externalId.entityId, w))).all().length,
  });
  expect(byWork(a.workId)).toEqual({ work: 0, editions: 0, events: 0, creators: 0, series: 0, entry: 0, workIds: 0 });
  // Positive control: the neighbour still has every one of those rows.
  expect(byWork(b.workId)).toEqual({ work: 1, editions: 1, events: 1, creators: 1, series: 1, entry: 1, workIds: 1 });

  const edIds = (id: number) => db.select().from(externalId)
    .where(and(eq(externalId.entityType, "edition"), eq(externalId.entityId, id))).all().length;
  expect(edIds(a.editionId)).toBe(0);
  expect(edIds(b.editionId)).toBe(1);

  const items = db.select().from(importItem).all();
  expect(items.find((i) => i.id === itemA.id)).toMatchObject({ workId: null, status: "auto" });
  expect(items.find((i) => i.id === itemB.id)).toMatchObject({ workId: b.workId, status: "auto" });

  expect(db.select().from(creator).where(eq(creator.name, "Shared Author")).all()).toHaveLength(1);
  expect(db.select().from(series).where(eq(series.id, seriesId)).all()).toHaveLength(1);
  expect(db.select().from(release).all()).toMatchObject([{ title: "Some Release", state: "dismissed" }]);
});

test("deleteWork drops the work from search, and the neighbour stays searchable", () => {
  const { db, a } = seedTwo();
  expect(searchLibrary(db, { q: "Deletable" }).map((r) => r.title)).toEqual(["Deletable Omnibus"]);
  deleteWork(db, a.workId);
  expect(searchLibrary(db, { q: "Deletable" })).toEqual([]);
  expect(searchLibrary(db, { q: "Survivor" }).map((r) => r.title)).toEqual(["Survivor Book"]);
});

test("deleteWork throws on a missing work", () => {
  const db = createTestDb();
  expect(() => deleteWork(db, 9999)).toThrow("work not found");
});

function seedSeriesMerge() {
  const db = createTestDb();
  const mk = (n: number) => ingestCandidate(db, {
    provider: "t", externalId: `UD${n}`, title: `Undo Delete ${n}`, authors: [], isbns: [],
    seriesName: "Undo Delete Source", seriesPosition: n,
  }).workId;
  const w1 = mk(1);
  const w2 = mk(2);
  const [target] = db.insert(series).values({ name: "Undo Delete Target" }).returning().all();
  const [source] = db.select().from(series).where(eq(series.name, "Undo Delete Source")).all();
  mergeSeries(db, target.id, source.id);
  return { db, w1, w2 };
}

test("control: undoing a series merge restores both moved works", () => {
  const { db, w1, w2 } = seedSeriesMerge();
  const restoredId = undoLastMerge(db);
  const ids = db.select().from(seriesWork).where(eq(seriesWork.seriesId, restoredId)).all().map((l) => l.workId).sort();
  expect(ids).toEqual([w1, w2].sort());
});

test("undoing a series merge after one moved work was deleted restores the rest", () => {
  const { db, w1, w2 } = seedSeriesMerge();
  deleteWork(db, w1);
  const restoredId = undoLastMerge(db);
  const ids = db.select().from(seriesWork).where(eq(seriesWork.seriesId, restoredId)).all().map((l) => l.workId);
  expect(ids).toEqual([w2]);
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run tests/work-delete.test.ts`
Expected: FAIL. `deleteWork` isn't exported.

- [ ] **Step 3: Implement `deleteWork`**

In `app/lib/catalog.server.ts`, add this after `mergeWorks`:

```ts
/**
 * Deletes a work and everything attached to it, in FK-safe order (foreign_keys is ON). Import
 * items keep their row with the pointer cleared; releases, creators and series are untouched.
 * The search_index row goes through the work_fts_ad trigger. Irreversible: there is no undo.
 */
export function deleteWork(db: Db, workId: number): void {
  db.transaction(() => {
    const [w] = db.select().from(work).where(eq(work.id, workId)).all();
    if (!w) throw new Error("work not found");
    const editionIds = db.select({ id: edition.id }).from(edition).where(eq(edition.workId, workId)).all().map((e) => e.id);

    db.delete(consumptionEvent).where(eq(consumptionEvent.workId, workId)).run();
    if (editionIds.length) {
      db.delete(externalId)
        .where(and(eq(externalId.entityType, "edition"), inArray(externalId.entityId, editionIds))).run();
    }
    db.delete(edition).where(eq(edition.workId, workId)).run();
    db.delete(workCreator).where(eq(workCreator.workId, workId)).run();
    db.delete(seriesWork).where(eq(seriesWork.workId, workId)).run();
    db.delete(externalId).where(and(eq(externalId.entityType, "work"), eq(externalId.entityId, workId))).run();
    db.delete(libraryEntry).where(eq(libraryEntry.workId, workId)).run();
    db.update(importItem).set({ workId: null }).where(eq(importItem.workId, workId)).run();
    db.delete(work).where(eq(work.id, workId)).run();
  });
}
```

`and`, `eq` and `inArray` are already imported from `drizzle-orm` in this file, and so are all the tables used here.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/work-delete.test.ts`
Expected: every test passes except "undoing a series merge after one moved work was deleted restores the rest". That one fails with a FOREIGN KEY constraint error from `undoLastMerge`.

- [ ] **Step 5: Fix `undoLastMerge`**

In `app/lib/series.server.ts`, add `work` to the schema import:

```ts
import { follow, followSuppression, release, series, seriesMergeUndo, seriesWork, work } from "../db/schema";
```

In `undoLastMerge`, replace:

```ts
    const movedWorks = JSON.parse(snap.movedWorkIds) as { workId: number; position: number | null; wasOnTargetBefore: boolean }[];
    for (const { workId, position, wasOnTargetBefore } of movedWorks) {
```

with:

```ts
    const movedWorks = JSON.parse(snap.movedWorkIds) as { workId: number; position: number | null; wasOnTargetBefore: boolean }[];
    // A moved work may since have been deleted, or merged away (mergeWorks deletes its source), and
    // re-linking it would fail the foreign key and roll back the whole undo.
    const movedIds = movedWorks.map((m) => m.workId);
    const stillThere = new Set(movedIds.length
      ? db.select({ id: work.id }).from(work).where(inArray(work.id, movedIds)).all().map((r) => r.id)
      : []);
    for (const { workId, position, wasOnTargetBefore } of movedWorks) {
      if (!stillThere.has(workId)) continue;
```

- [ ] **Step 6: Run the tests and watch them pass**

Run: `npx vitest run tests/work-delete.test.ts tests/series.test.ts tests/catalog.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add app/lib/catalog.server.ts app/lib/series.server.ts tests/work-delete.test.ts
git commit -m "feat: deleteWork; series-merge undo skips works that no longer exist"
```

---

### Task 4: `workSnapshot` and `mergePreview`

**Files:**
- Create: `app/lib/work-maintenance.server.ts`
- Test: `tests/work-maintenance.test.ts`

**Interfaces:**
- Consumes: `combineEntries`, `combineSeriesLinks`, `WorkSnapshot`, `MergePreview` and `MergeOutcome` from `app/lib/merge-entries.ts` (Task 1).
- Produces:
  - `workSnapshot(db: Db, workId: number): WorkSnapshot | null`
  - `mergePreview(db: Db, currentId: number, otherId: number): MergePreview | null`, which returns null when the ids are equal or either work is missing.

**Rules:**
- `lastReadAt` is the greatest non-null `occurred_at` across the work's events. Undated events count toward `eventCount` but never set the date.
- `links` are the `external_id` rows with `entity_type = 'work'`.
- `defaultKeepId` is the work with more events. On a tie it's the lower id.
- `outcomes[keptId]` is:
  - `entry`: `combineEntries(kept.entry, dropped.entry)`
  - `eventCount`: the two counts summed
  - `series`: `combineSeriesLinks(kept.series, dropped.series)`

- [ ] **Step 1: Write the failing tests**

Create `tests/work-maintenance.test.ts`:

```ts
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { addConsumptionEvent, ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { mergePreview, workSnapshot } from "../app/lib/work-maintenance.server";

const mk = (db: ReturnType<typeof createTestDb>, ext: string, title: string, extra: object = {}) =>
  ingestCandidate(db, { provider: "openlibrary", externalId: ext, title, authors: ["Snap Author"], isbns: [], ...extra }).workId;

test("workSnapshot gathers the work's details; lastReadAt is the latest dated event regardless of insert order", () => {
  const db = createTestDb();
  const id = mk(db, "/works/OLSNAP1W", "Snap One", { isbns: ["9780000000035"], seriesName: "Snap Series", seriesPosition: 2, firstPublicationYear: 2001 });
  upsertLibraryEntry(db, id, { status: "in_progress", rating: 3, notes: "n" });
  addConsumptionEvent(db, id, { source: "manual", occurredAt: "2022-06-01" });
  addConsumptionEvent(db, id, { source: "manual", occurredAt: "2019-01-01" });
  addConsumptionEvent(db, id, { source: "sjpl" });

  expect(workSnapshot(db, id)).toEqual({
    id, title: "Snap One", mediaType: "book", firstPublicationYear: 2001,
    authors: ["Snap Author"], isbns: ["9780000000035"], editionCount: 1,
    entry: { status: "in_progress", rating: 3, notes: "n", statusOverridden: false },
    eventCount: 3, lastReadAt: "2022-06-01",
    series: [{ seriesId: expect.any(Number), seriesName: "Snap Series", position: 2 }],
    links: [{ provider: "openlibrary", value: "/works/OLSNAP1W" }],
  });
});

test("workSnapshot of a work with only undated events has a count but no date; a missing work is null", () => {
  const db = createTestDb();
  const id = mk(db, "/works/OLSNAP2W", "Snap Two");
  addConsumptionEvent(db, id, { source: "sjpl" });
  expect(workSnapshot(db, id)).toMatchObject({ eventCount: 1, lastReadAt: null, entry: null });
  expect(workSnapshot(db, 9999)).toBeNull();
});

test("mergePreview defaults to keeping the work with more events, even when that is the higher id", () => {
  const db = createTestDb();
  const low = mk(db, "/works/OLMP1W", "Merge Low");
  const high = mk(db, "/works/OLMP2W", "Merge High");
  addConsumptionEvent(db, high, { source: "manual" });
  addConsumptionEvent(db, high, { source: "manual" });
  expect(mergePreview(db, low, high)!.defaultKeepId).toBe(high);
  expect(mergePreview(db, high, low)!.defaultKeepId).toBe(high);
});

test("mergePreview breaks an event tie toward the lower id, whichever page it is opened from", () => {
  const db = createTestDb();
  const low = mk(db, "/works/OLMP3W", "Tie Low");
  const high = mk(db, "/works/OLMP4W", "Tie High");
  expect(mergePreview(db, high, low)!.defaultKeepId).toBe(low);
  expect(mergePreview(db, low, high)!.defaultKeepId).toBe(low);
});

test("mergePreview computes one outcome per choice of kept work", () => {
  const db = createTestDb();
  const a = mk(db, "/works/OLMP5W", "Outcome A", { seriesName: "Outcome Series" });
  const b = mk(db, "/works/OLMP6W", "Outcome B", { seriesName: "Outcome Series", seriesPosition: 3 });
  // An unrelated series on a third work: the outcome must not pull it in.
  ingestCandidate(db, { provider: "t", externalId: "OUTX", title: "Other Series Holder", authors: [], isbns: [], seriesName: "Unrelated Series", seriesPosition: 1 });
  upsertLibraryEntry(db, a, { status: "want_to_read", rating: 2 });
  upsertLibraryEntry(db, b, { status: "read", rating: 4 });
  addConsumptionEvent(db, b, { source: "manual" });

  const p = mergePreview(db, a, b)!;
  expect(p.current.id).toBe(a);
  expect(p.other.id).toBe(b);
  expect(p.outcomes[a].entry).toMatchObject({ status: "read", rating: 2 });
  expect(p.outcomes[b].entry).toMatchObject({ status: "read", rating: 4 });
  expect(p.outcomes[a].eventCount).toBe(1);
  expect(p.outcomes[a].series).toEqual([{ seriesId: expect.any(Number), seriesName: "Outcome Series", position: 3 }]);
});

test("mergePreview is null for the same id or a missing work", () => {
  const db = createTestDb();
  const a = mk(db, "/works/OLMP7W", "Lonely");
  expect(mergePreview(db, a, a)).toBeNull();
  expect(mergePreview(db, a, 9999)).toBeNull();
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run tests/work-maintenance.test.ts`
Expected: FAIL. The module can't be resolved.

- [ ] **Step 3: Implement**

Create `app/lib/work-maintenance.server.ts`:

```ts
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { consumptionEvent, creator, edition, externalId, libraryEntry, series, seriesWork, work, workCreator } from "../db/schema";
import { combineEntries, combineSeriesLinks, type MergeOutcome, type MergePreview, type WorkSnapshot } from "./merge-entries";

export function workSnapshot(db: Db, workId: number): WorkSnapshot | null {
  const [w] = db.select().from(work).where(eq(work.id, workId)).all();
  if (!w) return null;
  const authors = db.selectDistinct({ name: creator.name }).from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, workId)).all()
    .map((r) => r.name);
  const editions = db.select({ isbn13: edition.isbn13 }).from(edition).where(eq(edition.workId, workId)).all();
  const [e] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
  const events = db.select({ occurredAt: consumptionEvent.occurredAt }).from(consumptionEvent)
    .where(eq(consumptionEvent.workId, workId)).all();
  const dated = events.map((ev) => ev.occurredAt).filter((d): d is string => !!d).sort();
  const seriesLinks = db.select({ seriesId: series.id, seriesName: series.name, position: seriesWork.position })
    .from(seriesWork).innerJoin(series, eq(series.id, seriesWork.seriesId)).where(eq(seriesWork.workId, workId)).all();
  const links = db.select({ provider: externalId.provider, value: externalId.value }).from(externalId)
    .where(and(eq(externalId.entityType, "work"), eq(externalId.entityId, workId))).all();
  return {
    id: w.id,
    title: w.title,
    mediaType: w.mediaType,
    firstPublicationYear: w.firstPublicationYear,
    authors,
    isbns: editions.map((x) => x.isbn13).filter((i): i is string => !!i),
    editionCount: editions.length,
    entry: e ? { status: e.status, rating: e.rating, notes: e.notes, statusOverridden: e.statusOverridden } : null,
    eventCount: events.length,
    lastReadAt: dated.at(-1) ?? null,
    series: seriesLinks,
    links,
  };
}

function outcome(kept: WorkSnapshot, dropped: WorkSnapshot): MergeOutcome {
  return {
    entry: combineEntries(kept.entry, dropped.entry),
    eventCount: kept.eventCount + dropped.eventCount,
    series: combineSeriesLinks(kept.series, dropped.series),
  };
}

export function mergePreview(db: Db, currentId: number, otherId: number): MergePreview | null {
  if (currentId === otherId) return null;
  const current = workSnapshot(db, currentId);
  const other = workSnapshot(db, otherId);
  if (!current || !other) return null;
  const defaultKeepId = current.eventCount === other.eventCount
    ? Math.min(current.id, other.id)
    : current.eventCount > other.eventCount ? current.id : other.id;
  return {
    current,
    other,
    defaultKeepId,
    outcomes: { [current.id]: outcome(current, other), [other.id]: outcome(other, current) },
  };
}
```

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npx vitest run tests/work-maintenance.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/lib/work-maintenance.server.ts tests/work-maintenance.test.ts
git commit -m "feat: work snapshot and merge preview for the work page"
```

---

### Task 5: Route loader data and the `remove_work` / `merge_work` intents

**Files:**
- Modify: `app/routes/_app.works.$id.tsx`, in the loader and the action. The UI is Task 6.
- Test: `tests/routes.works.test.ts`

**Interfaces:**
- Consumes:
  - `deleteWork` and `mergeWorks` from `app/lib/catalog.server.ts`;
  - `workSnapshot` and `mergePreview` from `app/lib/work-maintenance.server.ts`;
  - `searchLibrary` from `app/lib/search.server.ts`;
  - the `MergeCandidate` type from `app/lib/merge-entries.ts`.
- Produces: new loader fields, which Task 6 renders:
  - `snapshot: WorkSnapshot`
  - `mergeQ: string`
  - `mergeResults: MergeCandidate[]`
  - `mergePreview: MergePreview | null`
- **Action `remove_work`:**
  - With history and `confirmHistory` not equal to `"1"`: 400, `Tick the confirmation to delete read history`.
  - On success: redirect to `/?removed=<encodeURIComponent(title)>`.
  - Missing work: 404.
- **Action `merge_work`** takes `keepId` and `otherId`, and returns a 400 when:
  - either id isn't a positive integer;
  - the ids are equal;
  - neither id is the route `:id`;
  - either work is missing.

  On success it redirects to `/works/<keepId>?merged=<encodeURIComponent(other title)>`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/routes.works.test.ts`. It already has `authedRequest` and `beforeAll`. Use unique `externalId`s and titles, because the file shares one in-memory DB.

```ts
async function seedWork(ext: string, title: string, opts: { events?: number; status?: "read" | "want_to_read" } = {}) {
  const { getDb } = await import("../app/db/client.server");
  const { addConsumptionEvent, ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = getDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: ext, title, authors: ["Route Maint Author"], isbns: [] });
  if (opts.status) upsertLibraryEntry(db, workId, { status: opts.status });
  for (let i = 0; i < (opts.events ?? 0); i++) addConsumptionEvent(db, workId, { source: "manual" });
  return workId;
}

async function postWork(id: number, fields: Record<string, string>) {
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  try {
    return await (action as any)({
      request: await authedRequest(`http://x/works/${id}`, { method: "POST", body: form }),
      params: { id: String(id) },
    });
  } catch (e) {
    return e;
  }
}

async function workExists(id: number) {
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  return getDb().select().from(work).where(eq(work.id, id)).all().length === 1;
}

test("remove_work refuses to delete read history without the confirmation", async () => {
  const id = await seedWork("RM1", "Remove With History", { events: 2 });
  const res = await postWork(id, { intent: "remove_work" });
  expect(res).toBeInstanceOf(Response);
  expect(res.status).toBe(400);
  expect(await res.text()).toBe("Tick the confirmation to delete read history");
  expect(await workExists(id)).toBe(true);
});

test("remove_work with the confirmation deletes the work and redirects with a notice", async () => {
  const id = await seedWork("RM2", "Remove Confirmed", { events: 1 });
  const res = await postWork(id, { intent: "remove_work", confirmHistory: "1" });
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe("/?removed=Remove%20Confirmed");
  expect(await workExists(id)).toBe(false);
});

test("remove_work on a work with no history needs no confirmation", async () => {
  const id = await seedWork("RM3", "Remove No History");
  const res = await postWork(id, { intent: "remove_work" });
  expect(res.status).toBe(302);
  expect(await workExists(id)).toBe(false);
});

test("merge_work rejects merging a work into itself", async () => {
  const id = await seedWork("MG1", "Merge Self");
  const res = await postWork(id, { intent: "merge_work", keepId: String(id), otherId: String(id) });
  expect(res.status).toBe(400);
  expect(await workExists(id)).toBe(true);
});

test("merge_work rejects a missing other work", async () => {
  const id = await seedWork("MG2", "Merge Missing Other");
  const res = await postWork(id, { intent: "merge_work", keepId: String(id), otherId: "999999" });
  expect(res.status).toBe(400);
  expect(await workExists(id)).toBe(true);
});

test("merge_work rejects a pair that does not involve this page's work", async () => {
  const page = await seedWork("MG3", "Merge Bystander");
  const x = await seedWork("MG4", "Merge X");
  const y = await seedWork("MG5", "Merge Y");
  const res = await postWork(page, { intent: "merge_work", keepId: String(x), otherId: String(y) });
  expect(res.status).toBe(400);
  expect(await workExists(x)).toBe(true);
  expect(await workExists(y)).toBe(true);
});

test("merge_work merges the pair and redirects to the kept work, even when kept is the other book", async () => {
  const page = await seedWork("MG6", "Merge Page Copy", { status: "want_to_read" });
  const keep = await seedWork("MG7", "Merge Keeper", { status: "read" });
  const res = await postWork(page, { intent: "merge_work", keepId: String(keep), otherId: String(page) });
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe(`/works/${keep}?merged=Merge%20Page%20Copy`);
  expect(await workExists(page)).toBe(false);
  expect(await workExists(keep)).toBe(true);
});

test("loader returns merge search results without the current work, and a preview for mergeWith", async () => {
  const current = await seedWork("ML1", "Loaderpick Current", { status: "read" });
  const other = await seedWork("ML2", "Loaderpick Other", { status: "want_to_read" });
  const { loader } = await import("../app/routes/_app.works.$id");
  const load = async (qs: string) => (loader as any)({
    request: await authedRequest(`http://x/works/${current}${qs}`), params: { id: String(current) },
  });

  const searched = await load("?mergeQ=Loaderpick");
  expect(searched.mergeResults.map((r: { workId: number }) => r.workId)).toEqual([other]);

  const short = await load("?mergeQ=L");
  expect(short.mergeResults).toEqual([]);

  const previewed = await load(`?mergeWith=${other}`);
  expect(previewed.mergePreview.other.id).toBe(other);
  expect(previewed.snapshot.id).toBe(current);

  const none = await load("");
  expect(none.mergePreview).toBeNull();
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run tests/routes.works.test.ts`
Expected: the new tests FAIL, with "bad intent" 400s and missing loader fields. The existing tests still pass. Note that "merge_work rejects …" may already pass vacuously, because the route returns 400 for a bad intent. That's fine; the success-path tests are what pin it down.

- [ ] **Step 3: Implement the loader additions**

In `app/routes/_app.works.$id.tsx`, change the imports:

```ts
import { deleteWork, mergeWorks, upsertLibraryEntry } from "../lib/catalog.server";
import type { MergeCandidate } from "../lib/merge-entries";
import { searchLibrary } from "../lib/search.server";
import { mergePreview, workSnapshot } from "../lib/work-maintenance.server";
```

In `loader`, before the `return`, add:

```ts
  const mergeQ = url.searchParams.get("mergeQ")?.trim() ?? "";
  const mergeResults: MergeCandidate[] = mergeQ.length >= 2
    ? searchLibrary(db, { q: mergeQ }).filter((r) => r.workId !== id).slice(0, 10)
      .map((r) => ({ workId: r.workId, title: r.title, authors: r.authors, status: r.status }))
    : [];
  const mergeWith = Number(url.searchParams.get("mergeWith"));
  const preview = Number.isInteger(mergeWith) && mergeWith > 0 ? mergePreview(db, id, mergeWith) : null;
```

Then add the four fields to the returned object:

```ts
    snapshot: workSnapshot(db, id)!,
    mergeQ,
    mergeResults,
    mergePreview: preview,
```

`workSnapshot` can't be null here, because the loader already threw a 404 when the work is missing.

- [ ] **Step 4: Implement the two intents**

In `action`, insert this before the `if (intent !== "update_status")` line:

```ts
  if (intent === "remove_work") {
    const db = getDb();
    const id = Number(params.id);
    const snap = workSnapshot(db, id);
    if (!snap) throw new Response("work not found", { status: 404 });
    if (snap.eventCount > 0 && form.get("confirmHistory") !== "1") {
      throw new Response("Tick the confirmation to delete read history", { status: 400 });
    }
    deleteWork(db, id);
    return redirect(`/?removed=${encodeURIComponent(snap.title)}`);
  }

  if (intent === "merge_work") {
    const db = getDb();
    const id = Number(params.id);
    const keepId = Number(form.get("keepId"));
    const otherId = Number(form.get("otherId"));
    if (!Number.isInteger(keepId) || keepId <= 0 || !Number.isInteger(otherId) || otherId <= 0) {
      throw new Response("bad work", { status: 400 });
    }
    if (keepId === otherId) throw new Response("can't merge a book into itself", { status: 400 });
    if (keepId !== id && otherId !== id) throw new Response("the merge must include this book", { status: 400 });
    const [kept] = db.select().from(work).where(eq(work.id, keepId)).all();
    const [other] = db.select().from(work).where(eq(work.id, otherId)).all();
    if (!kept || !other) throw new Response("work not found", { status: 400 });
    mergeWorks(db, keepId, otherId);
    return redirect(`/works/${keepId}?merged=${encodeURIComponent(other.title)}`);
  }
```

`mergeWorks` runs its own transaction; don't wrap it in another.

- [ ] **Step 5: Run the tests and the typecheck**

Run: `npx vitest run tests/routes.works.test.ts && npm run typecheck`
Expected: PASS. Typecheck exits 0.

- [ ] **Step 6: Commit**

```bash
git add "app/routes/_app.works.\$id.tsx" tests/routes.works.test.ts
git commit -m "feat: remove_work and merge_work intents, with merge search and preview in the work loader"
```

---

### Task 6: The Library maintenance UI, notices, e2e and ROADMAP

**Files:**
- Create: `app/components/LibraryMaintenance.tsx`
- Modify: `app/routes/_app.works.$id.tsx` (render the component and the merged notice)
- Modify: `app/routes/_app._index.tsx` (the removed notice)
- Modify: `app/providers/fixture.server.ts` (reserved "Maint" books)
- Create: `e2e/library-maintenance.spec.ts`
- Modify: `ROADMAP.md`

**Interfaces:**
- Consumes: the Task 5 loader fields (`snapshot`, `mergeQ`, `mergeResults`, `mergePreview`), plus Task 1's `STATUS_LABEL`, `NO_UNDO`, `eventsText`, `seriesText`, `removalSummaryText` and its types.
- Produces: `LibraryMaintenance` with props `{ snapshot: WorkSnapshot; mergeQ: string; mergeResults: MergeCandidate[]; preview: MergePreview | null }`.

**Ruling: links.** For Hardcover and Open Library links in the preview, only `openlibrary` values become anchors (`https://openlibrary.org${value}`). A Hardcover external id is a numeric book id with no slug, so it shows as the text `Hardcover #<id>`.

- [ ] **Step 1: Add the e2e fixture books**

In `app/providers/fixture.server.ts`, after the `compareMatch` constant, add:

```ts
// Reserved for e2e/library-maintenance.spec.ts: three standalone books with distinct titles, so the
// import makes three works the spec then removes and merges.
const maintBooks: WorkCandidate[] = ["Maint Original", "Maint Copy", "Maint Omnibus"].map((title, i) => ({
  provider: "fixture", externalId: `F-MT${i + 1}`, title, authors: ["Maint Testauthor"], isbns: [],
}));
```

In `fixtureProvider().searchWorks`, add these lines immediately before the `if (author === "Canon Testauthor" …` line:

```ts
      const maintHit = maintBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (maintHit) return [maintHit];
      if (author === "Maint Testauthor") return maintBooks;
```

- [ ] **Step 2: Write the e2e spec (it fails until the UI exists)**

Create `e2e/library-maintenance.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

// Reserved fixture books (app/providers/fixture.server.ts): Maint Original, Maint Copy, Maint Omnibus.
// Imported rows land as "read" with one read event each.
const jsonl = [
  '{"title":"Maint Original / Maint Testauthor.","authors":["Testauthor, Maint."],"isbns":[],"series":[]}',
  '{"title":"Maint Copy / Maint Testauthor.","authors":["Testauthor, Maint."],"isbns":[],"series":[]}',
  '{"title":"Maint Omnibus / Maint Testauthor.","authors":["Testauthor, Maint."],"isbns":[],"series":[]}',
].join("\n");

test("remove a mistaken book, then merge a duplicate through search and preview", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) }).getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  const openWork = async (title: string) => {
    await page.goto(`/?q=${encodeURIComponent(title)}`);
    await page.click(`table >> text=${title}`);
    await page.waitForURL(/\/works\/\d+$/);
    return page.url();
  };
  const maintenance = () => page.getByRole("region", { name: "Library maintenance" });

  // Remove: read history makes the checkbox mandatory.
  const omnibusUrl = await openWork("Maint Omnibus");
  await maintenance().getByText("Remove from library…").click();
  const remove = maintenance().getByRole("button", { name: "Remove", exact: true });
  await expect(remove).toBeDisabled();
  await maintenance().getByLabel("I understand this book's read history will be deleted").check();
  await expect(remove).toBeEnabled();
  await remove.click();
  await page.waitForURL(/\?removed=/);
  await expect(page.getByRole("status")).toContainText('Removed "Maint Omnibus"');
  expect((await page.goto(omnibusUrl))?.status()).toBe(404);

  // Set up the merge: Original drops to want-to-read, Copy (read) gets a rating of 4.
  const saveStatus = async () => {
    const statusForm = page.locator("form", { has: page.locator('select[name="status"]') });
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/works/")),
      statusForm.getByRole("button", { name: "Save" }).click(),
    ]);
  };
  const originalUrl = await openWork("Maint Original");
  await page.locator('select[name="status"]').selectOption("want_to_read");
  await saveStatus();
  const copyUrl = await openWork("Maint Copy");
  await page.locator('input[name="rating"]').fill("4");
  await saveStatus();

  // Merge Copy into Original, keeping Original's record; the combined status is Copy's Read.
  await maintenance().getByText("Merge into another book…").click();
  await maintenance().getByLabel("Search your library by title or author").fill("Maint Original");
  await maintenance().getByRole("button", { name: "Search" }).click();
  await maintenance().getByRole("link", { name: "Maint Original" }).click();
  await page.waitForURL(/mergeWith=\d+/);
  await maintenance().getByLabel(/Keep the other book/).check();
  const combined = maintenance().getByRole("group", { name: "Combined result" });
  await expect(combined).toContainText("Title: Maint Original");
  await expect(combined).toContainText("Status: Read");
  await expect(combined).toContainText("Rating: 4");
  await maintenance().getByRole("button", { name: "Confirm merge" }).click();

  await page.waitForURL(new RegExp(`${new URL(originalUrl).pathname}\\?merged=`));
  await expect(page.getByRole("status")).toContainText('Merged "Maint Copy" into this book.');
  await expect(page.locator('select[name="status"]')).toHaveValue("read");
  await expect(page.locator('input[name="rating"]')).toHaveValue("4");
  expect((await page.goto(copyUrl))?.status()).toBe(404);
});
```

- [ ] **Step 3: Create the component**

Create `app/components/LibraryMaintenance.tsx`:

```tsx
import { useState } from "react";
import { Form, Link } from "react-router";
import {
  eventsText, NO_UNDO, removalSummaryText, seriesText, STATUS_LABEL,
  type MergeCandidate, type MergePreview, type WorkSnapshot,
} from "../lib/merge-entries";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Card } from "./Card";
import { Input } from "./Input";

function LinkList({ links }: { links: WorkSnapshot["links"] }) {
  const shown = links.filter((l) => l.provider === "openlibrary" || l.provider === "hardcover");
  if (!shown.length) return <>none</>;
  return (
    <>
      {shown.map((l, i) => (
        <span key={`${l.provider}-${l.value}`}>
          {i > 0 ? ", " : ""}
          {l.provider === "openlibrary" ? (
            <a href={`https://openlibrary.org${l.value}`} target="_blank" rel="noreferrer" className="underline">Open Library</a>
          ) : `Hardcover #${l.value}`}
        </span>
      ))}
    </>
  );
}

function SnapshotColumn({ heading, s }: { heading: string; s: WorkSnapshot }) {
  return (
    <div role="group" aria-label={heading} className="min-w-56 flex-1 space-y-1 text-sm">
      <h3 className="font-semibold">{heading}: {s.title}</h3>
      <p>{s.authors.join(", ") || "no creators"} · {s.mediaType}{s.firstPublicationYear ? ` · ${s.firstPublicationYear}` : ""}</p>
      <p>ISBNs: {s.isbns.join(", ") || "none"}</p>
      <p>Status: {s.entry ? STATUS_LABEL[s.entry.status] : "not in library"}{s.entry?.rating ? ` · rating ${s.entry.rating}` : ""}</p>
      {s.entry?.notes ? <p className="whitespace-pre-wrap">Notes: {s.entry.notes}</p> : null}
      <p>{eventsText(s.eventCount, s.lastReadAt)}</p>
      <p>Series: {s.series.map(seriesText).join(", ") || "none"}</p>
      <p>Links: <LinkList links={s.links} /></p>
    </div>
  );
}

function MergePreviewPanel({ preview }: { preview: MergePreview }) {
  const { current, other } = preview;
  const [keepId, setKeepId] = useState(preview.defaultKeepId);
  const kept = keepId === current.id ? current : other;
  const dropped = keepId === current.id ? other : current;
  const outcome = preview.outcomes[keepId];
  return (
    <section aria-label="Merge preview" className="mt-4 space-y-4">
      <div className="flex flex-wrap gap-4">
        <SnapshotColumn heading="This book" s={current} />
        <SnapshotColumn heading="Other book" s={other} />
      </div>
      <fieldset className="space-y-1 text-sm">
        <legend className="font-semibold">Keep which record?</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="keepChoice" checked={keepId === current.id} onChange={() => setKeepId(current.id)} />
          Keep this book ("{current.title}")
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="keepChoice" checked={keepId === other.id} onChange={() => setKeepId(other.id)} />
          Keep the other book ("{other.title}")
        </label>
      </fieldset>
      <div role="group" aria-label="Combined result" className="space-y-1 rounded-lg bg-gray-50 p-3 text-sm dark:bg-gray-900">
        <h3 className="font-semibold">Combined result</h3>
        <p>Title: {kept.title}</p>
        <p>Status: {outcome.entry ? STATUS_LABEL[outcome.entry.status] : "not in library"}</p>
        <p>Rating: {outcome.entry?.rating ?? "none"}</p>
        <p className="whitespace-pre-wrap">Notes: {outcome.entry?.notes ?? "none"}</p>
        <p>{eventsText(outcome.eventCount, null)}</p>
        <p>Series: {outcome.series.map(seriesText).join(", ") || "none"}</p>
      </div>
      <p className="text-sm">"{dropped.title}" will be deleted. {NO_UNDO}</p>
      <Form method="post">
        <input type="hidden" name="intent" value="merge_work" />
        <input type="hidden" name="keepId" value={kept.id} />
        <input type="hidden" name="otherId" value={dropped.id} />
        <Button type="submit" variant="danger">Confirm merge</Button>
      </Form>
    </section>
  );
}

export function LibraryMaintenance({ snapshot, mergeQ, mergeResults, preview }: {
  snapshot: WorkSnapshot;
  mergeQ: string;
  mergeResults: MergeCandidate[];
  preview: MergePreview | null;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const hasHistory = snapshot.eventCount > 0;
  return (
    <Card className="mt-6">
      <section aria-label="Library maintenance" className="space-y-4">
        <h2 className="text-sm font-semibold text-gray-500 dark:text-gray-400">Library maintenance</h2>
        <details>
          <summary className="cursor-pointer text-sm font-medium">Remove from library…</summary>
          <Form method="post" className="mt-2 space-y-2 text-sm">
            <input type="hidden" name="intent" value="remove_work" />
            <p>This will delete "{snapshot.title}" and everything attached to it: {removalSummaryText(snapshot)}. {NO_UNDO}</p>
            {hasHistory ? (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox" name="confirmHistory" value="1"
                  checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)}
                />
                I understand this book's read history will be deleted
              </label>
            ) : null}
            <Button type="submit" variant="danger" disabled={hasHistory && !confirmed}>Remove</Button>
          </Form>
        </details>
        <details open={mergeQ !== "" || preview !== null ? true : undefined}>
          <summary className="cursor-pointer text-sm font-medium">Merge into another book…</summary>
          <Form method="get" className="mt-2 flex flex-wrap items-center gap-2">
            <Input
              name="mergeQ" defaultValue={mergeQ} className="min-w-48 flex-1"
              placeholder="Search your library by title or author" aria-label="Search your library by title or author"
            />
            <Button type="submit" variant="secondary" size="sm">Search</Button>
          </Form>
          {mergeQ.length >= 2 ? (
            mergeResults.length ? (
              <ul className="mt-2 space-y-1 text-sm">
                {mergeResults.map((r) => (
                  <li key={r.workId} className="flex flex-wrap items-center gap-2">
                    <Link to={`?mergeWith=${r.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.title}</Link>
                    <span className="text-gray-500 dark:text-gray-400">{r.authors.join(", ")}</span>
                    <Badge tone={r.status}>{r.status}</Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">No other books match "{mergeQ}".</p>
            )
          ) : null}
          {preview ? <MergePreviewPanel key={preview.other.id} preview={preview} /> : null}
        </details>
      </section>
    </Card>
  );
}
```

- [ ] **Step 4: Wire it into the work page**

In `app/routes/_app.works.$id.tsx`:

- Change the react-router import to `import { Form, Link, redirect, useLoaderData, useSearchParams } from "react-router";`.
- Add `import { LibraryMaintenance } from "../components/LibraryMaintenance";`.
- In `WorkPage`, add `snapshot, mergeQ, mergeResults, mergePreview` to the `useLoaderData` destructure, and add `const [sp] = useSearchParams(); const merged = sp.get("merged");`.
- Directly after `<PageHeader title={w.title} />`, add:

```tsx
      {merged ? (
        <p role="status" className="mb-4 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800 dark:bg-green-950 dark:text-green-200">
          Merged "{merged}" into this book.
        </p>
      ) : null}
```

- As the last child of the outer `<div>`, after the History `<ul>`, add:

```tsx
      <LibraryMaintenance snapshot={snapshot} mergeQ={mergeQ} mergeResults={mergeResults} preview={mergePreview} />
```

- [ ] **Step 5: Add the dashboard notice**

In `app/routes/_app._index.tsx`, `Library()` already has `const [sp] = useSearchParams();`. Directly after `<PageHeader title="Library" />`, add:

```tsx
      {sp.get("removed") ? (
        <p role="status" className="mb-4 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800 dark:bg-green-950 dark:text-green-200">
          Removed "{sp.get("removed")}"
        </p>
      ) : null}
```

Before relying on `getByRole("status")` being unique, check that the dashboard has no other `role="status"` element (`rg -n 'role="status"' app/`). If it does, scope the e2e assertion to `page.getByRole("status").filter({ hasText: "Removed" })`.

- [ ] **Step 6: Typecheck, unit tests, then the e2e**

Run: `npm run typecheck && npm test`
Expected: typecheck exits 0, and all unit tests pass.

Run: `caffeinate -i npx playwright test e2e/library-maintenance.spec.ts`
Expected: 1 passed.

Then run the whole e2e suite: `caffeinate -i npx playwright test`
Expected: every spec passes. The fixture change mustn't disturb the other specs.

- [ ] **Step 7: Update ROADMAP**

In `ROADMAP.md`, in the "**Library maintenance phase.**" bullet, delete these two clauses:
- "merge any two works from the work page (a "Merge into…" picker like Creators);"
- "delete a work added by mistake (today only the "excluded" status);"

Then add a new bullet directly above it:

```markdown
- **(Resolved 2026-11-01, Library maintenance slice 1) Remove and merge from the work page.**
  - **Remove from library…** deletes a work and everything attached to it: events, editions and their external ids, credits, series links, its own external ids and its library entry. Import items keep their row with the pointer cleared; releases, creators and series are untouched. If the work has read history, a checkbox must be ticked, and the server checks it too.
  - **Merge into another book…** searches the library, previews both books side by side with the combined result for either choice of kept record, then merges.
  - Every merge, the dashboard's duplicate merge included, now combines the two library entries: the furthest-along status (read > in progress > want to read > abandoned > excluded), the kept rating else the other's, and both notes joined. Before this, the source's entry was dropped.
  - The series-merge undo now skips works deleted or merged away since.
  - No undo for either action; the nightly backup is the safety net.
  - Design: `docs/superpowers/specs/2026-11-01-library-maintenance-remove-merge-design.md`.
```

- [ ] **Step 8: Commit**

```bash
git add app/components/LibraryMaintenance.tsx "app/routes/_app.works.\$id.tsx" "app/routes/_app._index.tsx" app/providers/fixture.server.ts e2e/library-maintenance.spec.ts ROADMAP.md
git commit -m "feat: Remove from library and Merge into another book on the work page"
```
