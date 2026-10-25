# Hardcover Series Source (slice 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Series follows matched to a Hardcover series take their releases from Hardcover's canonical member list (owned books excluded by identity link first), with author search as the fallback; the series page shows and corrects the match on every series.

**Architecture:** Pure selection logic (`app/lib/series-match.ts`) → a `SeriesSource` provider (`app/providers/hardcover.server.ts`, GraphQL over a new `cachedPostJson`) → linking/resolution (`app/lib/hardcover-link.server.ts`, writes `series.hardcover_*` columns and `external_id` work links) → a Hardcover branch in `checkFollow` → series page controls.

**Tech Stack:** TypeScript, React Router 8, better-sqlite3 + drizzle (migration via `npx drizzle-kit generate`), vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-10-25-hardcover-series-source-design.md` (binding). Research behind it: `docs/superpowers/research/2026-10-23-metadata-sources.md` (PR #64, may not be on this branch yet).

## Global Constraints

- Hardcover: `https://api.hardcover.app/v1/graphql`, `authorization: Bearer <token>`, token from `HARDCOVER_API_TOKEN`. Limits 60/min, burst 10, 5,000/day → `minIntervalMs: 1100`. ISBN lookups cached 30 days; series queries 24h.
- Never log, print, or put the token in a cache key, URL, or error message.
- A missing token means `getSeriesSource()` returns `null` and every existing behaviour is unchanged.
- `FRACTIONAL_MIN_READERS = 100`; whole-number positions have no minimum. Stopwords: `the, series, trilogy, mystery, cycle, chronicle, chronicles, diaries`; words of ≤ 3 characters ignored.
- `hardcover_status` ∈ `matched | manual | unmatched | unlinked | null`. `resolveSeries` never overwrites `manual` or `unlinked`. Unmatched retries after 30 days.
- "Owned" order: identity link (any library work linked to the member's Hardcover book) → matchKey (plain, then parentheticals stripped) → position fallback only via a `series_work` whose work has **no** Hardcover link → existing release row for the follow (onConflictDoNothing).
- Hardcover path inserts with **no recency floor**; any source error falls back to author search for that follow and is reported via `UnavailableProviders`.
- Creator follows unchanged. Existing tests must stay green unmodified except where a task says otherwise.
- Baseline: `npm test` 48 files / 621 tests; `npm run e2e` 15 tests (~20s). This Mac drops into maintenance sleep mid-run: prefix e2e (and long unit) runs with `caffeinate -i`; a failure in an untouched spec that coincides with `pmset -g log | rg ' Sleep '` is environmental — re-run once.
- `.env.example` is read-protected for agent tools; append with `printf '…\n' >> .env.example` and do not try to read it.

---

### Task 1: Pure selection logic

**Files:**
- Create: `app/lib/series-match.ts`
- Modify: `app/providers/types.ts` (append interfaces)
- Test: `tests/series-match.test.ts`

**Interfaces:**
- Produces (types.ts): `SeriesMember`, `SeriesMatch`, `IsbnBook`, `SeriesSource` exactly as below.
- Produces (series-match.ts): `FRACTIONAL_MIN_READERS`, `RawSeriesEntry`, `SeriesVote`, `canonicalMembers(entries)`, `seriesSimilarity(a, b)`, `chooseSeries(name, votes)`, `parseHardcoverSeriesRef(input)`.

- [ ] **Step 1: Append to `app/providers/types.ts`:**

```ts
/** A book in a series as a series source lists it, already reduced to one book per position. */
export interface SeriesMember {
  externalId: string;
  title: string;
  authors: string[];
  position: number | null;
  releaseDate: string | null;
  releaseYear: number | null;
}

export interface SeriesMatch { externalId: string; name: string; slug: string }

/** What a series source knows about one ISBN: the book it belongs to and that book's series. */
export interface IsbnBook { bookId: string; series: SeriesMatch[] }

/** Answers "which books are in this series", which no MetadataProvider can. */
export interface SeriesSource {
  name: string;
  /** Keyed by the ISBN passed in; ISBNs the source does not know are absent. */
  booksByIsbn(isbns: string[]): Promise<Map<string, IsbnBook>>;
  /** Canonical members only — see canonicalMembers. */
  listMembers(seriesId: string): Promise<SeriesMember[]>;
  findSeries(ref: { id: number } | { slug: string }): Promise<SeriesMatch | null>;
}
```

- [ ] **Step 2: Write the failing tests** — `tests/series-match.test.ts`:

```ts
import { expect, test } from "vitest";
import {
  canonicalMembers, chooseSeries, parseHardcoverSeriesRef, type RawSeriesEntry,
} from "../app/lib/series-match";

let nextId = 1;
const e = (position: number | null, title: string, usersCount: number, compilation = false): RawSeriesEntry => ({
  position,
  book: { id: nextId++, title, releaseYear: 2020, releaseDate: null, compilation, usersCount, authors: ["A"] },
});

test("the most-read book wins each position, so translations drop out", () => {
  const out = canonicalMembers([
    e(1, "Morderców tropimy w czwartki", 2), e(1, "The Thursday Murder Club", 3384), e(1, "TMC (Vietnamese)", 1),
    e(2, "The Man Who Died Twice", 1437), e(2, "Le Jeudi suivant", 0),
  ]);
  expect(out.map((m) => [m.position, m.title])).toEqual([[1, "The Thursday Murder Club"], [2, "The Man Who Died Twice"]]);
});

test("a compilation never wins, even with the most readers", () => {
  const out = canonicalMembers([e(1, "Books 1-3 Box Set", 9000, true), e(1, "Book One", 50)]);
  expect(out.map((m) => m.title)).toEqual(["Book One"]);
});

test("fractional positions need 100 readers; whole numbers need none", () => {
  const out = canonicalMembers([
    e(1, "Whole With Three Readers", 3), e(1.5, "Novella At 100", 100), e(2.5, "Novella At 99", 99),
  ]);
  expect(out.map((m) => m.title)).toEqual(["Whole With Three Readers", "Novella At 100"]);
});

test("at a fractional position the most-read book is chosen before the minimum applies", () => {
  const out = canonicalMembers([e(0.5, "Chasm City part 1", 3), e(0.5, "Chasm City", 631)]);
  expect(out.map((m) => m.title)).toEqual(["Chasm City"]);
});

test("a series with no positions at all keeps every non-compilation book, unpositioned", () => {
  const out = canonicalMembers([e(null, "Jhereg", 104), e(null, "Yendi", 90), e(null, "Omnibus", 500, true)]);
  expect(out.map((m) => [m.position, m.title])).toEqual([[null, "Jhereg"], [null, "Yendi"]]);
});

test("members carry the source's id, authors and dates", () => {
  const [m] = canonicalMembers([{
    position: 4, book: { id: 77, title: "T", releaseYear: 2027, releaseDate: "2027-05-04", compilation: false, usersCount: 5, authors: ["X"] },
  }]);
  expect(m).toEqual({ externalId: "77", title: "T", authors: ["X"], position: 4, releaseDate: "2027-05-04", releaseYear: 2027 });
});

const v = (name: string, votes = 1) => ({ externalId: name, name, slug: name.toLowerCase(), votes });

test("chooseSeries: the main series beats a spin-off that shares an ISBN, even outvoted", () => {
  expect(chooseSeries("The Dresden Files", [v("The Dresden Files Graphic Novels", 3), v("The Dresden Files", 2)])?.name)
    .toBe("The Dresden Files");
});

test("chooseSeries: an umbrella series with no shared words never wins", () => {
  expect(chooseSeries("The Age of Madness", [v("First Law World", 4), v("The Age of Madness", 1)])?.name).toBe("The Age of Madness");
  expect(chooseSeries("Runaways", [
    v("Marvel's Mightiest Heroes Graphic Novel Collection", 3), v("Runaways (2003-2009) (Collected Editions)", 1),
  ])?.name).toBe("Runaways (2003-2009) (Collected Editions)");
});

test("chooseSeries: an alias with no overlap is null, and so is no votes", () => {
  expect(chooseSeries("Bioforms", [v("Dogs of War", 2)])).toBeNull();
  expect(chooseSeries("Anything", [])).toBeNull();
});

test("chooseSeries: stopwords and short words are ignored", () => {
  expect(chooseSeries("A Thursday Murder Club mystery", [v("Thursday Murder Club")])?.name).toBe("Thursday Murder Club");
  expect(chooseSeries("The Silo trilogy", [v("Silo")])?.name).toBe("Silo");
});

test.each([
  ["1525", { id: 1525 }],
  [" 1525 ", { id: 1525 }],
  ["https://hardcover.app/series/thursday-murder-club", { slug: "thursday-murder-club" }],
  ["https://www.hardcover.app/series/thursday-murder-club/", { slug: "thursday-murder-club" }],
  ["https://hardcover.app/series/thursday-murder-club?tab=books#x", { slug: "thursday-murder-club" }],
  ["hardcover.app/series/silo", { slug: "silo" }],
  ["thursday-murder-club", { slug: "thursday-murder-club" }],
])("parseHardcoverSeriesRef(%j)", (input, expected) => {
  expect(parseHardcoverSeriesRef(input)).toEqual(expected);
});

test.each(["", "0", "-5", "https://example.com/series/silo", "https://hardcover.app/books/silo", "Two Words"])(
  "parseHardcoverSeriesRef rejects %j", (input) => {
    expect(parseHardcoverSeriesRef(input)).toBeNull();
  },
);
```

- [ ] **Step 3: Run** `npx vitest run tests/series-match.test.ts` — expect FAIL (module not found).

- [ ] **Step 4: Implement** — `app/lib/series-match.ts`:

```ts
import type { SeriesMember } from "../providers/types";

/**
 * Readers a book at a fractional position (a novella, prequel or short story) needs to count as
 * part of the series. Measured 2026-10-25 across the 26 followed series: 84 fractional books, 33
 * kept — every real novel and novella — while split volumes and stray translations (0–27
 * readers) drop out. Whole-number positions have no minimum.
 */
export const FRACTIONAL_MIN_READERS = 100;

export type RawSeriesEntry = {
  position: number | null;
  book: {
    id: number | string; title: string; releaseYear: number | null; releaseDate: string | null;
    compilation: boolean; usersCount: number; authors: string[];
  };
};

export type SeriesVote = { externalId: string; name: string; slug: string; votes: number };

/**
 * One book per position: the most-read non-compilation book. A source's series lists carry
 * translations and box sets at the same position as the real book, and they have few readers.
 * In a series with positions, entries without one are dropped; a series with no positions at
 * all (Dragaera) keeps every book, unordered.
 */
export function canonicalMembers(entries: RawSeriesEntry[]): SeriesMember[] {
  const usable = entries.filter((x) => !x.book.compilation);
  let chosen: RawSeriesEntry[];
  if (!usable.some((x) => x.position != null)) {
    chosen = usable;
  } else {
    const byPosition = new Map<number, RawSeriesEntry>();
    for (const x of usable) {
      if (x.position == null) continue;
      const current = byPosition.get(x.position);
      if (!current || x.book.usersCount > current.book.usersCount) byPosition.set(x.position, x);
    }
    chosen = [...byPosition.values()].filter(
      (x) => Number.isInteger(x.position) || x.book.usersCount >= FRACTIONAL_MIN_READERS,
    );
  }
  return chosen
    .map((x) => ({
      externalId: String(x.book.id), title: x.book.title, authors: x.book.authors,
      position: x.position, releaseDate: x.book.releaseDate, releaseYear: x.book.releaseYear,
    }))
    .sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || a.title.localeCompare(b.title));
}

const STOPWORDS = new Set(["the", "series", "trilogy", "mystery", "cycle", "chronicle", "chronicles", "diaries"]);

function words(name: string): Set<string> {
  return new Set(
    name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").split(" ")
      .filter((w) => w.length > 3 && !STOPWORDS.has(w)),
  );
}

/** Jaccard overlap of the two names' significant words, 0..1. */
export function seriesSimilarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  const union = new Set([...x, ...y]).size;
  if (!union) return 0;
  return [...x].filter((w) => y.has(w)).length / union;
}

/**
 * One ISBN can sit in several series (the main one, an umbrella, a graphic-novel spin-off), so
 * pick by similarity to the name the app already has, then by votes. Zero overlap is never a
 * match: an alias falls back to author search rather than risking an umbrella series.
 */
export function chooseSeries(name: string, votes: SeriesVote[]): SeriesVote | null {
  const scored = votes
    .map((vote) => ({ vote, sim: seriesSimilarity(name, vote.name) }))
    .filter((s) => s.sim > 0)
    .sort((a, b) => b.sim - a.sim || b.vote.votes - a.vote.votes);
  return scored[0]?.vote ?? null;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A pasted series reference: a positive id, a hardcover.app/series/<slug> URL, or a bare slug. */
export function parseHardcoverSeriesRef(input: string): { id: number } | { slug: string } | null {
  const s = input.trim();
  if (/^\d+$/.test(s)) {
    const id = Number(s);
    return id > 0 ? { id } : null;
  }
  const asUrl = /^(www\.)?hardcover\.app\//i.test(s) ? `https://${s}` : s;
  let url: URL | null = null;
  try {
    url = new URL(asUrl);
  } catch {
    // not a URL; maybe a bare slug
  }
  if (url) {
    if (!/^(www\.)?hardcover\.app$/i.test(url.hostname)) return null;
    const m = url.pathname.match(/^\/series\/([^/]+)\/?$/);
    return m && SLUG.test(m[1]) ? { slug: m[1] } : null;
  }
  return SLUG.test(s) ? { slug: s } : null;
}
```

- [ ] **Step 5: Run** `npx vitest run tests/series-match.test.ts` → PASS; `npm run typecheck` → exit 0.

- [ ] **Step 6: Commit** `git add app/lib/series-match.ts app/providers/types.ts tests/series-match.test.ts && git commit -m "feat: canonical series members and series choice for Hardcover"`

---

### Task 2: POST support, auth errors, config

**Files:**
- Modify: `app/providers/http.server.ts`
- Modify: `app/lib/config.server.ts` (append), `app/providers/outage.ts` (LABELS)
- Test: `tests/provider-http.test.ts` (append), `tests/config.test.ts` (append + afterEach)

**Interfaces:**
- Produces: `ProviderAuthError extends ProviderUnavailableError`; `cachedPostJson(db, provider, url, body, opts?: { ttlSeconds?, minIntervalMs?, retryDelaysMs?, timeoutMs?, cooldownLadderMs?, headers?: Record<string,string>, rejectBody?: (json: unknown) => string | null }): Promise<unknown>`; `hardcoverApiToken(): string | undefined`; LABELS `hardcover: "Hardcover"`.
- `cachedFetchJson`'s signature and behaviour are unchanged (all existing tests must pass untouched).

- [ ] **Step 1: Write the failing tests** — append to `tests/provider-http.test.ts` (the file's header comment: each test uses its own provider name):

```ts
import { cachedPostJson, ProviderAuthError } from "../app/providers/http.server";

