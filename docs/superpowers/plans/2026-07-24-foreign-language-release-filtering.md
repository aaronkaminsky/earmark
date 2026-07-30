# Foreign-Language Release Filtering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record a language on each suggested release and hide non-English ones from the Releases page by default, without ever dropping a candidate.

**Architecture:** A new pure module `app/lib/language.ts` resolves a candidate's language from two signals with explicit precedence — a provider-declared language wins, and an ISBN registration-group denylist fills the gap when none is declared. `checkFollow` stores the result on the `release` row; the Releases loader partitions rows for display. Nothing is filtered out of the release check itself.

**Tech Stack:** TypeScript, React Router 7 (framework mode), Drizzle ORM + better-sqlite3, Vitest.

**Spec:** `docs/superpowers/specs/2026-07-24-foreign-language-release-filtering-design.md`

## Global Constraints

- **Flag, never drop.** No task may cause a candidate to be discarded because of its language. `isSeriesEntry` in `app/lib/releases.server.ts` must not be modified.
- **Unknown is not foreign.** `isNonEnglish(null)` and `isNonEnglish(undefined)` are both `false`.
- **Denylist, not allowlist.** Groups 978-0, 978-1, 979-8 and any unlisted group (including 978-93 India and 978-9971 Singapore) resolve to `null`, never to a foreign language.
- **Declared language beats inferred.** ISBN inference only fills a `null`.
- **All-foreign rule.** A multi-ISBN candidate is foreign only when *every* ISBN falls in a denied group. A multi-valued language array resolves to English whenever English appears in it.
- Run tests with `npx vitest run <file>`. Run the full suite with `npm test`. Typecheck with `npm run typecheck`.
- Do **not** call `EnterWorktree` or `ExitWorktree`; the controller has already prepared the worktree.

---

### Task 1: Language resolution module

**Files:**
- Create: `app/lib/language.ts`
- Test: `tests/language.test.ts`

