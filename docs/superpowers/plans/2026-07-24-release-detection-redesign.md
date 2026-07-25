# Release Detection Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix release detection so it finds real new books in a followed series, by searching providers by author instead of by series-name-as-title, and by admitting same-author candidates into the review queue instead of silently rejecting anything whose title doesn't literally contain the series name.

**Architecture:** `MetadataProvider.searchWorks` gains an author-only query mode (both providers already support author-scoped search syntax — `author:"..."` for OpenLibrary, `inauthor:"..."` for Google Books — sorted newest-first where the API supports it). `releases.server.ts`'s `checkFollow` calls this once per tracked series author (up to 3) instead of once with the series name as the title. Its post-filter (`isSeriesEntry`) drops the old "title must contain series name" gate — every other existing noise filter (wrong author, wrong media type, collections/omnibuses, exact-name matches, already-known works) stays as-is. No recency filter is added (deliberately — see spec); publication date is used only as a display-sort tiebreaker in `listReleases`.

**Tech Stack:** React Router 8, Drizzle ORM 0.45 + better-sqlite3, vitest. No schema changes, no migration.

**Spec:** `docs/superpowers/specs/2026-07-24-release-detection-redesign-design.md`

## Global Constraints

- Node 22.
- No schema/migration changes in this plan — every change is to provider query-building and filtering logic.
- Parameterized SQL only; never interpolate user input (the raw-SQL `ORDER BY` change in Task 4 has no user-controlled input, but keep it a static string).
- Match existing style: no added comments/docstrings, no code left over that isn't used (delete the `inSeries` gate rather than leaving it computed-but-unused).
- Run tests with `npx vitest run <path>` (project's `npm test` = `vitest run`, no watch mode).
- Commit after every task; never push or merge without the user.
- The live DB at the ROOT checkout is real user data. Task 5 (real-corpus acceptance) works against a **copy** only — never point the dev server's `DATABASE_PATH` at the real `data/app.db` file directly.

---

### Task 1: OpenLibrary provider — author-only search

**Files:**
- Modify: `app/providers/types.ts`
- Modify: `app/providers/openlibrary.server.ts`
- Test: `tests/openlibrary.test.ts`

**Interfaces:**
- Produces: `MetadataProvider.searchWorks(q: { title?: string; author?: string })` — `title` is now optional (was required). `openLibraryProvider(db).searchWorks({ author })` with no `title` queries `author:"<name>"`, adds `&sort=new`, and raises the result limit to 25 (was 10 for every query).

- [ ] **Step 1: Write the failing test** — append to `tests/openlibrary.test.ts`:

```ts
test("searchWorks with author only omits the title term, sorts newest first, and raises the result limit", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ numFound: 0, docs: [] })));
  vi.stubGlobal("fetch", fetchMock);
  const p = openLibraryProvider(createTestDb());
  await p.searchWorks({ author: "Jim Butcher" });
  const calledUrl = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
  expect(calledUrl).toContain('q=author:"Jim Butcher"');
  expect(calledUrl).not.toContain("title:");
  expect(calledUrl).toContain("sort=new");
  expect(calledUrl).toContain("limit=25");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/openlibrary.test.ts`
Expected: FAIL — current `searchWorks({ author })` (no `title`) throws because `title.replace` is called on `undefined`, or TypeScript refuses to compile since `title` is required. Either way, red.

- [ ] **Step 3: Implement** — replace the whole file `app/providers/openlibrary.server.ts` body from the `query` function down with:

```ts
import type { Db } from "../db/client.server";
import { cachedFetchJson } from "./http.server";
import type { MetadataProvider, WorkCandidate } from "./types";

type OlDoc = {
  key: string; title: string; author_name?: string[];
  first_publish_year?: number; isbn?: string[]; cover_i?: number;
};

function toCandidate(d: OlDoc): WorkCandidate {
  return {
    provider: "openlibrary",
    externalId: d.key,
    title: d.title,
    authors: d.author_name ?? [],
    firstPublicationYear: d.first_publish_year,
    isbns: d.isbn ?? [],
    coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : undefined,
  };
}

async function query(db: Db, q: string, opts: { sort?: string; limit?: number } = {}): Promise<WorkCandidate[]> {
  const limit = opts.limit ?? 10;
  const sortParam = opts.sort ? `&sort=${opts.sort}` : "";
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}${sortParam}&limit=${limit}&fields=key,title,author_name,first_publish_year,isbn,cover_i`;
  const json = (await cachedFetchJson(db, "openlibrary", url)) as { docs?: OlDoc[] };
  return (json.docs ?? []).map(toCandidate);
}