test("POST caches by body: same body hits the cache, a different body fetches", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ data: 1 })));
  vi.stubGlobal("fetch", fetchMock);
  await cachedPostJson(db, "post-cache", "https://x/gql", { q: 1 }, { minIntervalMs: 0, headers: { authorization: "Bearer t" } });
  await cachedPostJson(db, "post-cache", "https://x/gql", { q: 1 }, { minIntervalMs: 0, headers: { authorization: "Bearer t" } });
  await cachedPostJson(db, "post-cache", "https://x/gql", { q: 2 }, { minIntervalMs: 0, headers: { authorization: "Bearer t" } });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(init.method).toBe("POST");
  expect(init.body).toBe(JSON.stringify({ q: 1 }));
  expect((init.headers as Record<string, string>).authorization).toBe("Bearer t");
  // The credential never reaches the cache.
  const keys = db.$client.prepare("SELECT key FROM provider_cache").all() as { key: string }[];
  expect(keys.every((k) => !k.key.includes("Bearer"))).toBe(true);
});

test("POST 401 throws ProviderAuthError, an outage, and cools the provider down", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn().mockResolvedValue(new Response("no", { status: 401 }));
  vi.stubGlobal("fetch", fetchMock);
  const err = await cachedPostJson(db, "post-auth", "https://x/gql", { q: 1 }, { minIntervalMs: 0 }).catch((e) => e);
  expect(err).toBeInstanceOf(ProviderAuthError);
  expect(err).toBeInstanceOf(ProviderUnavailableError);
  expect(err.retryAfterMs).toBe(6 * 60 * 60 * 1000);
  await expect(cachedPostJson(db, "post-auth", "https://x/gql", { q: 2 }, { minIntervalMs: 0 }))
    .rejects.toBeInstanceOf(ProviderUnavailableError);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("POST rejectBody throws and caches nothing", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ errors: [{ message: "bad field" }] }))));
  await expect(cachedPostJson(db, "post-reject", "https://x/gql", { q: 1 }, {
    minIntervalMs: 0,
    rejectBody: (j) => ((j as { errors?: unknown[] }).errors?.length ? "bad field" : null),
  })).rejects.toThrow("bad field");
  expect(db.$client.prepare("SELECT count(*) c FROM provider_cache").get()).toMatchObject({ c: 0 });
});

test("POST retries 429 on the ladder then succeeds", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response("slow", { status: 429 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 })));
  vi.stubGlobal("fetch", fetchMock);
  const out = await cachedPostJson(db, "post-429", "https://x/gql", { q: 1 }, { minIntervalMs: 0, retryDelaysMs: [0] });
  expect(out).toEqual({ ok: 1 });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
```

(Merge the new import into the file's existing `http.server` import line rather than adding a second one.)

Append to `tests/config.test.ts`, adding `delete process.env.HARDCOVER_API_TOKEN;` to its `afterEach`:

```ts
test("hardcoverApiToken reads env and treats empty as unset", async () => {
  const { hardcoverApiToken } = await import("../app/lib/config.server");
  expect(hardcoverApiToken()).toBeUndefined();
  process.env.HARDCOVER_API_TOKEN = "";
  expect(hardcoverApiToken()).toBeUndefined();
  process.env.HARDCOVER_API_TOKEN = "tok";
  expect(hardcoverApiToken()).toBe("tok");
});
```

- [ ] **Step 2: Run** `npx vitest run tests/provider-http.test.ts tests/config.test.ts` — expect the new tests to FAIL (no export).

- [ ] **Step 3: Implement.** In `app/providers/http.server.ts`:
  - Add `import { createHash } from "node:crypto";`.
  - After `ProviderUnavailableError`, add:

```ts
/** The provider rejected our credentials (401/403). Not transient: it cools down for hours. */
export class ProviderAuthError extends ProviderUnavailableError {
  constructor(provider: string, retryAfterMs: number, message: string) {
    super(provider, retryAfterMs, message);
    this.name = "ProviderAuthError";
  }
}

const AUTH_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const USER_AGENT = "did-I-read-that (personal tracker)";

type RequestOpts = {
  ttlSeconds?: number;
  minIntervalMs?: number;
  retryDelaysMs?: number[];
  timeoutMs?: number;
  cooldownLadderMs?: number[];
};
```

  - Replace the body of `cachedFetchJson` with a shared `cachedRequestJson` and two thin wrappers. `cachedRequestJson` is the old `cachedFetchJson` body with these changes only: the cache lookup and upsert use `cacheKey` (not `url`); `fetch(requestUrl, { ...init, signal: AbortSignal.timeout(timeoutMs) })`; error messages use `logUrl` exactly where the old code used `url`; and two additions:

```ts
// inside `if (!res.ok) {`, before computing providerFault:
if (authIsOutage && (res.status === 401 || res.status === 403)) {
  await res.body?.cancel().catch(() => {});
  cooldownUntil.set(provider, Date.now() + AUTH_COOLDOWN_MS);
  throw new ProviderAuthError(provider, AUTH_COOLDOWN_MS, `${provider} rejected the credentials (${res.status})`);
}