**Interfaces:**
- Consumes: `cleanIsbn` from `app/lib/normalize.ts`; the `WorkCandidate` type from `app/providers/types.ts` (its `language?: string` field is added in Task 2 — this task's `resolveCandidateLanguage` accepts a structurally-typed argument so it compiles before then, see Step 3).
- Produces:
  - `normalizeLanguageCode(raw: string): string | null`
  - `pickLanguage(codes: string[]): string | null`
  - `languageFromIsbns(isbns: string[]): string | null`
  - `resolveCandidateLanguage(c: { language?: string; isbns: string[] }): string | null`
  - `isNonEnglish(language: string | null | undefined): boolean`

- [ ] **Step 1: Write the failing test**

Create `tests/language.test.ts`:

```ts
import { expect, test } from "vitest";
import {
  isNonEnglish, languageFromIsbns, normalizeLanguageCode, pickLanguage, resolveCandidateLanguage,
} from "../app/lib/language";

test("normalizeLanguageCode maps MARC 3-letter to ISO 2-letter and passes 2-letter through", () => {
  expect(normalizeLanguageCode("eng")).toBe("en");
  expect(normalizeLanguageCode("ger")).toBe("de");
  expect(normalizeLanguageCode("GER")).toBe("de");
  expect(normalizeLanguageCode("en")).toBe("en");
  // an unmapped 3-letter code passes through: MARC English is only "eng",
  // so anything unmapped is genuinely not English.
  expect(normalizeLanguageCode("fin")).toBe("fin");
  expect(normalizeLanguageCode("")).toBeNull();
  expect(normalizeLanguageCode("english")).toBeNull();
});

test("pickLanguage resolves to English whenever English appears in the set", () => {
  // Open Library returns ["ita","eng"] for Adrian Tchaikovsky's "Terrible Worlds";
  // taking the first entry would hide a title that has an English edition.
  expect(pickLanguage(["ita", "eng"])).toBe("en");
  expect(pickLanguage(["eng"])).toBe("en");
  expect(pickLanguage(["ger", "fre"])).toBe("de");
  expect(pickLanguage([])).toBeNull();
  expect(pickLanguage(["nonsense"])).toBeNull();
});

test("languageFromIsbns flags the real foreign editions from the corpus", () => {
  // "Codex Alera 02. Im Schatten des Fuersten" - the dismissed row that motivated this work
  expect(languageFromIsbns(["9783442265848", "3442265843"])).toBe("de");
  // "Im Auftrag des Yeti"
  expect(languageFromIsbns(["9783867623056"])).toBe("de");
  // "Drobna przysluga" and "Akta Dresdena. Zdrajca"
  expect(languageFromIsbns(["9788374806824"])).toBe("pl");
  expect(languageFromIsbns(["9788374808293"])).toBe("pl");
});

test("languageFromIsbns leaves English and unlisted groups unknown", () => {
  expect(languageFromIsbns(["9780593199336"])).toBeNull();  // "Twelve Months", 2026
  expect(languageFromIsbns(["9781039452442"])).toBeNull();  // "Warriorborn", 978-1
  expect(languageFromIsbns(["9798379114671"])).toBeNull();  // "Instinct", 979-8 Amazon KDP
  expect(languageFromIsbns(["9789389152289"])).toBeNull();  // 978-93 India, publishes in English
  expect(languageFromIsbns([])).toBeNull();
  expect(languageFromIsbns(["not-an-isbn"])).toBeNull();
});

test("languageFromIsbns treats a work as foreign only when every ISBN is foreign", () => {
  // Open Library work records aggregate editions, so a work can carry both.
  expect(languageFromIsbns(["9783442265848", "9780593199336"])).toBeNull();
  expect(languageFromIsbns(["9783442265848", "9783867623056"])).toBe("de");
});

test("resolveCandidateLanguage prefers a declared language over the ISBN inference", () => {
  // an English edition from a German publisher stays English
  expect(resolveCandidateLanguage({ language: "en", isbns: ["9783442265848"] })).toBe("en");
  expect(resolveCandidateLanguage({ language: "eng", isbns: [] })).toBe("en");
  expect(resolveCandidateLanguage({ isbns: ["9783442265848"] })).toBe("de");
  expect(resolveCandidateLanguage({ isbns: [] })).toBeNull();
});

test("isNonEnglish treats unknown as not foreign", () => {
  expect(isNonEnglish(null)).toBe(false);
  expect(isNonEnglish(undefined)).toBe(false);
  expect(isNonEnglish("en")).toBe(false);
  expect(isNonEnglish("de")).toBe(true);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/language.test.ts`
Expected: FAIL — `Failed to resolve import "../app/lib/language"`.

- [ ] **Step 3: Write the implementation**

Create `app/lib/language.ts`:

```ts
import { cleanIsbn } from "./normalize";

const MARC_TO_ISO: Record<string, string> = {
  eng: "en", ger: "de", deu: "de", fre: "fr", fra: "fr", spa: "es", ita: "it",
  jpn: "ja", rus: "ru", chi: "zh", zho: "zh", pol: "pl", dut: "nl", nld: "nl",
  por: "pt", swe: "sv", nor: "no", dan: "da", cze: "cs", ces: "cs", kor: "ko",
};

/**
 * ISBN registration groups that are reliably non-English, as full ISBN-13 prefixes.
 * A denylist rather than an allowlist of English groups: 978-93 (India) and 978-9971
 * (Singapore) publish heavily in English, so an allowlist would misflag them.
 * Ordered longest-prefix-first so the two-digit groups match before the one-digit ones.
 */
const FOREIGN_PREFIXES: [string, string][] = [
  ["978972", "pt"],
  ["97910", "fr"],
  ["97880", "cs"], ["97882", "no"], ["97883", "pl"], ["97884", "es"],
  ["97885", "pt"], ["97887", "da"], ["97888", "it"], ["97889", "ko"],
  ["97890", "nl"], ["97891", "sv"], ["97894", "nl"],
  ["9782", "fr"], ["9783", "de"], ["9784", "ja"], ["9785", "ru"], ["9787", "zh"],
];

export function normalizeLanguageCode(raw: string): string | null {
  const c = raw.trim().toLowerCase();
  if (!/^[a-z]{2,3}$/.test(c)) return null;
  if (c.length === 2) return c;
  return MARC_TO_ISO[c] ?? c;
}

export function pickLanguage(codes: string[]): string | null {
  const normalized = codes
    .map(normalizeLanguageCode)
    .filter((c): c is string => c !== null);
  if (normalized.length === 0) return null;
  return normalized.includes("en") ? "en" : normalized[0];
}

/** ISBN-10 group digits match the 978-prefixed ISBN-13 form, so prepend 978 to compare. */
function groupSource(raw: string): string | null {
  const c = cleanIsbn(raw);
  if (!c) return null;
  return c.length === 10 ? `978${c}` : c;
}

function foreignLanguageForIsbn(isbn: string): string | null {
  for (const [prefix, language] of FOREIGN_PREFIXES) {
    if (isbn.startsWith(prefix)) return language;
  }
  return null;
}

export function languageFromIsbns(isbns: string[]): string | null {
  const sources = isbns.map(groupSource).filter((s): s is string => s !== null);
  if (sources.length === 0) return null;
  const languages = sources.map(foreignLanguageForIsbn);
  // Any ISBN outside a denied group means the work has a plausibly-English edition.
  if (languages.some((l) => l === null)) return null;
  return languages[0];
}

export function resolveCandidateLanguage(c: { language?: string; isbns: string[] }): string | null {
  const declared = c.language ? normalizeLanguageCode(c.language) : null;
  return declared ?? languageFromIsbns(c.isbns);
}

export function isNonEnglish(language: string | null | undefined): boolean {
  return !!language && language !== "en";
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/language.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add app/lib/language.ts tests/language.test.ts
git commit -m "feat: add language resolution from provider field and ISBN registration group"
```

---

### Task 2: Carry language through both metadata providers

**Files:**
- Modify: `app/providers/types.ts`
- Modify: `app/providers/googlebooks.server.ts`
- Modify: `app/providers/openlibrary.server.ts`
- Modify: `tests/fixtures/openlibrary-search.json`, `tests/fixtures/googlebooks-volumes.json`
- Test: `tests/openlibrary.test.ts`, `tests/googlebooks.test.ts`

**Interfaces:**
- Consumes: `pickLanguage` from `app/lib/language.ts` (Task 1).
- Produces: `WorkCandidate.language?: string` — a declared language code. Google Books supplies a 2-letter ISO code verbatim; Open Library supplies an array collapsed through `pickLanguage`. Consumers must still pass it through `normalizeLanguageCode`, which `resolveCandidateLanguage` does.

- [ ] **Step 1: Add `language` to the test fixtures**

In `tests/fixtures/openlibrary-search.json`, add a `language` key to the single doc, after `"isbn"`:

```json
      "isbn": ["9780765334220", "0765334224"],
      "language": ["eng"],
      "cover_i": 7898938
```

In `tests/fixtures/googlebooks-volumes.json`, add a `language` key to `volumeInfo`, after `"publishedDate"`:

```json
        "publishedDate": "2013-09-24",
        "language": "en",
```

- [ ] **Step 2: Write the failing tests**

Append to `tests/openlibrary.test.ts`:

```ts
test("searchWorks carries language through, collapsing the array and normalizing MARC codes", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = openLibraryProvider(createTestDb());
  const results = await p.searchWorks({ author: "Steven Brust" });
  expect(results[0].language).toBe("en");
});

test("searchWorks requests the language field and leaves it undefined when absent", async () => {
  const doc = { key: "/works/OL1W", title: "Untitled", author_name: ["A"], isbn: [] };
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ numFound: 1, docs: [doc] })));
  vi.stubGlobal("fetch", fetchMock);
  const p = openLibraryProvider(createTestDb());
  const results = await p.searchWorks({ author: "A" });
  expect(decodeURIComponent(fetchMock.mock.calls[0][0] as string)).toContain("language");
  expect(results[0].language).toBeUndefined();
});
```

Append to `tests/googlebooks.test.ts`:

```ts
test("searchWorks carries volumeInfo.language through", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = googleBooksProvider(createTestDb());
  const results = await p.searchWorks({ author: "Steven Brust" });
  expect(results[0].language).toBe("en");
});

test("searchWorks leaves language undefined when the volume declares none", async () => {
  const item = { id: "X1", volumeInfo: { title: "Untitled", authors: ["A"] } };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [item] }))));
  const p = googleBooksProvider(createTestDb());
  const results = await p.searchWorks({ author: "A" });
  expect(results[0].language).toBeUndefined();
});
```

Note: `tests/googlebooks.test.ts` already imports `googleBooksProvider`, `createTestDb`, `vi`, `expect`, `test`, and defines `fixture`. Reuse those; do not redeclare them.

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run tests/openlibrary.test.ts tests/googlebooks.test.ts`
Expected: FAIL — the new assertions get `undefined` where `"en"` is expected, and the Open Library URL assertion fails because `language` is not in the `fields=` list.

- [ ] **Step 4: Add the field to the shared type**

In `app/providers/types.ts`, add to `WorkCandidate` after `coverUrl`:

```ts
  coverUrl?: string;
  language?: string;
```

- [ ] **Step 5: Implement in Google Books**

In `app/providers/googlebooks.server.ts`, add `language` to the `Volume` type:

```ts
  volumeInfo: {
    title?: string; authors?: string[]; publishedDate?: string;
    industryIdentifiers?: { type: string; identifier: string }[];
    imageLinks?: { thumbnail?: string };
    language?: string;
  };
```

and to `toCandidate`, after `coverUrl`:

```ts
    coverUrl: info.imageLinks?.thumbnail,
    language: info.language,
```

- [ ] **Step 6: Implement in Open Library**

In `app/providers/openlibrary.server.ts`, add the import:

```ts
import { pickLanguage } from "../lib/language";
```

add `language` to the `OlDoc` type:

```ts
type OlDoc = {
  key: string; title: string; author_name?: string[];
  first_publish_year?: number; isbn?: string[]; cover_i?: number;
  language?: string[];
};
```

add it to `toCandidate`, after `coverUrl`:

```ts
    coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : undefined,
    language: pickLanguage(d.language ?? []) ?? undefined,
```

and add `language` to the `fields=` list in `query` — it is currently absent, so the field is never fetched:

```ts
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}${sortParam}&limit=${limit}&fields=key,title,author_name,first_publish_year,isbn,cover_i,language`;
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `npx vitest run tests/openlibrary.test.ts tests/googlebooks.test.ts`
Expected: PASS. The pre-existing tests still pass — they use `toMatchObject`, so the added fixture key does not break them.

- [ ] **Step 8: Typecheck and commit**

```bash
npm run typecheck
git add app/providers tests/openlibrary.test.ts tests/googlebooks.test.ts tests/fixtures
git commit -m "feat: read language from Google Books and Open Library responses"
```

---

### Task 3: Persist language on the release row

**Files:**
- Modify: `app/db/schema.ts:110-120` (the `release` table)
- Create: `drizzle/0005_*.sql` (generated, do not hand-write)
- Modify: `app/lib/releases.server.ts` (`checkFollow` insert, `listReleases` select + return type)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Consumes: `resolveCandidateLanguage` from `app/lib/language.ts` (Task 1); `WorkCandidate.language` (Task 2).
- Produces: `release.language` column (nullable text); `listReleases` rows gain `language: string | null`.

- [ ] **Step 1: Write the failing test**

Append to `tests/releases.test.ts`:

```ts
test("a foreign-language candidate is recorded with its language, never dropped", async () => {
  const db = createTestDb();
  seedDresden(db);
  const germanEdition: WorkCandidate = {
    provider: "stub", externalId: "G1", title: "Codex Alera 02. Im Schatten des Fürsten",
    authors: ["Jim Butcher"], isbns: ["9783442265848", "3442265843"],
  };
  const stats = await runReleaseCheck(db, [stub([germanEdition, twelveMonths])]);
  // both are inserted: language flags, it never filters
  expect(stats.found).toBe(2);
  const rows = db.select().from(release).all();
  expect(rows.find((r) => r.providerRef === "G1")!.language).toBe("de");
  expect(rows.find((r) => r.providerRef === "N1")!.language).toBeNull();
  expect(listReleases(db).find((r) => r.title.startsWith("Codex Alera"))!.language).toBe("de");
});