export function openLibraryProvider(db: Db): MetadataProvider {
  return {
    name: "openlibrary",
    async searchWorks({ title, author }) {
      const t = title?.replace(/"/g, "");
      const a = author?.replace(/"/g, "");
      if (t && a) return query(db, `title:"${t}" author:"${a}"`);
      if (t) return query(db, `title:"${t}"`);
      if (a) return query(db, `author:"${a}"`, { sort: "new", limit: 25 });
      return [];
    },
    async lookupByIsbn(isbn) {
      const results = await query(db, `isbn:${isbn}`);
      return results[0] ?? null;
    },
  };
}
```

Then in `app/providers/types.ts`, change:

```ts
  searchWorks(q: { title: string; author?: string }): Promise<WorkCandidate[]>;
```

to:

```ts
  searchWorks(q: { title?: string; author?: string }): Promise<WorkCandidate[]>;
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/openlibrary.test.ts`
Expected: PASS — all 4 tests (the 3 existing ones plus the new one) green. The two existing title-based tests are unaffected: their URLs are built identically to before (no `sort`/`limit` override applied when `title` is present).

- [ ] **Step 5: Run the typecheck**

Run: `npm run typecheck`
Expected: PASS — no other call site breaks, since `resolve.server.ts` and `_app.add.tsx` always pass `title`.

- [ ] **Step 6: Commit**

```bash
git add app/providers/types.ts app/providers/openlibrary.server.ts tests/openlibrary.test.ts
git commit -m "feat: support author-only OpenLibrary search, sorted newest-first"
```

---

### Task 2: Google Books provider — author-only search

**Files:**
- Modify: `app/providers/googlebooks.server.ts`
- Test: `tests/googlebooks.test.ts`

**Interfaces:**
- Consumes: `MetadataProvider.searchWorks(q: { title?: string; author?: string })` (Task 1).
- Produces: `googleBooksProvider(db).searchWorks({ author })` with no `title` queries `inauthor:"<name>"`, adds `&orderBy=newest`, and raises `maxResults` to 25 (was 10 for every query).

- [ ] **Step 1: Write the failing test** — append to `tests/googlebooks.test.ts`:

```ts
test("searchWorks with author only omits the title term, sorts newest first, and raises the result limit", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [] })));
  vi.stubGlobal("fetch", fetchMock);
  const p = googleBooksProvider(createTestDb());
  await p.searchWorks({ author: "Jim Butcher" });
  const calledUrl = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
  expect(calledUrl).toContain('inauthor:"Jim Butcher"');
  expect(calledUrl).not.toContain("intitle:");
  expect(calledUrl).toContain("orderBy=newest");
  expect(calledUrl).toContain("maxResults=25");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/googlebooks.test.ts`
Expected: FAIL — current implementation calls `title.replace` unconditionally, which throws on `undefined`.

- [ ] **Step 3: Implement** — replace `app/providers/googlebooks.server.ts` from the `query` function down with:

```ts
async function query(db: Db, q: string, opts: { orderBy?: string; maxResults?: number } = {}): Promise<WorkCandidate[]> {
  const maxResults = opts.maxResults ?? 10;
  const orderByParam = opts.orderBy ? `&orderBy=${opts.orderBy}` : "";
  const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}${orderByParam}&maxResults=${maxResults}`;
  const key = googleBooksApiKey();
  const fetchUrl = key ? `${url}&key=${encodeURIComponent(key)}` : url;
  const json = (await cachedFetchJson(db, "googlebooks", url, { minIntervalMs: 500, fetchUrl })) as { items?: Volume[] };
  return (json.items ?? []).filter((v) => v.volumeInfo?.title).map(toCandidate);
}

export function googleBooksProvider(db: Db): MetadataProvider {
  return {
    name: "googlebooks",
    async searchWorks({ title, author }) {
      const t = title?.replace(/"/g, "");
      const a = author?.replace(/"/g, "");
      if (t && a) return query(db, `intitle:"${t}" inauthor:"${a}"`);
      if (t) return query(db, `intitle:"${t}"`);
      if (a) return query(db, `inauthor:"${a}"`, { orderBy: "newest", maxResults: 25 });
      return [];
    },
    async lookupByIsbn(isbn) {
      const results = await query(db, `isbn:${isbn}`);
      return results[0] ?? null;
    },
  };
}
```