// after `const json = await res.json();`:
const rejected = rejectBody?.(json);
if (rejected) throw new Error(`${provider}: ${rejected}`);
```

```ts
async function cachedRequestJson(
  db: Db,
  provider: string,
  cacheKey: string,
  requestUrl: string,
  init: RequestInit,
  opts: RequestOpts & { logUrl: string; authIsOutage?: boolean; rejectBody?: (json: unknown) => string | null },
): Promise<unknown> { /* the old body, adapted as described */ }

export async function cachedFetchJson(
  db: Db, provider: string, url: string, opts: RequestOpts & { fetchUrl?: string } = {},
): Promise<unknown> {
  // `fetchUrl` may carry an API key, so the cache key and error messages use `url`.
  return cachedRequestJson(db, provider, url, opts.fetchUrl ?? url, { headers: { "User-Agent": USER_AGENT } }, { ...opts, logUrl: url });
}

/**
 * POST variant for GraphQL. The cache key hashes the body, never the headers, so a credential
 * cannot land in provider_cache. 401/403 are outages (ProviderAuthError), and `rejectBody` lets
 * a caller refuse a 200 that carries errors so it is neither returned nor cached.
 */
export async function cachedPostJson(
  db: Db, provider: string, url: string, body: unknown,
  opts: RequestOpts & { headers?: Record<string, string>; rejectBody?: (json: unknown) => string | null } = {},
): Promise<unknown> {
  const payload = JSON.stringify(body);
  const cacheKey = `POST ${url} ${createHash("sha256").update(payload).digest("hex")}`;
  return cachedRequestJson(db, provider, cacheKey, url, {
    method: "POST",
    headers: { "User-Agent": USER_AGENT, "content-type": "application/json", ...opts.headers },
    body: payload,
  }, { ...opts, logUrl: url, authIsOutage: true });
}
```

  In `app/lib/config.server.ts` append:

```ts
export function hardcoverApiToken(): string | undefined {
  return process.env.HARDCOVER_API_TOKEN || undefined;
}
```

  In `app/providers/outage.ts` LABELS add `hardcover: "Hardcover",`.

- [ ] **Step 4: Run** `npx vitest run tests/provider-http.test.ts tests/config.test.ts` → all PASS (old and new); `npm run typecheck` → 0.

- [ ] **Step 5: Commit** `git commit -am "feat: cached GraphQL POST with auth-as-outage and body rejection"` (include the test files).

---

### Task 3: Migration and schema

**Files:**
- Modify: `app/db/schema.ts` (series table)
- Create: `drizzle/0011_hardcover_series.sql` + `drizzle/meta/0011_snapshot.json` + journal entry (generated)
- Test: `tests/migrations.test.ts` (append)

**Interfaces:**
- Produces: `series.hardcoverSeriesId: number|null`, `hardcoverName`, `hardcoverSlug`, `hardcoverStatus: "matched"|"manual"|"unmatched"|"unlinked"|null`, `hardcoverCheckedAt: string|null`.

- [ ] **Step 1: Failing test** — append to `tests/migrations.test.ts`:

```ts
test("0011 adds nullable Hardcover columns to series", () => {
  const db = createTestDb();
  const cols = (db.$client.prepare("PRAGMA table_info(series)").all() as { name: string; notnull: number }[]);
  const byName = new Map(cols.map((c) => [c.name, c]));
  for (const name of ["hardcover_series_id", "hardcover_name", "hardcover_slug", "hardcover_status", "hardcover_checked_at"]) {
    expect(byName.get(name), name).toBeDefined();
    expect(byName.get(name)!.notnull, name).toBe(0);
  }
  const [s] = db.insert(series).values({ name: "Fresh", mediaType: "book" }).returning().all();
  expect(s.hardcoverStatus).toBeNull();
});
```

- [ ] **Step 2: Run** `npx vitest run tests/migrations.test.ts` → FAIL.

- [ ] **Step 3: Implement.** In `app/db/schema.ts`, inside `series`'s column object after `mediaType`, add:

```ts
  hardcoverSeriesId: integer("hardcover_series_id"),
  hardcoverName: text("hardcover_name"),
  hardcoverSlug: text("hardcover_slug"),
  hardcoverStatus: text("hardcover_status", { enum: ["matched", "manual", "unmatched", "unlinked"] }),
  hardcoverCheckedAt: text("hardcover_checked_at"),
```

Run `npx drizzle-kit generate --name hardcover_series`. Confirm `drizzle/0011_hardcover_series.sql` contains exactly five `ALTER TABLE \`series\` ADD \`hardcover_…\`` statements and nothing else (no table rebuild). If drizzle-kit produces a rebuild or touches other tables, stop and report.

- [ ] **Step 4: Run** `npx vitest run tests/migrations.test.ts` → PASS; full `caffeinate -i npm test` → all pass (49 files expected after Task 1–2 additions; the count is informational); `npm run typecheck` → 0.

- [ ] **Step 5: Commit** `git add app/db/schema.ts drizzle tests/migrations.test.ts && git commit -m "feat: Hardcover match columns on series (migration 0011)"`

---

### Task 4: Hardcover provider, fixture source, registry

**Files:**
- Create: `app/providers/hardcover.server.ts`
- Modify: `app/providers/fixture.server.ts` (Canon Saga fixture + `fixtureSeriesSource`)
- Modify: `app/providers/index.server.ts` (`getSeriesSource`)
- Test: `tests/hardcover.test.ts`

**Interfaces:**
- Consumes: Task 1 types and `canonicalMembers`; Task 2 `cachedPostJson`, `ProviderAuthError`, `hardcoverApiToken`.
- Produces: `hardcoverSeriesSource(db): SeriesSource` (name `"hardcover"`); `hardcoverAuthRejected(): boolean`; `fixtureSeriesSource(): SeriesSource`; exported fixture constants `CANON_ISBN = "9780000000101"`, `CANON_SERIES_ID = "9001"`, `CANON_SLUG = "canon-saga"`; `getSeriesSource(db): SeriesSource | null`.

- [ ] **Step 1: Failing tests** — `tests/hardcover.test.ts`:

```ts
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { hardcoverAuthRejected, hardcoverSeriesSource } from "../app/providers/hardcover.server";
import { getSeriesSource } from "../app/providers/index.server";

beforeEach(() => { process.env.HARDCOVER_API_TOKEN = "test-token"; });
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.HARDCOVER_API_TOKEN;
  delete process.env.FIXTURE_PROVIDERS;
});

const ok = (data: unknown) => new Response(JSON.stringify({ data }));
const body = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);

test("listMembers maps the GraphQL shape, keeps authors only, and reduces to canonical", async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ series_by_pk: { id: 1525, name: "TMC", slug: "tmc", book_series: [
    { position: 1, book: { id: 10, title: "The Thursday Murder Club", release_year: 2020, release_date: "2020-09-03",
      compilation: false, users_count: 3384,
      contributions: [{ contribution: null, author: { name: "Richard Osman" } }] } },
    { position: 1, book: { id: 11, title: "Morderców tropimy", release_year: 2020, release_date: null, compilation: false,
      users_count: 2, contributions: [{ contribution: "Author", author: { name: "Richard Osman" } },
        { contribution: "Translator", author: { name: "Anna R" } }] } },
  ] } }));
  vi.stubGlobal("fetch", fetchMock);
  const members = await hardcoverSeriesSource(createTestDb()).listMembers("1525");
  expect(members).toEqual([{ externalId: "10", title: "The Thursday Murder Club", authors: ["Richard Osman"],
    position: 1, releaseDate: "2020-09-03", releaseYear: 2020 }]);
  const sent = body(fetchMock.mock.calls[0]);
  expect(sent.variables).toEqual({ id: 1525 });
  expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ authorization: "Bearer test-token" });
});

test("booksByIsbn queries isbn_13 or isbn_10 by length and skips unknown ISBNs", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(ok({ editions: [{ book: { id: 5, book_series: [{ series: { id: 1, name: "S", slug: "s" } }] } }] }))
    .mockResolvedValueOnce(ok({ editions: [] }));
  vi.stubGlobal("fetch", fetchMock);
  const out = await hardcoverSeriesSource(createTestDb()).booksByIsbn(["9781984880970", "0765334224"]);
  expect([...out.entries()]).toEqual([["9781984880970", { bookId: "5", series: [{ externalId: "1", name: "S", slug: "s" }] }]]);
  expect(body(fetchMock.mock.calls[0]).variables).toEqual({ w: { isbn_13: { _eq: "9781984880970" } } });
  expect(body(fetchMock.mock.calls[1]).variables).toEqual({ w: { isbn_10: { _eq: "0765334224" } } });
});

test("findSeries by slug and by id; unknown is null", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(ok({ series: [{ id: 1525, name: "TMC", slug: "tmc" }] }))
    .mockResolvedValueOnce(ok({ series_by_pk: { id: 7, name: "Silo", slug: "silo" } }))
    .mockResolvedValueOnce(ok({ series: [] }));
  vi.stubGlobal("fetch", fetchMock);
  const src = hardcoverSeriesSource(createTestDb());
  expect(await src.findSeries({ slug: "tmc" })).toEqual({ externalId: "1525", name: "TMC", slug: "tmc" });
  expect(await src.findSeries({ id: 7 })).toEqual({ externalId: "7", name: "Silo", slug: "silo" });
  expect(await src.findSeries({ slug: "nope" })).toBeNull();
});

test("a GraphQL error body throws instead of returning partial data", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ errors: [{ message: "field not found" }] }))));
  await expect(hardcoverSeriesSource(createTestDb()).listMembers("99")).rejects.toThrow("field not found");
});

test("a 401 sets the auth-rejected flag and a success clears it", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("no", { status: 401 })));
  await expect(hardcoverSeriesSource(createTestDb()).listMembers("98")).rejects.toThrow();
  expect(hardcoverAuthRejected()).toBe(true);
});

test("getSeriesSource: null without a token, fixture under FIXTURE_PROVIDERS, else hardcover", () => {
  const db = createTestDb();
  delete process.env.HARDCOVER_API_TOKEN;
  expect(getSeriesSource(db)).toBeNull();
  process.env.FIXTURE_PROVIDERS = "1";
  expect(getSeriesSource(db)?.name).toBe("fixture");
  delete process.env.FIXTURE_PROVIDERS;
  process.env.HARDCOVER_API_TOKEN = "t";
  expect(getSeriesSource(db)?.name).toBe("hardcover");
});
```