test("a declared language on the candidate wins over its ISBN group", async () => {
  const db = createTestDb();
  seedDresden(db);
  const englishFromGermanPublisher: WorkCandidate = {
    provider: "stub", externalId: "G2", title: "An English Edition",
    authors: ["Jim Butcher"], isbns: ["9783442265848"], language: "en",
  };
  await runReleaseCheck(db, [stub([englishFromGermanPublisher])]);
  expect(db.select().from(release).all()[0].language).toBe("en");
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/releases.test.ts`
Expected: FAIL — `Property 'language' does not exist` / the column is undefined.

- [ ] **Step 3: Add the column to the schema**

In `app/db/schema.ts`, in the `release` table, add after `publicationDate`:

```ts
  publicationDate: text("publication_date"),
  language: text("language"),
```

- [ ] **Step 4: Generate the migration**

Run: `npx drizzle-kit generate`
Expected: a new `drizzle/0005_<name>.sql` containing `ALTER TABLE \`release\` ADD \`language\` text;`, plus updated `drizzle/meta/`.

Read the generated file and confirm it contains only that `ALTER TABLE`. If it contains anything else — a table rebuild, a drop, or changes to other tables — stop and report it rather than committing.

- [ ] **Step 5: Store the language on insert**

In `app/lib/releases.server.ts`, add the import:

```ts
import { resolveCandidateLanguage } from "./language";
```

and in `checkFollow`, add to the `db.insert(release).values({...})` object after `publicationDate`:

```ts
      publicationDate: c.firstPublicationYear ? String(c.firstPublicationYear) : null,
      language: resolveCandidateLanguage(c),
```

- [ ] **Step 6: Return the language from `listReleases`**

In `app/lib/releases.server.ts`, add `r.language` to the `SELECT` list and `language` to the return type:

```ts
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.state, r.language,
            s.id seriesId, s.name seriesName
```

The function already ends with an `as` cast on `.all()`. Extend that existing object type by
adding one property — do not add a second cast:

```ts
  ).all() as {
    id: number; title: string; publicationDate: string | null; provider: string;
    language: string | null;
    state: "new" | "seen" | "added" | "dismissed"; seriesId: number; seriesName: string;
  }[];
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS, including all pre-existing tests in the file.

- [ ] **Step 8: Typecheck and commit**

```bash
npm run typecheck
git add app/db/schema.ts drizzle app/lib/releases.server.ts tests/releases.test.ts
git commit -m "feat: record resolved language on each suggested release"
```

---

### Task 4: Hide non-English releases by default

**Files:**
- Modify: `app/routes/_app.releases.tsx` (loader and component)
- Test: `tests/routes.releases.test.ts`

**Interfaces:**
- Consumes: `isNonEnglish` from `app/lib/language.ts` (Task 1); `listReleases` rows with `language` (Task 3).
- Produces: loader returns `{ rows, hiddenCount, showAll, lastCheckedAt }`.

- [ ] **Step 1: Write the failing test**

Append to `tests/routes.releases.test.ts`:

```ts
test("non-English releases are hidden by default and revealed with ?lang=all", async () => {
  const db = getDb();
  const seriesId = seedFollowedDune();
  const [f] = db.select().from(follow).where(eq(follow.targetId, seriesId)).all();
  db.insert(release).values({
    followId: f.id, title: "Der Wüstenplanet", provider: "stub",
    providerRef: "DE-1", language: "de",
  }).run();

  const { loader } = await import("../app/routes/_app.releases");
  const def = await (loader as any)({ request: await authedRequest("http://x/releases") });
  expect(def.rows.some((r: any) => r.title === "Der Wüstenplanet")).toBe(false);
  expect(def.hiddenCount).toBe(1);
  expect(def.showAll).toBe(false);

  const all = await (loader as any)({ request: await authedRequest("http://x/releases?lang=all") });
  expect(all.rows.some((r: any) => r.title === "Der Wüstenplanet")).toBe(true);
  expect(all.hiddenCount).toBe(1);
  expect(all.showAll).toBe(true);
});
```

Add `follow` to the existing `../app/db/schema` import in this file (it currently imports `libraryEntry, release, series`).

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/routes.releases.test.ts`
Expected: FAIL — `hiddenCount` is `undefined` and the German row appears in the default `rows`.

- [ ] **Step 3: Partition the rows in the loader**

In `app/routes/_app.releases.tsx`, add the import:

```ts
import { isNonEnglish } from "../lib/language";
```

and replace the loader body:

```ts
export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const all = listReleases(db);
  const showAll = new URL(request.url).searchParams.get("lang") === "all";
  const foreign = all.filter((r) => isNonEnglish(r.language));
  return {
    rows: showAll ? all : all.filter((r) => !isNonEnglish(r.language)),
    hiddenCount: foreign.length,
    showAll,
    lastCheckedAt: lastReleaseCheckAt(db),
  };
}
```

- [ ] **Step 4: Render the toggle and the language badge**

In the component, change the destructuring:

```ts
  const { rows, hiddenCount, showAll, lastCheckedAt } = useLoaderData<typeof loader>();
```

Add the toggle directly below the `<PageHeader ... />` element and above `<ul className="space-y-2">`:

```tsx
      {hiddenCount > 0 ? (
        <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
          {showAll ? (
            <>
              Showing {hiddenCount} non-English {hiddenCount === 1 ? "release" : "releases"}.{" "}
              <Link to="/releases" className="font-medium text-orange-600 hover:underline dark:text-orange-400">Hide</Link>
            </>
          ) : (
            <>
              {hiddenCount} non-English {hiddenCount === 1 ? "release" : "releases"} hidden.{" "}
              <Link to="/releases?lang=all" className="font-medium text-orange-600 hover:underline dark:text-orange-400">Show all</Link>
            </>
          )}
        </p>
      ) : null}
```

And in the row `<span>`, add a language badge after the state badge:

```tsx
              <Badge tone={r.state}>{r.state}</Badge>
              {isNonEnglish(r.language) ? <> <Badge tone="neutral">{r.language}</Badge></> : null}
```

`Link` and `Badge` are already imported in this file.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/routes.releases.test.ts`
Expected: PASS, including the pre-existing lifecycle test.

- [ ] **Step 6: Typecheck, run the full suite, and commit**

```bash
npm run typecheck
npm test
git add app/routes/_app.releases.tsx tests/routes.releases.test.ts
git commit -m "feat: hide non-English releases by default with a show-all toggle"
```

---

### Task 5: Backfill existing release rows

**Files:**
- Create: `scripts/backfill-release-language.ts`

**Interfaces:**
- Consumes: `getDb` from `app/db/client.server.ts`; `resolveCandidateLanguage` from `app/lib/language.ts` (Task 1).
- Produces: nothing importable — a one-off script, run manually.

Existing rows are never revisited by the release check (`checkFollow`'s insert is `onConflictDoNothing`), so without this the feature appears broken on the rows already in the database.

- [ ] **Step 1: Write the script**

Create `scripts/backfill-release-language.ts`, following the `scripts/hash-password.ts` precedent:

```ts
import { getDb } from "../app/db/client.server";
import { resolveCandidateLanguage } from "../app/lib/language";
import type { WorkCandidate } from "../app/providers/types";

const db = getDb();
const rows = db.$client.prepare(
  `SELECT id, raw_data rawData FROM release WHERE language IS NULL AND raw_data IS NOT NULL`,
).all() as { id: number; rawData: string }[];

const update = db.$client.prepare(`UPDATE release SET language = ? WHERE id = ?`);
let updated = 0;
for (const row of rows) {
  let candidate: WorkCandidate;
  try {
    candidate = JSON.parse(row.rawData) as WorkCandidate;
  } catch {
    console.warn(`release ${row.id}: unparseable raw_data, skipped`);
    continue;
  }
  const language = resolveCandidateLanguage({ language: candidate.language, isbns: candidate.isbns ?? [] });
  if (!language) continue;
  update.run(language, row.id);
  updated++;
}
console.log(`scanned ${rows.length} rows, set language on ${updated}`);
```

Rows whose `raw_data` is null are excluded by the query — that column is nullable. Rows that resolve to no language are left null, so the script is safe to re-run.

- [ ] **Step 2: Verify against a throwaway copy of the real database**

Never run this against `data/app.db` directly. Copy it first:

```bash
mkdir -p /tmp/backfill-check
cp data/app.db /tmp/backfill-check/app.db
DATABASE_PATH=/tmp/backfill-check/app.db npx tsx scripts/backfill-release-language.ts
sqlite3 /tmp/backfill-check/app.db \
  "SELECT coalesce(language,'-'), substr(title,1,55) FROM release ORDER BY language IS NULL, title;"
```

Expected: `Codex Alera 02. Im Schatten des Fürsten` resolves to `de`. Every other row stays `-`. If any English title is assigned a language, stop and report which one and why before proceeding.

- [ ] **Step 3: Delete the throwaway copy**

```bash
rm -rf /tmp/backfill-check
```

- [ ] **Step 4: Commit**

```bash
git add scripts/backfill-release-language.ts
git commit -m "feat: add one-off backfill for release language"
```

---

### Task 6: Strike the backlog line

**Files:**
- Modify: `ROADMAP.md`

- [ ] **Step 1: Re-read the file before editing it**

Read `ROADMAP.md` fresh. Do not assume the line's position or wording from this plan — confirm it in the current file first.

- [ ] **Step 2: Remove the backlog line**

Delete this line from the `## Backlog` section:

```
- Filter foreign-language editions out of suggested releases
```

Leave every other backlog line untouched — in particular the box-set noise and `isSeriesEntry` items are explicitly out of scope for this work.

- [ ] **Step 3: Commit**

```bash
git add ROADMAP.md
git commit -m "docs: strike completed foreign-language release filtering backlog line"
```

---

## Verification

Before opening a PR:

```bash
npm run typecheck
npm test
```

Expected: typecheck clean, full suite green.