(The file's top — `type Volume`, `toCandidate` — is unchanged; only `query` and the exported provider factory change.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/googlebooks.test.ts`
Expected: PASS — all 5 tests (4 existing + 1 new) green.

- [ ] **Step 5: Run the typecheck**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add app/providers/googlebooks.server.ts tests/googlebooks.test.ts
git commit -m "feat: support author-only Google Books search, sorted newest-first"
```

---

### Task 3: `checkFollow` searches every tracked author; drop the title-substring gate

**Files:**
- Modify: `app/lib/releases.server.ts`
- Test: `tests/releases.test.ts`

**Interfaces:**
- Consumes: `MetadataProvider.searchWorks(q: { title?: string; author?: string })` (Tasks 1-2); `seriesAuthors(db, seriesId): string[]` (existing, unchanged, already returns up to 3 names ordered by frequency).
- Produces: `checkFollow` now calls `p.searchWorks({ author })` once per tracked author per provider (was once per provider with `{ title: series.name, author: topAuthor }`). `isSeriesEntry(c, s, authors, knownTitles): boolean` keeps the same signature but no longer requires the candidate's title/`seriesName` to reference the series name — a same-author, not-already-known, non-collection candidate is admitted even if its title has no overlap with the series name at all.

- [ ] **Step 1: Write the failing tests** — in `tests/releases.test.ts`:

Replace the `"runReleaseCheck filters known works, wrong authors, wrong mediaType, unrelated titles"` test (it currently asserts that a same-author, unrelated-title candidate is *rejected* — that's exactly the bug this plan fixes, so its expectation flips) with:

```ts
test("runReleaseCheck filters wrong authors and wrong mediaType, but admits same-author titles unrelated to the series name", async () => {
  const db = createTestDb();
  seedDresden(db);
  const noise: WorkCandidate[] = [
    { provider: "stub", externalId: "K1", title: "Storm Front", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
    { provider: "stub", externalId: "K2", title: "Dresden Files Encyclopedia", authors: ["Somebody Else"], isbns: [] },
    { provider: "stub", externalId: "K3", title: "The Dresden Files Movie", authors: ["Jim Butcher"], isbns: [], mediaType: "movie" },
  ];
  const admitted: WorkCandidate = {
    provider: "stub", externalId: "K4", title: "Completely Unrelated", authors: ["Jim Butcher"], isbns: [],
  };
  const stats = await runReleaseCheck(db, [stub([...noise, admitted])]);
  expect(stats.found).toBe(1);
  const rows = db.select().from(release).all();
  expect(rows.map((r) => r.title)).toEqual(["Completely Unrelated"]);
});
```

Update the flaky-provider test (`"a provider failure on one follow doesn't fail the run"`) to branch on `author` instead of `title`, since release checks no longer send a `title`:

```ts
test("a provider failure on one follow doesn't fail the run", async () => {
  const db = createTestDb();
  seedDresden(db);
  for (let i = 1; i <= 2; i++) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `V${i}`, title: `Vlad ${i}`, authors: ["Steven Brust"],
      isbns: [], seriesName: "Vlad Taltos", seriesPosition: i,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const vlad = db.select().from(series).all().find((x) => x.name === "Vlad Taltos")!;
  setSeriesFollowStatus(db, vlad.id, "active");
  const flaky: MetadataProvider = {
    name: "flaky",
    async searchWorks({ author }) {
      if (author === "Steven Brust") throw new Error("boom");
      return [twelveMonths];
    },
    async lookupByIsbn() { return null; },
  };
  const stats = await runReleaseCheck(db, [flaky]);
  expect(stats.checked).toBe(1);
  expect(stats.found).toBe(1);
  expect(stats.failures).toBe(1);
  const [run] = db.select().from(jobRun).all();
  expect(run.status).toBe("done");
  expect(JSON.parse(run.summary!)).toEqual({ checked: 1, found: 1, failures: 1 });
});
```

Add a new test proving every tracked author is searched, not just the most frequent one:

```ts
test("runReleaseCheck searches every tracked series author, not just the most frequent one", async () => {
  const db = createTestDb();
  for (const [i, pair] of [
    ["Prophecy of Frost", "Terry Pratchett"],
    ["Prophecy of Ash", "Neil Gaiman"],
  ].entries()) {
    const [title, author] = pair;
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `G${i}`, title, authors: [author],
      isbns: [], seriesName: "Ineffable Chronicles", seriesPosition: i + 1,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const s = db.select().from(series).all().find((x) => x.name === "Ineffable Chronicles")!;
  setSeriesFollowStatus(db, s.id, "active");
  const newBook: WorkCandidate = {
    provider: "stub", externalId: "N9", title: "Sequel", authors: ["Neil Gaiman"], isbns: [],
  };
  const seenAuthors: string[] = [];
  const provider: MetadataProvider = {
    name: "capture",
    async searchWorks({ author }) {
      if (author) seenAuthors.push(author);
      return author === "Neil Gaiman" ? [newBook] : [];
    },
    async lookupByIsbn() { return null; },
  };
  const stats = await runReleaseCheck(db, [provider]);
  expect(stats.found).toBe(1);
  expect(seenAuthors.sort()).toEqual(["Neil Gaiman", "Terry Pratchett"]);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/releases.test.ts`
Expected: FAIL — the rewritten "unrelated titles" test fails because the current `isSeriesEntry` still rejects `K4` (finds 0, not 1); the new multi-author test fails because `checkFollow` still only searches `authors[0]`; the flaky-provider test fails because the current provider is invoked with `{ title: s.name, author }`, so `author` alone is not what gates the throw the way the old test's `title` branch did (it may still incidentally pass or fail depending on argument shape — re-run to confirm red before touching implementation).

- [ ] **Step 3: Implement** — in `app/lib/releases.server.ts`, change `checkFollow`'s search loop from:

```ts
  const candidates: WorkCandidate[] = [];
  for (const p of providers) {
    candidates.push(...(await p.searchWorks({ title: s.name, author: authors[0] })));
  }
```

to:

```ts
  const candidates: WorkCandidate[] = [];
  for (const p of providers) {
    for (const author of authors) {
      candidates.push(...(await p.searchWorks({ author })));
    }
  }
```

Then in `isSeriesEntry`, remove the title/seriesName gate. Change:

```ts
function isSeriesEntry(
  c: WorkCandidate,
  s: { name: string; mediaType: string },
  authors: string[],
  knownTitles: string[],
): boolean {
  if ((c.mediaType ?? "book") !== s.mediaType) return false;
  const wanted = new Set(authors.map((a) => normalizeSeriesName(a)));
  if (!c.authors.some((a) => wanted.has(normalizeSeriesName(a)))) return false;
  const sname = normalizeSeriesName(s.name);
  const inSeries = (!!c.seriesName && normalizeSeriesName(c.seriesName) === sname)
    || normalizeSeriesName(c.title).includes(sname);
  if (!inSeries) return false;
  if (collectionRe.test(c.title)) return false;
  const nt = normalizeSeriesName(stripParentheticals(c.title));
  if (nt === sname) return false;
  if (nt.startsWith(sname) && /^\d+$/.test(nt.slice(sname.length).trim())) return false;
  const contained = knownTitles.filter((t) => {
    const k = normalizeSeriesName(t);
    return k.length >= 4 && nt.includes(k);
  });
  if (contained.length >= 2) return false;
  return true;
}
```

to:

```ts
function isSeriesEntry(
  c: WorkCandidate,
  s: { name: string; mediaType: string },
  authors: string[],
  knownTitles: string[],
): boolean {
  if ((c.mediaType ?? "book") !== s.mediaType) return false;
  const wanted = new Set(authors.map((a) => normalizeSeriesName(a)));
  if (!c.authors.some((a) => wanted.has(normalizeSeriesName(a)))) return false;
  const sname = normalizeSeriesName(s.name);
  if (collectionRe.test(c.title)) return false;
  const nt = normalizeSeriesName(stripParentheticals(c.title));
  if (nt === sname) return false;
  if (nt.startsWith(sname) && /^\d+$/.test(nt.slice(sname.length).trim())) return false;
  const contained = knownTitles.filter((t) => {
    const k = normalizeSeriesName(t);
    return k.length >= 4 && nt.includes(k);
  });
  if (contained.length >= 2) return false;
  return true;
}
```

(`c.seriesName` is no longer read anywhere in this function; the field itself stays on `WorkCandidate` since `addReleaseToLibrary` still reads and discards it when reconstructing a candidate from stored `rawData`.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS — all tests green, including the untouched noise-filter test (`"noise filters exclude reissues, collections, and junk records"`), which stays green because every one of its rejected fixtures (Z1-Z7) is filtered by a check other than the removed `inSeries` gate (already-known-title match, the collection regex, the exact-name/prefix-number checks, or the ≥2-known-titles containment check) — verify this explicitly by reading through Z1-Z7 in the test file against the new `isSeriesEntry` if anything unexpectedly turns green/red.

- [ ] **Step 5: Run the full test suite and typecheck**

Run: `npx vitest run && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add app/lib/releases.server.ts tests/releases.test.ts
git commit -m "fix: search release checks by author instead of series-name-as-title"
```

---

### Task 4: `listReleases` sorts by publication date within each state group

**Files:**
- Modify: `app/lib/releases.server.ts`
- Test: `tests/releases.test.ts`

**Interfaces:**
- Produces: `listReleases(db)` — same signature and return shape, but within each `state` group (new/seen/added/dismissed) rows are now ordered by `publicationDate` descending (nulls last) before falling back to `created_at DESC, id DESC`.

- [ ] **Step 1: Write the failing test** — append to `tests/releases.test.ts`:

```ts
test("listReleases orders same-state releases by publication date, newest first", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [f] = db.select().from(follow).all();
  db.insert(release).values({ followId: f.id, title: "Old New", provider: "s", providerRef: "a", publicationDate: "2020" }).run();
  db.insert(release).values({ followId: f.id, title: "Newer New", provider: "s", providerRef: "b", publicationDate: "2026" }).run();
  db.insert(release).values({ followId: f.id, title: "Unknown Date", provider: "s", providerRef: "c" }).run();
  const rows = listReleases(db);
  expect(rows.map((r) => r.title)).toEqual(["Newer New", "Old New", "Unknown Date"]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/releases.test.ts`
Expected: FAIL — current ordering only has `created_at DESC, id DESC` as the tiebreaker within a state, so insertion order (`Old New`, `Newer New`, `Unknown Date`) is preserved instead of the expected date-descending order.

- [ ] **Step 3: Implement** — in `app/lib/releases.server.ts`, change `listReleases`'s SQL from:

```ts
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.state,
            s.id seriesId, s.name seriesName
     FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'series'
     JOIN series s ON s.id = f.target_id
     ORDER BY CASE r.state WHEN 'new' THEN 0 WHEN 'seen' THEN 1 WHEN 'added' THEN 2 ELSE 3 END,
              r.created_at DESC, r.id DESC`,
```

to:

```ts
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.state,
            s.id seriesId, s.name seriesName
     FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'series'
     JOIN series s ON s.id = f.target_id
     ORDER BY CASE r.state WHEN 'new' THEN 0 WHEN 'seen' THEN 1 WHEN 'added' THEN 2 ELSE 3 END,
              r.publication_date DESC,
              r.created_at DESC, r.id DESC`,
```

(SQLite orders `NULL` last in a `DESC` sort by default, so `"Unknown Date"` — `publicationDate` left unset — correctly sorts after both dated rows with no extra `CASE`.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS — including the pre-existing `"listReleases orders new first"` test, whose two rows both have a `null` publicationDate and so are unaffected by the new tiebreaker.

- [ ] **Step 5: Run the full test suite and typecheck**

Run: `npx vitest run && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add app/lib/releases.server.ts tests/releases.test.ts
git commit -m "feat: sort release review queue by publication date within each state"
```

---

### Task 5: Real-corpus acceptance check

**Files:** none modified — verification only, against a **copy** of the real database.

- [ ] **Step 1: Copy the real database**

```bash
cp data/app.db /tmp/app-release-check-verify.db
```

- [ ] **Step 2: Run the dev server against the copy**

```bash
DATABASE_PATH=/tmp/app-release-check-verify.db npm run dev
```

- [ ] **Step 3: Trigger a manual release check**

Log in, go to `/follows` or `/releases`, and use the existing "Check now" action (calls `runReleaseCheck` — see `app/routes/_app.follows.tsx` / `app/routes/_app.releases.tsx`) for "The Singing Hills Cycle" specifically, since that's the series confirmed (during the investigation behind this plan's spec) to have real, in-print books the old title-search logic never found.

- [ ] **Step 4: Confirm the fix**

On `/releases`, confirm that "The Singing Hills Cycle" now has candidate entries in the review queue that are real Nghi Vo books not already in the library, and that dismissing an unrelated false-positive (if any surface, e.g. an unrelated standalone by the same author) works as expected via the existing dismiss action.

- [ ] **Step 5: Clean up**

```bash
rm /tmp/app-release-check-verify.db
```

Stop the dev server (it was only ever pointed at the copy, so the real `data/app.db` was never touched).

- [ ] **Step 6: Report back to the user**

Summarize what surfaced (which real books were found, any false positives seen and how many) so the user can confirm the trade-off from the spec (recall over precision) feels right in practice before this is considered done.

---

### Task 6: Filter out multi-contributor anthologies/magazines and promotional excerpts

**Why this task exists:** Task 5's real-corpus run (against a copy of the real database, author-only OpenLibrary search) confirmed the core fix — "The Singing Hills Cycle" went from 0 candidates to real, genuine unread books surfacing (`Brides of High Hill`, `Mammoths at the Gate`, etc.). It also surfaced two categories of noise the original spec's "favor recall" trade-off didn't anticipate and that the project owner asked to be tightened before merging:
1. Multi-contributor anthologies and magazine issues the author has one story in (e.g. `Long Hidden: Speculative Fiction from the Margins of History` — 19 listed authors; `LampLight - Volume 5 Issue 1` — 7 listed authors; `Crossed Genres Magazine 2.0 Book One` — 18 listed authors; `Tor.com Publishing 2020 Debut Sampler` — 4 listed authors). Every one of these had 4+ authors listed, while every genuine series entry and every existing test fixture has exactly 1 (or, for real co-authored single books, would have 2).
2. Promotional excerpts (e.g. `Siren Queen Sneak Peek`, `Chosen and the Beautiful Sneak Peek`) — single-author, but not actual books, just preview excerpts of a different real novel.

This does **not** touch the accepted cross-series noise from the original spec (e.g. `Siren Queen` and `The Chosen and the Beautiful` themselves — genuine other novels by the same author, correctly still admitted as an intentional trade-off). Only these two new, narrowly-targeted categories are filtered.

**Files:**
- Modify: `app/lib/releases.server.ts`
- Test: `tests/releases.test.ts`

**Interfaces:**
- Consumes/modifies: `isSeriesEntry(c: WorkCandidate, s: { name: string; mediaType: string }, authors: string[], knownTitles: string[]): boolean` (same signature, two new rejection checks added alongside the existing ones).

- [ ] **Step 1: Write the failing test** — append to `tests/releases.test.ts`:

```ts
test("runReleaseCheck filters multi-contributor anthologies/magazines and promotional excerpts", async () => {
  const db = createTestDb();
  seedDresden(db);
  const noise: WorkCandidate[] = [
    { provider: "stub", externalId: "A1", title: "Fantasy Anthology 2020", authors: ["Someone Else", "Another Author", "Jim Butcher", "A Fourth Writer"], isbns: [] },
    { provider: "stub", externalId: "A2", title: "Twelve Months Sneak Peek", authors: ["Jim Butcher"], isbns: [] },
  ];
  const stats = await runReleaseCheck(db, [stub([...noise, twelveMonths])]);
  expect(stats.found).toBe(1);
  const rows = db.select().from(release).all();
  expect(rows.map((r) => r.title)).toEqual(["Twelve Months"]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/releases.test.ts`
Expected: FAIL — both `A1` (4 authors) and `A2` ("Sneak Peek" in title) are currently admitted since no check rejects them, so `stats.found` is 3, not 1.

- [ ] **Step 3: Implement** — in `app/lib/releases.server.ts`, add a new regex constant next to the existing `collectionRe`:

```ts
const collectionRe = /\b(omnibus|collection|complete|anthology|box(ed)? set)\b/i;
const excerptRe = /\b(sneak peek|excerpt|preview)\b/i;
```

Then in `isSeriesEntry`, add two new checks right after the existing `collectionRe` check:

```ts
  if (collectionRe.test(c.title)) return false;
  if (excerptRe.test(c.title)) return false;
  if (c.authors.length > 2) return false;
```

(Full function after this change:)

```ts
function isSeriesEntry(
  c: WorkCandidate,
  s: { name: string; mediaType: string },
  authors: string[],
  knownTitles: string[],
): boolean {
  if ((c.mediaType ?? "book") !== s.mediaType) return false;
  const wanted = new Set(authors.map((a) => normalizeSeriesName(a)));
  if (!c.authors.some((a) => wanted.has(normalizeSeriesName(a)))) return false;
  const sname = normalizeSeriesName(s.name);
  if (collectionRe.test(c.title)) return false;
  if (excerptRe.test(c.title)) return false;
  if (c.authors.length > 2) return false;
  const nt = normalizeSeriesName(stripParentheticals(c.title));
  if (nt === sname) return false;
  if (nt.startsWith(sname) && /^\d+$/.test(nt.slice(sname.length).trim())) return false;
  const contained = knownTitles.filter((t) => {
    const k = normalizeSeriesName(t);
    return k.length >= 4 && nt.includes(k);
  });
  if (contained.length >= 2) return false;
  return true;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS — all tests green, including every pre-existing test (no existing fixture in this file has more than 1 author or an excerpt-style title, so neither new check changes any prior result).

- [ ] **Step 5: Run the full test suite and typecheck**

Run: `npx vitest run && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add app/lib/releases.server.ts tests/releases.test.ts
git commit -m "fix: filter multi-contributor anthologies and promotional excerpts from release candidates"
```

---

### Task 7: Re-verify against the real corpus

**Files:** none modified — verification only, against a **copy** of the real database (repeat of Task 5's method, now that Task 6 has landed).

- [ ] **Step 1: Copy the real database**

```bash
cp data/app.db /tmp/app-release-check-verify-2.db
```

- [ ] **Step 2: Run the same author-only OpenLibrary check as Task 5 against the copy** (Google Books was rate-limited during Task 5's run — retry it too if it has since cleared, but the acceptance criterion only requires OpenLibrary to demonstrate the fix, consistent with Task 5).

- [ ] **Step 3: Confirm** — for "The Singing Hills Cycle": the same real books from Task 5 still surface (`Brides of High Hill`, `Mammoths at the Gate`, etc.), and the anthology/magazine/sneak-peek noise from Task 5's run (`Long Hidden`, `LampLight`, `Crossed Genres`, `Tor.com Publishing 2020 Debut Sampler`, `Siren Queen Sneak Peek`, `Chosen and the Beautiful Sneak Peek`) is now gone. The two genuine other-novel false positives (`Siren Queen`, `The Chosen and the Beautiful`) are expected to remain — that's the accepted, unchanged trade-off from the original spec.

- [ ] **Step 4: Clean up**

```bash
rm /tmp/app-release-check-verify-2.db
```

- [ ] **Step 5: Report back to the user** with the before/after noise comparison.