Notes on module state and timing:
- `http.server.ts` keeps cooldowns per provider name at module level, so after the 401 test every later `"hardcover"` call in this file is cooling down for six hours. Keep the 401 test **last among the tests that fetch** (the order above does). vitest isolates modules per test file, so other files are unaffected.
- These tests pay the real 1.1s throttle between calls (it is a module constant). Give every test that fetches a `15_000` ms timeout as the third argument to `test(...)`.

- [ ] **Step 2: Run** `npx vitest run tests/hardcover.test.ts` → FAIL.

- [ ] **Step 3: Implement** — `app/providers/hardcover.server.ts`:

```ts
import type { Db } from "../db/client.server";
import { hardcoverApiToken } from "../lib/config.server";
import { canonicalMembers } from "../lib/series-match";
import { cachedPostJson, ProviderAuthError } from "./http.server";
import type { IsbnBook, SeriesMatch, SeriesSource } from "./types";

const ENDPOINT = "https://api.hardcover.app/v1/graphql";
const PROVIDER = "hardcover";
// Documented limit: 60 requests/minute (burst 10, 5,000/day).
const MIN_INTERVAL_MS = 1100;
const DAY_S = 24 * 60 * 60;

let authRejectedAt: number | null = null;

/** True after Hardcover rejected the token (401/403) until a request succeeds. In-memory, like the cooldowns. */
export function hardcoverAuthRejected(): boolean {
  return authRejectedAt !== null;
}

const BOOK_BY_ISBN = `query ($w: editions_bool_exp!) { editions(where: $w, limit: 1) {
  book { id book_series { series { id name slug } } } } }`;
const SERIES_MEMBERS = `query ($id: Int!) { series_by_pk(id: $id) { id book_series {
  position book { id title release_year release_date compilation users_count
    contributions { contribution author { name } } } } } }`;
const SERIES_BY_SLUG = `query ($slug: String!) { series(where: { slug: { _eq: $slug } }, limit: 1) { id name slug } }`;
const SERIES_BY_ID = `query ($id: Int!) { series_by_pk(id: $id) { id name slug } }`;

type GqlSeries = { id: number; name: string; slug: string };
const toMatch = (s: GqlSeries): SeriesMatch => ({ externalId: String(s.id), name: s.name, slug: s.slug });

async function gql<T>(db: Db, query: string, variables: Record<string, unknown>, ttlSeconds: number): Promise<T> {
  const token = hardcoverApiToken();
  if (!token) throw new Error("HARDCOVER_API_TOKEN is not set");
  const authorization = /^bearer /i.test(token) ? token : `Bearer ${token}`;
  try {
    const json = await cachedPostJson(db, PROVIDER, ENDPOINT, { query, variables }, {
      headers: { authorization },
      minIntervalMs: MIN_INTERVAL_MS,
      ttlSeconds,
      rejectBody: (j) => {
        const errors = (j as { errors?: { message?: string }[] }).errors;
        return errors?.length ? errors.map((e) => e.message ?? "unknown error").join("; ") : null;
      },
    }) as { data: T };
    authRejectedAt = null;
    return json.data;
  } catch (e) {
    if (e instanceof ProviderAuthError) authRejectedAt = Date.now();
    throw e;
  }
}

export function hardcoverSeriesSource(db: Db): SeriesSource {
  return {
    name: PROVIDER,

    async booksByIsbn(isbns) {
      const out = new Map<string, IsbnBook>();
      for (const isbn of isbns) {
        const w = isbn.length === 13 ? { isbn_13: { _eq: isbn } } : { isbn_10: { _eq: isbn } };
        // An ISBN's book never changes, and slice 2 re-reads these to find duplicates: 30 days.
        const data = await gql<{ editions: { book: { id: number; book_series: { series: GqlSeries }[] } | null }[] }>(
          db, BOOK_BY_ISBN, { w }, 30 * DAY_S);
        const book = data.editions[0]?.book;
        if (book) out.set(isbn, { bookId: String(book.id), series: book.book_series.map((b) => toMatch(b.series)) });
      }
      return out;
    },

    async listMembers(seriesId) {
      const data = await gql<{ series_by_pk: { book_series: {
        position: number | null;
        book: { id: number; title: string; release_year: number | null; release_date: string | null;
          compilation: boolean | null; users_count: number | null;
          contributions: { contribution: string | null; author: { name: string } | null }[] };
      }[] } | null }>(db, SERIES_MEMBERS, { id: Number(seriesId) }, DAY_S);
      if (!data.series_by_pk) return [];
      return canonicalMembers(data.series_by_pk.book_series.map((bs) => ({
        position: bs.position,
        book: {
          id: bs.book.id, title: bs.book.title, releaseYear: bs.book.release_year, releaseDate: bs.book.release_date,
          compilation: !!bs.book.compilation, usersCount: bs.book.users_count ?? 0,
          // contributions also lists translators and illustrators; only authors identify the book.
          authors: bs.book.contributions
            .filter((c) => c.contribution == null || c.contribution === "Author")
            .map((c) => c.author?.name).filter((n): n is string => !!n),
        },
      })));
    },

    async findSeries(ref) {
      if ("id" in ref) {
        const data = await gql<{ series_by_pk: GqlSeries | null }>(db, SERIES_BY_ID, { id: ref.id }, DAY_S);
        return data.series_by_pk ? toMatch(data.series_by_pk) : null;
      }
      const data = await gql<{ series: GqlSeries[] }>(db, SERIES_BY_SLUG, { slug: ref.slug }, DAY_S);
      return data.series[0] ? toMatch(data.series[0]) : null;
    },
  };
}
```

In `app/providers/fixture.server.ts`, add (and extend `fixtureProvider`):

```ts
import type { MetadataProvider, SeriesMember, SeriesSource, WorkCandidate } from "./types";

// Reserved for e2e/hardcover.spec.ts: the only series the fixture series source knows. Book 1 is
// imported by the spec; books 2-4 must then arrive from the series source, not author search.
export const CANON_ISBN = "9780000000101";
export const CANON_SERIES_ID = "9001";
export const CANON_SLUG = "canon-saga";
const canonBookOne: WorkCandidate = {
  provider: "fixture", externalId: "F-CN1", title: "Canon Dawn", authors: ["Canon Testauthor"],
  isbns: [CANON_ISBN], seriesName: "Canon Saga", seriesPosition: 1,
};
const canonMembers: SeriesMember[] = ["Canon Dawn", "Canon Rising", "Canon Fall", "Canon End"].map((title, i) => ({
  externalId: `HC-CANON-${i + 1}`, title, authors: ["Canon Testauthor"], position: i + 1,
  releaseDate: null, releaseYear: 2020 + i,
}));
const canonMatch = { externalId: CANON_SERIES_ID, name: "Canon Saga", slug: CANON_SLUG };

export function fixtureSeriesSource(): SeriesSource {
  return {
    name: "fixture",
    async booksByIsbn(isbns) {
      return new Map(isbns.filter((i) => i === CANON_ISBN)
        .map((i) => [i, { bookId: "HC-CANON-1", series: [canonMatch] }]));
    },
    async listMembers(seriesId) {
      return seriesId === CANON_SERIES_ID ? canonMembers : [];
    },
    async findSeries(ref) {
      return ("id" in ref ? String(ref.id) === CANON_SERIES_ID : ref.slug === CANON_SLUG) ? canonMatch : null;
    },
  };
}
```

and in `fixtureProvider().searchWorks`, before the final `return []`, add `if (author === "Canon Testauthor" || title?.toLowerCase() === "canon dawn") return [canonBookOne];`; in `lookupByIsbn`, return `canonBookOne` for `CANON_ISBN` (keep the incrementalists case).

In `app/providers/index.server.ts`:

```ts
import { hardcoverApiToken } from "../lib/config.server";
import { fixtureSeriesSource } from "./fixture.server";
import { hardcoverSeriesSource } from "./hardcover.server";
import type { SeriesSource } from "./types";

/** The series-membership source, or null when none is configured (then series follows use author search). */
export function getSeriesSource(db: Db): SeriesSource | null {
  if (process.env.FIXTURE_PROVIDERS === "1") return fixtureSeriesSource();
  if (!hardcoverApiToken()) return null;
  return hardcoverSeriesSource(db);
}
```

(merge imports with the existing ones in that file).

- [ ] **Step 4: Run** `npx vitest run tests/hardcover.test.ts` → PASS; `npm run typecheck` → 0; full `caffeinate -i npm test` → all pass (existing fixture-based tests must be unaffected by the Canon additions).

- [ ] **Step 5: Commit** `git add app/providers tests/hardcover.test.ts && git commit -m "feat: Hardcover series source, fixture series source, registry"`

---

### Task 5: Linking and resolution

**Files:**
- Create: `app/lib/hardcover-link.server.ts`
- Test: `tests/hardcover-link.test.ts`

**Interfaces:**
- Consumes: `SeriesSource`, `chooseSeries`, `parseHardcoverSeriesRef`, schema columns, `ProviderAuthError`/`ProviderUnavailableError`.
- Produces:
  - `linkSeriesWorks(db, source, seriesId): Promise<void>` — links works in the series that have no `hardcover` link.
  - `resolveSeries(db, source, seriesId): Promise<void>` — no-op for `manual`/`unlinked`.
  - `setSeriesManually(db, source, seriesId, input): Promise<{ error: string | null }>`.
  - `unlinkSeries(db, seriesId): void`; `clearSeriesMatch(db, seriesId): void`.
  - `hardcoverErrorMessage(e: unknown): string`.
  - `hardcoverBookIdsInLibrary(db): Set<string>` — every `hardcover` work link's value.
  - `UNMATCHED_RETRY_MS = 30 days`.

- [ ] **Step 1: Failing tests** — `tests/hardcover-link.test.ts`:

```ts
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import {
  clearSeriesMatch, hardcoverBookIdsInLibrary, hardcoverErrorMessage, linkSeriesWorks, resolveSeries,
  setSeriesManually, unlinkSeries,
} from "../app/lib/hardcover-link.server";
import { ProviderAuthError, ProviderUnavailableError } from "../app/providers/http.server";
import type { IsbnBook, SeriesMatch, SeriesSource } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;

function stubSource(books: Record<string, IsbnBook>, known: SeriesMatch[] = []) {
  const isbnCalls: string[] = [];
  const source: SeriesSource = {
    name: "stub",
    async booksByIsbn(isbns) {
      isbnCalls.push(...isbns);
      return new Map(isbns.filter((i) => books[i]).map((i) => [i, books[i]]));
    },
    async listMembers() { return []; },
    async findSeries(ref) {
      return known.find((s) => ("id" in ref ? s.externalId === String(ref.id) : s.slug === ref.slug)) ?? null;
    },
  };
  return { source, isbnCalls };
}

function seed(db: Db, name: string, books: { title: string; isbn: string; pos: number }[]) {
  for (const b of books) {
    ingestCandidate(db, { provider: "t", externalId: b.title, title: b.title, authors: ["A"], isbns: [b.isbn],
      seriesName: name, seriesPosition: b.pos });
  }
  return db.select().from(series).all().find((s) => s.name === name)!.id;
}
const row = (db: Db, id: number) => db.select().from(series).where(eq(series.id, id)).get()!;
const dresden = { externalId: "990", name: "The Dresden Files", slug: "dresden" };
const graphic = { externalId: "17", name: "The Dresden Files Graphic Novels", slug: "dresden-gn" };

test("resolveSeries links works by ISBN and picks the series by name", async () => {
  const db = createTestDb();
  const id = seed(db, "The Dresden Files", [
    { title: "Storm Front", isbn: "9780451457813", pos: 1 }, { title: "Fool Moon", isbn: "9780451458124", pos: 2 },
  ]);
  const { source } = stubSource({
    "9780451457813": { bookId: "B1", series: [dresden, graphic] },
    "9780451458124": { bookId: "B2", series: [dresden] },
  });
  await resolveSeries(db, source, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "matched", hardcoverSeriesId: 990, hardcoverName: "The Dresden Files", hardcoverSlug: "dresden" });
  expect(row(db, id).hardcoverCheckedAt).not.toBeNull();
  expect(hardcoverBookIdsInLibrary(db)).toEqual(new Set(["B1", "B2"]));
});

test("resolveSeries with no overlapping name is unmatched", async () => {
  const db = createTestDb();
  const id = seed(db, "Bioforms", [{ title: "Dogs of War", isbn: "9781788543385", pos: 1 }]);
  const { source } = stubSource({ "9781788543385": { bookId: "B9", series: [{ externalId: "5", name: "Dogs of War", slug: "dow" }] } });
  await resolveSeries(db, source, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "unmatched", hardcoverSeriesId: null });
});

test("resolveSeries never overwrites manual or unlinked", async () => {
  const db = createTestDb();
  const id = seed(db, "The Dresden Files", [{ title: "Storm Front", isbn: "9780451457813", pos: 1 }]);
  const { source, isbnCalls } = stubSource({ "9780451457813": { bookId: "B1", series: [dresden] } });
  unlinkSeries(db, id);
  await resolveSeries(db, source, id);
  expect(row(db, id).hardcoverStatus).toBe("unlinked");
  expect(isbnCalls).toEqual([]);
});

test("linkSeriesWorks only looks up works that are not linked yet", async () => {
  const db = createTestDb();
  const id = seed(db, "The Dresden Files", [{ title: "Storm Front", isbn: "9780451457813", pos: 1 }]);
  const { source, isbnCalls } = stubSource({ "9780451457813": { bookId: "B1", series: [dresden] } });
  await linkSeriesWorks(db, source, id);
  await linkSeriesWorks(db, source, id);
  expect(isbnCalls).toEqual(["9780451457813"]);
});

test("two library works on the same Hardcover book: the second link is a no-op", async () => {
  const db = createTestDb();
  const id = seed(db, "Criminal", [
    { title: "Criminal Vol. 1", isbn: "9781582406640", pos: 1 }, { title: "Criminal Volume 1", isbn: "9781632155719", pos: 1 },
  ]);
  const crim = { externalId: "3", name: "Criminal", slug: "criminal" };
  const { source } = stubSource({
    "9781582406640": { bookId: "B1", series: [crim] }, "9781632155719": { bookId: "B1", series: [crim] },
  });
  await resolveSeries(db, source, id);
  const links = db.select().from(externalId).where(eq(externalId.provider, "hardcover")).all();
  expect(links).toHaveLength(1);
});

test("setSeriesManually accepts a URL, sets manual, and links works", async () => {
  const db = createTestDb();
  const id = seed(db, "Bioforms", [{ title: "Dogs of War", isbn: "9781788543385", pos: 1 }]);
  const dow = { externalId: "5", name: "Dogs of War", slug: "dogs-of-war" };
  const { source } = stubSource({ "9781788543385": { bookId: "B9", series: [dow] } }, [dow]);
  expect(await setSeriesManually(db, source, id, "https://hardcover.app/series/dogs-of-war")).toEqual({ error: null });
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "manual", hardcoverSeriesId: 5, hardcoverName: "Dogs of War" });
  expect(hardcoverBookIdsInLibrary(db)).toEqual(new Set(["B9"]));
});

test("setSeriesManually reports bad input and unknown series without changing anything", async () => {
  const db = createTestDb();
  const id = seed(db, "X Series", [{ title: "X", isbn: "9780000000002", pos: 1 }]);
  const { source } = stubSource({}, []);
  expect((await setSeriesManually(db, source, id, "https://example.com/x")).error).toMatch(/URL or id/);
  expect((await setSeriesManually(db, source, id, "12345")).error).toMatch(/No Hardcover series/);
  expect(row(db, id).hardcoverStatus).toBeNull();
});

test("clearSeriesMatch resets every column; unlinkSeries clears the match but remembers the choice", () => {
  const db = createTestDb();
  const id = seed(db, "S", [{ title: "S1", isbn: "9780000000003", pos: 1 }]);
  db.update(series).set({ hardcoverSeriesId: 1, hardcoverName: "S", hardcoverSlug: "s", hardcoverStatus: "matched",
    hardcoverCheckedAt: "2026-01-01" }).where(eq(series.id, id)).run();
  unlinkSeries(db, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: "unlinked", hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null });
  clearSeriesMatch(db, id);
  expect(row(db, id)).toMatchObject({ hardcoverStatus: null, hardcoverCheckedAt: null });
});

test("hardcoverErrorMessage distinguishes auth, outage and other failures", () => {
  expect(hardcoverErrorMessage(new ProviderAuthError("hardcover", 1, "x"))).toMatch(/rejected the API token/);
  expect(hardcoverErrorMessage(new ProviderUnavailableError("hardcover", 1, "x"))).toMatch(/unavailable/);
  expect(hardcoverErrorMessage(new Error("x"))).toMatch(/failed/);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/hardcover-link.test.ts` → FAIL.

- [ ] **Step 3: Implement** — `app/lib/hardcover-link.server.ts`:

```ts
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { externalId, series } from "../db/schema";
import { ProviderAuthError, ProviderUnavailableError } from "../providers/http.server";
import type { SeriesSource } from "../providers/types";
import { chooseSeries, parseHardcoverSeriesRef, type SeriesVote } from "./series-match";

const PROVIDER = "hardcover";
export const UNMATCHED_RETRY_MS = 30 * 24 * 60 * 60 * 1000;

type WorkIsbn = { workId: number; isbn: string };

/** Each work in the series with its first ISBN; optionally only works with no Hardcover link yet. */
function seriesWorkIsbns(db: Db, seriesId: number, onlyUnlinked: boolean): WorkIsbn[] {
  return (db.$client.prepare(
    `SELECT sw.work_id workId,
            (SELECT COALESCE(e.isbn_13, e.isbn_10) FROM edition e
             WHERE e.work_id = sw.work_id AND COALESCE(e.isbn_13, e.isbn_10) IS NOT NULL
             ORDER BY e.id LIMIT 1) isbn
     FROM series_work sw
     WHERE sw.series_id = ?
       AND (? = 0 OR NOT EXISTS (SELECT 1 FROM external_id x
            WHERE x.entity_type = 'work' AND x.entity_id = sw.work_id AND x.provider = '${PROVIDER}'))
     ORDER BY sw.position IS NULL, sw.position, sw.work_id`,
  ).all(seriesId, onlyUnlinked ? 1 : 0) as { workId: number; isbn: string | null }[])
    .filter((r): r is WorkIsbn => !!r.isbn);
}

/**
 * Looks the works up, links each to its Hardcover book, and returns every series those books
 * belong to as votes. The unique index on (provider, value, entity_type) lets one Hardcover book
 * link to only one work, so a duplicate's link is a no-op — slice 2 finds duplicates from the
 * cached lookups instead.
 */
async function lookUpAndLink(db: Db, source: SeriesSource, rows: WorkIsbn[]): Promise<SeriesVote[]> {
  if (!rows.length) return [];
  const found = await source.booksByIsbn(rows.map((r) => r.isbn));
  const votes = new Map<string, SeriesVote>();
  for (const r of rows) {
    const hit = found.get(r.isbn);
    if (!hit) continue;
    db.insert(externalId).values({ entityType: "work", entityId: r.workId, provider: PROVIDER, value: hit.bookId })
      .onConflictDoNothing().run();
    for (const s of hit.series) {
      const v = votes.get(s.externalId) ?? { ...s, votes: 0 };
      v.votes++;
      votes.set(s.externalId, v);
    }
  }
  return [...votes.values()];
}

export async function linkSeriesWorks(db: Db, source: SeriesSource, seriesId: number): Promise<void> {
  await lookUpAndLink(db, source, seriesWorkIsbns(db, seriesId, true));
}

function getSeries(db: Db, seriesId: number) {
  const s = db.select().from(series).where(eq(series.id, seriesId)).get();
  if (!s) throw new Error("series not found");
  return s;
}

/** Matches the series automatically. Leaves a user's choice (manual or unlinked) alone. */
export async function resolveSeries(db: Db, source: SeriesSource, seriesId: number): Promise<void> {
  const s = getSeries(db, seriesId);
  if (s.hardcoverStatus === "manual" || s.hardcoverStatus === "unlinked") return;
  // All works, not only unlinked ones: a re-match after "Match now" needs their votes too. The
  // lookups are cached for 30 days, so repeating them is free.
  const votes = await lookUpAndLink(db, source, seriesWorkIsbns(db, seriesId, false));
  const choice = chooseSeries(s.name, votes);
  const checkedAt = new Date().toISOString();
  db.update(series).set(choice
    ? { hardcoverSeriesId: Number(choice.externalId), hardcoverName: choice.name, hardcoverSlug: choice.slug,
        hardcoverStatus: "matched", hardcoverCheckedAt: checkedAt }
    : { hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null,
        hardcoverStatus: "unmatched", hardcoverCheckedAt: checkedAt })
    .where(eq(series.id, seriesId)).run();
}

export async function setSeriesManually(
  db: Db, source: SeriesSource, seriesId: number, input: string,
): Promise<{ error: string | null }> {
  getSeries(db, seriesId);
  const ref = parseHardcoverSeriesRef(input);
  if (!ref) return { error: "That isn't a Hardcover series URL or id." };
  let match;
  try {
    match = await source.findSeries(ref);
  } catch (e) {
    return { error: hardcoverErrorMessage(e) };
  }
  if (!match) return { error: "No Hardcover series found for that URL or id." };
  db.update(series).set({
    hardcoverSeriesId: Number(match.externalId), hardcoverName: match.name, hardcoverSlug: match.slug,
    hardcoverStatus: "manual", hardcoverCheckedAt: new Date().toISOString(),
  }).where(eq(series.id, seriesId)).run();
  try {
    await linkSeriesWorks(db, source, seriesId);
  } catch (e) {
    // The match is saved; linking catches up on the next check.
    console.error("linking works after a manual match failed:", e);
  }
  return { error: null };
}

export function unlinkSeries(db: Db, seriesId: number): void {
  db.update(series).set({ hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null, hardcoverStatus: "unlinked" })
    .where(eq(series.id, seriesId)).run();
}

export function clearSeriesMatch(db: Db, seriesId: number): void {
  db.update(series).set({ hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null,
    hardcoverStatus: null, hardcoverCheckedAt: null }).where(eq(series.id, seriesId)).run();
}

/** Every Hardcover book id linked to some library work. */
export function hardcoverBookIdsInLibrary(db: Db): Set<string> {
  return new Set(db.select({ v: externalId.value }).from(externalId)
    .where(and(eq(externalId.provider, PROVIDER), eq(externalId.entityType, "work"))).all().map((r) => r.v));
}

export function hardcoverErrorMessage(e: unknown): string {
  if (e instanceof ProviderAuthError) return "Hardcover rejected the API token — check HARDCOVER_API_TOKEN.";
  if (e instanceof ProviderUnavailableError) return "Hardcover is unavailable right now. Try again later.";
  return "Matching on Hardcover failed.";
}
```

- [ ] **Step 4: Run** `npx vitest run tests/hardcover-link.test.ts` → PASS; `npm run typecheck` → 0.

- [ ] **Step 5: Commit** `git add app/lib/hardcover-link.server.ts tests/hardcover-link.test.ts && git commit -m "feat: link series works to Hardcover books and resolve series matches"`

---

### Task 6: Hardcover branch in the release check

**Files:**
- Modify: `app/lib/releases.server.ts`
- Modify: `app/routes/_app.releases.tsx:89`, `app/routes/_app.follows.tsx:27`, `app/routes/_app._index.tsx:30`, `app/routes/_app.series_.$id.tsx:154` (pass `getSeriesSource(db)`)
- Test: `tests/releases-hardcover.test.ts` (new file — keeps `tests/releases.test.ts` untouched)

**Interfaces:**
- Consumes: Task 5 functions; `SeriesSource`, `SeriesMember`.
- Produces: `runReleaseCheck(db, providers, opts?: { onlyStale?: boolean; seriesSource?: SeriesSource | null })`; `checkSeriesNow(db, seriesId, providers, seriesSource?: SeriesSource | null)`; `maybeStartBackgroundReleaseCheck(db, providers, seriesSource?: SeriesSource | null)`. All new parameters default to `null` (existing behaviour).

- [ ] **Step 1: Failing tests** — `tests/releases-hardcover.test.ts`:

```ts
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, release, series, seriesWork } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";
import { unlinkSeries } from "../app/lib/hardcover-link.server";
import { addReleaseToLibrary, checkSeriesNow, runReleaseCheck } from "../app/lib/releases.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
import type { MetadataProvider, SeriesMember, SeriesSource, WorkCandidate } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;
const SERIES = { externalId: "77", name: "Canon Saga", slug: "canon-saga" };
const member = (pos: number | null, title: string, year = 2001): SeriesMember =>
  ({ externalId: `HB${pos ?? title}`, title, authors: ["Canon Author"], position: pos, releaseDate: null, releaseYear: year });

function source(members: SeriesMember[], books: Record<string, string> = {}, opts: { throws?: Error } = {}) {
  const calls = { isbn: 0, members: 0 };
  const s: SeriesSource = {
    name: "stub",
    async booksByIsbn(isbns) {
      calls.isbn++;
      if (opts.throws) throw opts.throws;
      return new Map(isbns.filter((i) => books[i]).map((i) => [i, { bookId: books[i], series: [SERIES] }]));
    },
    async listMembers() { calls.members++; if (opts.throws) throw opts.throws; return members; },
    async findSeries() { return null; },
  };
  return { s, calls };
}

const authorSearch = (results: WorkCandidate[]): MetadataProvider =>
  ({ name: "stub", async searchWorks() { return results; }, async lookupByIsbn() { return null; } });

function seed(db: Db, books: { title: string; isbn: string; pos: number | null }[]) {
  for (const b of books) {
    const { workId } = ingestCandidate(db, { provider: "t", externalId: b.title, title: b.title, authors: ["Canon Author"],
      isbns: [b.isbn], seriesName: "Canon Saga", seriesPosition: b.pos ?? undefined });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const id = db.select().from(series).all().find((x) => x.name === "Canon Saga")!.id;
  setSeriesFollowStatus(db, id, "active");
  return id;
}
const titles = (db: Db) => db.select().from(release).all().map((r) => r.title).sort();

test("a matched series inserts exactly the missing canonical books, with no recency floor", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One"), member(2, "Canon Two", 1999), member(3, "Canon Three")], { "9780000000011": "HB1" });
  const stats = await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(stats.found).toBe(2);
  expect(titles(db)).toEqual(["Canon Three", "Canon Two"]);
  const r = db.select().from(release).all().find((x) => x.title === "Canon Two")!;
  expect(r).toMatchObject({ provider: "hardcover", providerRef: "HB2", origin: "sweep", state: "new", publicationDate: "1999" });
  expect(JSON.parse(r.rawData!)).toMatchObject({ provider: "hardcover", externalId: "HB2", seriesPosition: 2 });
});

test("author search is not consulted for a matched series", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One")], { "9780000000011": "HB1" });
  const noise: WorkCandidate = { provider: "stub", externalId: "N", title: "Unrelated Novel", authors: ["Canon Author"],
    isbns: [], firstPublicationYear: new Date().getFullYear() };
  await runReleaseCheck(db, [authorSearch([noise])], { seriesSource: s });
  expect(titles(db)).toEqual([]);
});

test("owned by identity even when the library title differs", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon Vol. 2 Deluxe", isbn: "9780000000022", pos: null }]);
  const { s } = source([member(2, "Canon Two")], { "9780000000022": "HB2" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual([]);
});

test("owned by position only through a work with no Hardcover link", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon Volume Three", isbn: "9780000000033", pos: 3 }]); // ISBN unknown to the source
  const { s } = source([member(3, "Canon Three: The Fall")], {});
  // Unknown ISBN means no votes: force the match as if set manually.
  const id = db.select().from(series).all()[0].id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 77, hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga" })
    .where(eq(series.id, id)).run();
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual([]);
});

test("a mis-positioned book linked to #4 does not hide a missing #5", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon Four", isbn: "9780000000044", pos: 5 }]);
  const { s } = source([member(4, "Canon Four"), member(5, "Canon Five")], { "9780000000044": "HB4" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual(["Canon Five"]);
});

test("a dismissed release stays dismissed across checks", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One"), member(2, "Canon Two")], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  db.update(release).set({ state: "dismissed" }).run();
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(db.select().from(release).all().map((r) => r.state)).toEqual(["dismissed"]);
});

test("resolves once, then reuses the stored match", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s, calls } = source([member(1, "Canon One")], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(calls.isbn).toBe(1); // second check: every work already linked, so no lookups
  expect(calls.members).toBe(2);
});

test("unmatched retries only after 30 days; unlinked never calls the source", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s, calls } = source([], {});
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(db.select().from(series).get()!.hardcoverStatus).toBe("unmatched");
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(calls.isbn).toBe(1);
  db.update(series).set({ hardcoverCheckedAt: new Date(Date.now() - 31 * 864e5).toISOString() }).run();
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(calls.isbn).toBe(2);
  unlinkSeries(db, id);
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(calls.isbn).toBe(2);
});

test("a failing source falls back to author search and reports the outage", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([], {}, { throws: new ProviderUnavailableError("hardcover", 30_000, "down") });
  const recent: WorkCandidate = { provider: "stub", externalId: "R", title: "Canon Two", authors: ["Canon Author"],
    isbns: [], firstPublicationYear: new Date().getFullYear() };
  const result = await checkSeriesNow(db, id, [authorSearch([recent])], s);
  expect(result.unavailable).toEqual([{ provider: "hardcover", retryAfterMs: 30_000 }]);
  expect(titles(db)).toEqual(["Canon Two"]);
});

test("adding a Hardcover release links the new work by identity", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One"), member(2, "Canon Two")], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  const r = db.select().from(release).get()!;
  const workId = addReleaseToLibrary(db, r.id, { status: "want_to_read", linkSeries: true });
  expect(db.select().from(externalId).all().some((x) => x.provider === "hardcover" && x.value === "HB2" && x.entityId === workId)).toBe(true);
  const sw = db.select().from(seriesWork).all().find((x) => x.workId === workId)!;
  expect(sw.position).toBe(2);
});

test("checkSeriesNow uses the Hardcover path as a backlist pass", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One"), member(2, "Canon Two")], { "9780000000011": "HB1" });
  await checkSeriesNow(db, id, [authorSearch([])], s);
  expect(db.select().from(release).get()).toMatchObject({ title: "Canon Two", origin: "backlist", state: "seen" });
  expect(getSeriesFollow(db, id)?.lastCheckedAt).not.toBeNull();
});
```

- [ ] **Step 2: Run** `npx vitest run tests/releases-hardcover.test.ts` → FAIL.

- [ ] **Step 3: Implement** in `app/lib/releases.server.ts`:
  - Imports: add `SeriesMember, SeriesSource` to the providers/types import; add `import { hardcoverBookIdsInLibrary, linkSeriesWorks, resolveSeries, UNMATCHED_RETRY_MS } from "./hardcover-link.server";`.
  - Add, above `checkFollow`:

```ts
/** Positions in the series held by a work with no Hardcover link — the only works allowed to
 *  claim a position by position alone. A linked work is identified by its link instead, so a
 *  mis-positioned linked book cannot make a missing book look owned. */
function unlinkedPositions(db: Db, seriesId: number): Set<number> {
  return new Set((db.$client.prepare(
    `SELECT sw.position p FROM series_work sw
     WHERE sw.series_id = ? AND sw.position IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM external_id x
         WHERE x.entity_type = 'work' AND x.entity_id = sw.work_id AND x.provider = 'hardcover')`,
  ).all(seriesId) as { p: number }[]).map((r) => r.p));
}

/**
 * The series-source path for a series follow. Returns how many releases it inserted, or null
 * when the series is not matched (the caller then uses author search). Throws on source errors;
 * the caller records them and falls back.
 */
async function checkViaSeriesSource(
  db: Db, f: { id: number }, seriesId: number, source: SeriesSource,
  opts: { backlist?: boolean; initialState?: "new" | "seen" },
): Promise<number | null> {
  const read = () => db.select().from(series).where(eq(series.id, seriesId)).get()!;
  const before = read();
  const retryUnmatched = before.hardcoverStatus === "unmatched" &&
    (!before.hardcoverCheckedAt || Date.now() - Date.parse(before.hardcoverCheckedAt) > UNMATCHED_RETRY_MS);
  if (before.hardcoverStatus == null || retryUnmatched) await resolveSeries(db, source, seriesId);
  else if (before.hardcoverStatus === "matched" || before.hardcoverStatus === "manual") await linkSeriesWorks(db, source, seriesId);
  const s = read();
  if ((s.hardcoverStatus !== "matched" && s.hardcoverStatus !== "manual") || s.hardcoverSeriesId == null) return null;

  const members: SeriesMember[] = await source.listMembers(String(s.hardcoverSeriesId));
  const linkedBooks = hardcoverBookIdsInLibrary(db);
  const claimedPositions = unlinkedPositions(db, seriesId);
  let found = 0;
  for (const m of members) {
    // Owned, in order: identity, title, position (unlinked works only); an existing release row
    // for this follow (including a dismissed one) is the onConflictDoNothing below.
    if (linkedBooks.has(m.externalId)) continue;
    const author = m.authors[0];
    if (findWorkByMatchKey(db, matchKey(m.title, author))) continue;
    const stripped = stripParentheticals(m.title);
    if (stripped !== m.title && findWorkByMatchKey(db, matchKey(stripped, author))) continue;
    if (m.position != null && claimedPositions.has(m.position)) continue;
    const candidate: WorkCandidate = {
      provider: "hardcover", externalId: m.externalId, title: m.title, authors: m.authors, isbns: [],
      firstPublicationYear: m.releaseYear ?? undefined, seriesName: s.name, seriesPosition: m.position ?? undefined,
    };
    // No recency floor: with real membership, every missing book is worth surfacing once.
    const res = db.insert(release).values({
      followId: f.id, title: m.title, provider: "hardcover", providerRef: m.externalId,
      matchKey: matchKey(m.title, author), origin: opts.backlist ? "backlist" : "sweep",
      publicationDate: m.releaseDate ?? (m.releaseYear ? String(m.releaseYear) : null),
      language: resolveCandidateLanguage(candidate), rawData: JSON.stringify(candidate),
      state: opts.initialState ?? "new",
    }).onConflictDoNothing().run();
    if (res.changes > 0) found++;
  }
  return found;
}
```

  - Change `checkFollow`'s signature to `(db, f, providers, opts = {}, seriesSource: SeriesSource | null = null)`. Move `const unavailable = new UnavailableProviders();` to the top of the function. In the `else` (series) branch, after the `if (!s) return …` line and before computing `authors`, add:

```ts
    if (seriesSource && s.hardcoverStatus !== "unlinked") {
      try {
        const found = await checkViaSeriesSource(db, f, s.id, seriesSource, opts);
        if (found !== null) {
          db.update(follow).set({ lastCheckedAt: new Date().toISOString() }).where(eq(follow.id, f.id)).run();
          return { found, unavailable: [] };
        }
      } catch (e) {
        // Any source failure falls back to author search for this follow, reported as an outage
        // when it is one.
        if (!unavailable.record(e)) console.error("series source failed, using author search:", e);
      }
    }
```

    and make sure the later `const unavailable = …` line is removed (it moved up).
  - `runReleaseCheck`: opts gains `seriesSource?: SeriesSource | null`; call `checkFollow(db, f, providers, {}, opts.seriesSource ?? null)`.
  - `maybeStartBackgroundReleaseCheck(db, providers, seriesSource: SeriesSource | null = null)` → `runReleaseCheck(db, providers, { onlyStale: true, seriesSource })`.
  - `checkSeriesNow(db, seriesId, providers, seriesSource: SeriesSource | null = null)` → `checkFollow(db, f, providers, { backlist: true, initialState: "seen" }, seriesSource)`.
  - Routes: import `getSeriesSource` from `../providers/index.server` and pass it: `runReleaseCheck(db, getProviders(db), { seriesSource: getSeriesSource(db) })` in `_app.releases.tsx` and `_app.follows.tsx`; `maybeStartBackgroundReleaseCheck(db, getProviders(db), getSeriesSource(db))` in `_app._index.tsx`; `checkSeriesNow(db, seriesId, getProviders(db), getSeriesSource(db))` in `_app.series_.$id.tsx`.

- [ ] **Step 4: Run** `npx vitest run tests/releases-hardcover.test.ts tests/releases.test.ts tests/routes.releases.test.ts tests/routes.series.test.ts` → PASS; `npm run typecheck` → 0; full `caffeinate -i npm test` → all pass.

- [ ] **Step 5: Commit** `git add app tests/releases-hardcover.test.ts && git commit -m "feat: series follows matched on Hardcover take releases from its member list"`

---

### Task 7: Series page controls and e2e

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` (loader, action intents, JSX)
- Test: Create `tests/routes.series-hardcover.test.ts`, Create `e2e/hardcover.spec.ts`

**Interfaces:**
- Consumes: `getSeriesSource`, `hardcoverAuthRejected`, Task 5 functions, `CANON_SLUG` (e2e uses the literal URL).
- Produces intents `hardcover_unlink`, `hardcover_match`, `hardcover_set` (field `ref`); loader fields `hardcover`, `hardcoverAuthRejected`, `hardcoverError`.

- [ ] **Step 1: Failing route tests** — create `tests/routes.series-hardcover.test.ts` (same setup as `tests/routes.series.test.ts`: the shared in-memory `getDb()` with `FIXTURE_PROVIDERS=1`, so every test uses its own series name):

```ts
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { CANON_ISBN } from "../app/providers/fixture.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

function seedSeries(name: string, isbn: string): number {
  ingestCandidate(getDb(), { provider: "t", externalId: `${name}-1`, title: `${name} One`, authors: ["A"],
    isbns: [isbn], seriesName: name, seriesPosition: 1 });
  return getDb().select().from(series).all().find((s) => s.name === name)!.id;
}

async function act(id: number, fields: Record<string, string>): Promise<Response> {
  const { action } = await import("../app/routes/_app.series_.$id");
  return (action as any)({
    request: await authedRequest(`http://x/series/${id}`, { method: "POST", body: new URLSearchParams(fields) }),
    params: { id: String(id) },
  });
}

async function load(id: number) {
  const { loader } = await import("../app/routes/_app.series_.$id");
  return (loader as any)({ request: await authedRequest(`http://x/series/${id}`), params: { id: String(id) } });
}

const row = (id: number) => getDb().select().from(series).where(eq(series.id, id)).get()!;

test("the loader exposes a fresh series' Hardcover state, and hides it with no source", async () => {
  const id = seedSeries("Loader Saga", "9780000000202");
  expect((await load(id)).hardcover).toEqual({ status: null, name: null, slug: null });
  delete process.env.FIXTURE_PROVIDERS;
  try {
    expect((await load(id)).hardcover).toBeNull();
  } finally {
    process.env.FIXTURE_PROVIDERS = "1";
  }
});

test("hardcover_set with a Hardcover URL sets the series manually", async () => {
  const id = seedSeries("Set Saga", "9780000000203");
  const res = await act(id, { intent: "hardcover_set", ref: "https://hardcover.app/series/canon-saga" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(row(id)).toMatchObject({ hardcoverStatus: "manual", hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga" });
});

test("hardcover_set with a foreign URL reports the error and changes nothing", async () => {
  const id = seedSeries("Bad Ref Saga", "9780000000204");
  const res = await act(id, { intent: "hardcover_set", ref: "https://example.com/x" });
  expect(decodeURIComponent(res.headers.get("Location")!)).toMatch(/hardcoverError=.*URL or id/);
  expect(row(id).hardcoverStatus).toBeNull();
});

test("hardcover_unlink marks the series unlinked", async () => {
  const id = seedSeries("Unlink Saga", "9780000000205");
  await act(id, { intent: "hardcover_unlink" });
  expect(row(id).hardcoverStatus).toBe("unlinked");
});

test("hardcover_match resolves by ISBN and name", async () => {
  const id = seedSeries("Canon Saga Match", CANON_ISBN);
  const res = await act(id, { intent: "hardcover_match" });
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(row(id)).toMatchObject({ hardcoverStatus: "matched", hardcoverName: "Canon Saga" });
});
```

- [ ] **Step 2: Run** `npx vitest run tests/routes.series-hardcover.test.ts` → FAIL.

- [ ] **Step 3: Implement** in `app/routes/_app.series_.$id.tsx`:
  - Imports: `getSeriesSource` (with `getProviders`), `hardcoverAuthRejected` from `../providers/hardcover.server`, and `clearSeriesMatch, hardcoverErrorMessage, resolveSeries, setSeriesManually, unlinkSeries` from `../lib/hardcover-link.server`.
  - Loader: read the series row (`db.select().from(series).where(eq(series.id, seriesId)).get()`) and add:

```ts
    hardcover: getSeriesSource(db) && row
      ? { status: row.hardcoverStatus, name: row.hardcoverName, slug: row.hardcoverSlug }
      : null,
    hardcoverAuthRejected: hardcoverAuthRejected(),
    hardcoverError: url.searchParams.get("hardcoverError"),
```

  - Action, before the final fall-through:

```ts
  if (intent === "hardcover_unlink" || intent === "hardcover_match" || intent === "hardcover_set") {
    const seriesId = Number(params.id);
    const db = getDb();
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    const source = getSeriesSource(db);
    if (!source) throw new Response("Hardcover is not configured", { status: 400 });
    const back = (error: string | null) =>
      redirect(`/series/${seriesId}${error ? `?hardcoverError=${encodeURIComponent(error)}` : ""}`);
    if (intent === "hardcover_unlink") {
      unlinkSeries(db, seriesId);
      return back(null);
    }
    if (intent === "hardcover_match") {
      clearSeriesMatch(db, seriesId);
      try {
        await resolveSeries(db, source, seriesId);
      } catch (e) {
        return back(hardcoverErrorMessage(e));
      }
      return back(null);
    }
    const { error } = await setSeriesManually(db, source, seriesId, String(form.get("ref") ?? ""));
    return back(error);
  }
```

  - JSX: directly after the closing `</div>` of the `mb-6 flex flex-wrap gap-3` controls row, add:

```tsx
      {p.hardcover ? (
        <div className="-mt-3 mb-6 flex flex-wrap items-center gap-2 text-sm text-gray-600 dark:text-gray-300">
          {p.hardcoverAuthRejected ? (
            <span>Hardcover rejected the API token — check HARDCOVER_API_TOKEN. Using author search.</span>
          ) : p.hardcover.status === "matched" || p.hardcover.status === "manual" ? (
            <>
              <span>
                Hardcover:{" "}
                <a
                  href={`https://hardcover.app/series/${p.hardcover.slug}`} target="_blank" rel="noreferrer"
                  className="font-medium text-orange-600 hover:underline dark:text-orange-400"
                >
                  {p.hardcover.name}
                </a>
                {p.hardcover.status === "manual" ? " (set manually)" : ""}
              </span>
              <Form method="post">
                <input type="hidden" name="intent" value="hardcover_unlink" />
                <Button type="submit" variant="secondary" size="sm">Unlink</Button>
              </Form>
              <details>
                <summary className="cursor-pointer text-xs">Use a different series…</summary>
                <HardcoverSetForm />
              </details>
            </>
          ) : (
            <>
              <span>Not matched on Hardcover · using author search</span>
              <Form method="post">
                <input type="hidden" name="intent" value="hardcover_match" />
                <Button type="submit" variant="secondary" size="sm">Match now</Button>
              </Form>
              <HardcoverSetForm />
            </>
          )}
          {p.hardcoverError ? (
            <p role="alert" className="w-full text-xs text-red-600 dark:text-red-400">{p.hardcoverError}</p>
          ) : null}
        </div>
      ) : null}
```

  and, at module level in the same file:

```tsx
function HardcoverSetForm() {
  return (
    <Form method="post" className="flex items-center gap-2">
      <input type="hidden" name="intent" value="hardcover_set" />
      <Input name="ref" placeholder="Hardcover series URL or id" aria-label="Hardcover series URL or id" />
      <Button type="submit" variant="secondary" size="sm">Use this Hardcover series</Button>
    </Form>
  );
}
```

- [ ] **Step 4: Run** `npx vitest run tests/routes.series-hardcover.test.ts tests/routes.series.test.ts` → PASS; typecheck → 0.

- [ ] **Step 5: e2e** — create `e2e/hardcover.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

// Reserved fixture series (app/providers/fixture.server.ts): the fixture series source knows only
// Canon Saga, so every other spec keeps its author-search behaviour.
const canonJsonl = '{"title":"Canon Dawn / Canon Testauthor.","authors":["Testauthor, Canon."],"isbns":["9780000000101"],"series":["Canon Saga ; bk. 1."]}';

test("a Hardcover-matched series surfaces exactly its missing books, and the match can be unlinked and set", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', canonJsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) })
    .getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=canon");
  await page.click("table >> text=Canon Saga");
  await page.waitForURL(/\/series\/\d+/);
  const seriesUrl = page.url();
  await page.click("button:has-text('Follow')");
  await expect(page.locator("button:has-text('Archive')")).toBeVisible();

  await page.goto("/releases");
  await page.click("button:has-text('Check for new releases')");
  await expect(page.getByRole("link", { name: "Open Canon Saga", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Expand all" }).click();
  const group = page.locator("section").filter({ has: page.getByRole("link", { name: "Open Canon Saga", exact: true }) });
  await expect(group.locator("li")).toHaveCount(3);
  for (const t of ["Canon Rising", "Canon Fall", "Canon End"]) await expect(group.locator("li", { hasText: t })).toHaveCount(1);
  await expect(group.locator("li", { hasText: "Canon Dawn" })).toHaveCount(0);

  await page.goto(seriesUrl);
  await expect(page.getByText("Hardcover:")).toBeVisible();
  await expect(page.getByRole("link", { name: "Canon Saga" })).toHaveAttribute("href", "https://hardcover.app/series/canon-saga");

  await page.getByRole("button", { name: "Unlink" }).click();
  await expect(page.getByText("Not matched on Hardcover · using author search")).toBeVisible();

  await page.getByLabel("Hardcover series URL or id").fill("https://hardcover.app/series/canon-saga");
  await page.getByRole("button", { name: "Use this Hardcover series" }).click();
  await expect(page.getByText("(set manually)")).toBeVisible();
});
```

If the import does not leave the work with edition ISBN `9780000000101` (check by reading how `processBatch` ingests a resolved item), stop and report rather than changing the import path.

Run `caffeinate -i npm run e2e -- e2e/core-loop.spec.ts e2e/releases.spec.ts e2e/releases-groups.spec.ts e2e/hardcover.spec.ts`, then the full `caffeinate -i npm run e2e` (expect 16 passed), `caffeinate -i npm test`, `npm run typecheck`.

- [ ] **Step 6: Commit** `git add app/routes/_app.series_.\$id.tsx tests/routes.series-hardcover.test.ts e2e/hardcover.spec.ts && git commit -m "feat: show, unlink, re-match and set the Hardcover series on every series page"`

---

### Task 8: Docs and ROADMAP

**Files:**
- Modify: `README.md` (a short "Series data from Hardcover" subsection after the photo-scanning section), `.env.example` (append, see Global Constraints), `ROADMAP.md`

- [ ] **Step 1: README** — add:

```markdown
### Series data from Hardcover

Set `HARDCOVER_API_TOKEN` (hardcover.app → Settings → API) to let followed series take their
releases from Hardcover's series lists instead of author search. Each series is matched once
(by your books' ISBNs and the series name) and shown on its page, where you can unlink it or
paste a different `hardcover.app/series/…` URL. Without a token, or when Hardcover is down or
rejects the token, series fall back to author search. The API is beta, limited to 60
requests/minute and 5,000/day, and tokens expire — renew it in Hardcover's settings.
```

- [ ] **Step 2: `.env.example`** — `printf 'HARDCOVER_API_TOKEN=   # optional; series membership for followed series (hardcover.app → Settings → API). Expires yearly.\n' >> .env.example`

- [ ] **Step 3: ROADMAP** — if `ROADMAP.md` contains a line starting `- **Build a Hardcover series-membership provider for series follows.**` (it does once PR #64 is merged into this branch's base), replace it with the resolved entry below; otherwise insert the resolved entry right after the line starting `- **Research series-metadata sources**` (or its resolved form). Then add the slice-2 line directly after it.

```markdown
- **(Resolved 2026-10-25) Hardcover series source, slice 1.** Followed series matched on Hardcover (by library ISBNs, then name similarity) take releases from its canonical member list — most-read non-compilation book per position, fractional positions only at ≥ 100 readers — with no recency floor; owned books are excluded by ISBN identity link first, title second, position only via unlinked works. Author search remains the fallback (no token, rejected token, outage, unmatched, unlinked). Every series page shows the match with Unlink, Match now, and a pasted URL/id override. Design: `docs/superpowers/specs/2026-10-25-hardcover-series-source-design.md`.
- **Hardcover series source, slice 2: the per-series comparison view.** Scoped in the slice-1 spec's "Out of scope for slice 1" section: canonical list vs library side by side (owned / missing / dismissed / assumed-by-position), library works matching nothing ("extras"), duplicates (several works on one Hardcover book, found from the cached ISBN lookups) with merge, applying Hardcover positions with a preview, bulk add with a chosen status, show/restore dismissed, "use Hardcover's name". Design it after slice 1 has run on the real library: measure the ISBN link rate, how many works are assumed-by-position, and how many duplicate groups appear first.
```

- [ ] **Step 4: Commit** `git add README.md .env.example ROADMAP.md && git commit -m "docs: Hardcover series source — README, env example, ROADMAP"`
