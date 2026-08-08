# Provider Outage Visibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a metadata-provider outage visible wherever it degrades a result, and let a provider that recovers quickly come back quickly.

**Architecture:** `cachedFetchJson` gains a typed `ProviderUnavailableError` carrying the provider name and how long it will stay down, plus an escalating (30s → 2m → 5m) cooldown that a successful response clears. Every caller that loops over providers and swallows failures — `checkFollow`, `/add`'s loader, `resolveSjplRecord` — collects those errors and returns them alongside its result, so three UI surfaces can say which source is missing. In an import batch, an item that failed *only* because a provider was down stays `pending` so a later run retries it.

**Tech Stack:** TypeScript, React Router 8 (file routes, loader/action), Drizzle ORM + better-sqlite3, Vitest, Tailwind.

Spec: `docs/superpowers/specs/2026-08-08-provider-outage-visibility-design.md`

## Global Constraints

- Cooldown ladder default is exactly `[30_000, 120_000, 300_000]` ms; the n-th consecutive failure uses `ladder[min(n, ladder.length - 1)]`.
- A successful response deletes both the provider's `cooldownUntil` and `cooldownStrikes` entries.
- A non-429 4xx (notably 404) must NOT set a cooldown and must NOT throw `ProviderUnavailableError` — it is about the query, not provider health.
- The cache lookup keeps running before the cooldown check. A cooling provider still serves cached data.
- `app/providers/outage.ts` must stay client-safe: no `.server` imports, no `db`, no `node:` builtins. Route components import from it.
- Provider display names: `openlibrary` → "Open Library", `googlebooks` → "Google Books". Unknown names render verbatim.
- Existing user-visible copy that is kept verbatim: `"Couldn't reach the metadata provider. Try again in a moment."` (the no-names fallback) and `"No results. Try a different search."` (the no-outage empty state).
- Warning-level notices use `text-amber-600 dark:text-amber-400`; error-level keeps the existing `text-red-600 dark:text-red-400`. Amber is new to this codebase and is deliberate — a partial result is a warning, not an error.
- Run `npx vitest run <file>` for a single file; `npm test` for the suite; `npm run typecheck` before each commit.

## Deviations from the spec

Three, all deliberate:

1. **The shared vocabulary lives in a new `app/providers/outage.ts`, not in `app/providers/types.ts`.** The spec put `UnavailableProvider` and `providerLabel` in `types.ts` to avoid a new file, but the notice-building helpers (`outageNotice`, `retryHint`, `encodeUnavailable`, `parseUnavailable`) grew past what belongs in a types module. One focused, client-safe module is the better boundary. `types.ts` is untouched.
2. **Notice word order.** The spec wrote *"Showing Open Library results only — Google Books is unavailable, retrying in about 3 minutes."* The implementation leads with the outage: *"Google Books is unavailable, retrying in about 3 minutes. Showing Open Library results only."* Same facts; the missing source is the news.
3. **The series-route notices are covered by unit tests on `outageNotice`/`outageFailureNotice` plus loader-parsing tests, not by an end-to-end render assertion.** `tests/routes.series.test.ts` shares one in-memory database across every test in the file, and a `vi.mock` of `getProviders` needed to force an outage through the action would leak into the other 40-odd tests there. The route renders those two functions directly, so the copy is still pinned.

---

### Task 1: Outage vocabulary and the escalating cooldown

**Files:**
- Create: `app/providers/outage.ts`
- Create: `tests/outage.test.ts`
- Modify: `app/providers/http.server.ts` (whole file)
- Test: `tests/provider-http.test.ts` (5 existing option renames + 4 new tests)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `app/providers/outage.ts`: `type UnavailableProvider = { provider: string; retryAfterMs: number }`, `providerLabel(name: string): string`, `providerLabels(names: string[], joiner?: string): string`, `retryHint(unavailable: UnavailableProvider[]): string`, `outageNotice(unavailable: UnavailableProvider[], allProviders: string[]): string`, `outageFailureNotice(unavailable: UnavailableProvider[]): string`, `encodeUnavailable(unavailable: UnavailableProvider[]): string`, `parseUnavailable(raw: string | null): UnavailableProvider[]`
  - `app/providers/http.server.ts`: `class ProviderUnavailableError extends Error` with readonly `provider: string` and `retryAfterMs: number`; `class UnavailableProviders` with `record(e: unknown): boolean`, `get any(): boolean`, `get list(): UnavailableProvider[]`; `cachedFetchJson` option `cooldownLadderMs?: number[]` replacing `cooldownMs?: number`.

- [ ] **Step 1: Write the failing test for the outage vocabulary**

Create `tests/outage.test.ts`:

```ts
import { expect, test } from "vitest";
import {
  encodeUnavailable, outageFailureNotice, outageNotice, parseUnavailable,
  providerLabel, providerLabels, retryHint,
} from "../app/providers/outage";

test("providerLabel maps known providers and passes others through", () => {
  expect(providerLabel("googlebooks")).toBe("Google Books");
  expect(providerLabel("openlibrary")).toBe("Open Library");
  expect(providerLabel("fixture")).toBe("fixture");
});

test("providerLabels joins with a configurable conjunction", () => {
  expect(providerLabels([])).toBe("");
  expect(providerLabels(["googlebooks"])).toBe("Google Books");
  expect(providerLabels(["openlibrary", "googlebooks"])).toBe("Open Library and Google Books");
  expect(providerLabels(["openlibrary", "googlebooks"], "or")).toBe("Open Library or Google Books");
});

test("retryHint scales from seconds to minutes", () => {
  expect(retryHint([])).toBe("shortly");
  expect(retryHint([{ provider: "a", retryAfterMs: 0 }])).toBe("shortly");
  expect(retryHint([{ provider: "a", retryAfterMs: 30_000 }])).toBe("in about 30 seconds");
  expect(retryHint([{ provider: "a", retryAfterMs: 174_000 }])).toBe("in about 3 minutes");
});

test("retryHint reports the longest wait across providers", () => {
  expect(retryHint([
    { provider: "a", retryAfterMs: 30_000 },
    { provider: "b", retryAfterMs: 300_000 },
  ])).toBe("in about 5 minutes");
});

test("outageNotice names the survivors when there are any", () => {
  expect(outageNotice(
    [{ provider: "googlebooks", retryAfterMs: 174_000 }],
    ["openlibrary", "googlebooks"],
  )).toBe(
    "Google Books is unavailable, retrying in about 3 minutes. Showing Open Library results only.",
  );
});

test("outageNotice omits the survivor clause when every provider is down", () => {
  expect(outageNotice(
    [{ provider: "googlebooks", retryAfterMs: 30_000 }, { provider: "openlibrary", retryAfterMs: 30_000 }],
    ["openlibrary", "googlebooks"],
  )).toBe("Google Books and Open Library are unavailable, retrying in about 30 seconds.");
});

test("outageFailureNotice falls back to the existing copy with no names", () => {
  expect(outageFailureNotice([])).toBe("Couldn't reach the metadata provider. Try again in a moment.");
  expect(outageFailureNotice([{ provider: "googlebooks", retryAfterMs: 174_000 }]))
    .toBe("Couldn't reach Google Books. Try again in about 3 minutes.");
});

test("encodeUnavailable and parseUnavailable round-trip", () => {
  const encoded = encodeUnavailable([
    { provider: "googlebooks", retryAfterMs: 174_000 },
    { provider: "openlibrary", retryAfterMs: 30_000 },
  ]);
  expect(encoded).toBe("googlebooks:174,openlibrary:30");
  expect(parseUnavailable(encoded)).toEqual([
    { provider: "googlebooks", retryAfterMs: 174_000 },
    { provider: "openlibrary", retryAfterMs: 30_000 },
  ]);
});

test("parseUnavailable drops anything malformed", () => {
  expect(parseUnavailable(null)).toEqual([]);
  expect(parseUnavailable("")).toEqual([]);
  expect(parseUnavailable("<script>:5")).toEqual([]);
  expect(parseUnavailable("googlebooks:notanumber")).toEqual([]);
  expect(parseUnavailable("googlebooks:99999")).toEqual([]);
  expect(parseUnavailable("googlebooks:-5")).toEqual([]);
  expect(parseUnavailable("bad,googlebooks:30")).toEqual([{ provider: "googlebooks", retryAfterMs: 30_000 }]);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/outage.test.ts`
Expected: FAIL — `Failed to resolve import "../app/providers/outage"`.

- [ ] **Step 3: Create `app/providers/outage.ts`**

```ts
export type UnavailableProvider = { provider: string; retryAfterMs: number };

const LABELS: Record<string, string> = {
  openlibrary: "Open Library",
  googlebooks: "Google Books",
};

export function providerLabel(name: string): string {
  return LABELS[name] ?? name;
}

export function providerLabels(names: string[], joiner = "and"): string {
  const labels = names.map(providerLabel);
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} ${joiner} ${labels[labels.length - 1]}`;
}

export function retryHint(unavailable: UnavailableProvider[]): string {
  const ms = unavailable.reduce((max, u) => Math.max(max, u.retryAfterMs), 0);
  if (ms <= 0) return "shortly";
  if (ms < 90_000) return `in about ${Math.max(5, Math.round(ms / 1000))} seconds`;
  return `in about ${Math.round(ms / 60_000)} minutes`;
}

/** Partial results: which source is missing, and what you are looking at instead. */
export function outageNotice(unavailable: UnavailableProvider[], allProviders: string[]): string {
  const down = unavailable.map((u) => u.provider);
  const survivors = allProviders.filter((n) => !down.includes(n));
  const verb = unavailable.length === 1 ? "is" : "are";
  const head = `${providerLabels(down)} ${verb} unavailable, retrying ${retryHint(unavailable)}.`;
  return survivors.length ? `${head} Showing ${providerLabels(survivors)} results only.` : head;
}

/** Nothing came back at all. Falls back to the pre-existing copy when no provider can be named. */
export function outageFailureNotice(unavailable: UnavailableProvider[]): string {
  if (!unavailable.length) return "Couldn't reach the metadata provider. Try again in a moment.";
  return `Couldn't reach ${providerLabels(unavailable.map((u) => u.provider), "or")}. ` +
    `Try again ${retryHint(unavailable)}.`;
}

const PROVIDER_NAME_RE = /^[a-z0-9_-]{1,20}$/;

export function encodeUnavailable(unavailable: UnavailableProvider[]): string {
  return unavailable.map((u) => `${u.provider}:${Math.ceil(u.retryAfterMs / 1000)}`).join(",");
}

/** Parses a `findUnavailable` query parameter. Anything hand-edited or malformed is dropped. */
export function parseUnavailable(raw: string | null): UnavailableProvider[] {
  if (!raw) return [];
  return raw.split(",").flatMap((part) => {
    const [provider, rawSeconds] = part.split(":");
    const seconds = Number(rawSeconds);
    if (!provider || !PROVIDER_NAME_RE.test(provider)) return [];
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) return [];
    return [{ provider, retryAfterMs: seconds * 1000 }];
  });
}
```

- [ ] **Step 4: Run it to verify it passes**

Run: `npx vitest run tests/outage.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 5: Write the failing tests for the cooldown ladder**

First rename the 5 existing `cooldownMs: 0` options in `tests/provider-http.test.ts` to `cooldownLadderMs: [0]` — lines 25, 44, 50, 88, 146. Change nothing else about those tests. Also update the file-header comment on line 5 to name the third map:

```ts
// http.server.ts holds module-level state (lastCall, cooldownUntil, cooldownStrikes) that
```

Then append these five tests to the end of the file. The ladder test uses millisecond rungs and a real
sleep rather than fake timers — `AbortSignal.timeout` inside `cachedFetchJson` reacts badly to a jumped
clock, and three 35ms sleeps are cheaper than the workaround:

```ts
test("the cooldown escalates on consecutive failures and caps at the last rung", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
  const waits: number[] = [];
  for (let i = 0; i < 4; i++) {
    const err = await cachedFetchJson(db, "ladder", `https://x/l${i}`, {
      minIntervalMs: 0, cooldownLadderMs: [10, 20, 30],
    }).catch((e) => e as ProviderUnavailableError);
    expect(err).toBeInstanceOf(ProviderUnavailableError);
    waits.push((err as ProviderUnavailableError).retryAfterMs);
    await new Promise((r) => setTimeout(r, 35)); // let the cooldown lapse before the next attempt
  }
  expect(waits).toEqual([10, 20, 30, 30]);
});

test("a success clears an active cooldown and resets the ladder", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
  await expect(
    cachedFetchJson(db, "reset", "https://x/m1", { minIntervalMs: 0, cooldownLadderMs: [0, 120_000] }),
  ).rejects.toThrow("500");

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: 1 }))));
  expect(await cachedFetchJson(db, "reset", "https://x/m2", { minIntervalMs: 0 })).toEqual({ ok: 1 });

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
  const err = await cachedFetchJson(db, "reset", "https://x/m3", {
    minIntervalMs: 0, cooldownLadderMs: [30_000, 120_000],
  }).catch((e) => e as ProviderUnavailableError);
  // Back to the first rung, not the second: the success wiped the strike.
  expect(err.retryAfterMs).toBe(30_000);
});

test("the cooldown skip throws ProviderUnavailableError naming the provider", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
  await expect(
    cachedFetchJson(db, "typed-skip", "https://x/n1", { minIntervalMs: 0, cooldownLadderMs: [30_000] }),
  ).rejects.toThrow("500");

  const shouldNotRun = vi.fn();
  vi.stubGlobal("fetch", shouldNotRun);
  const err = await cachedFetchJson(db, "typed-skip", "https://x/n2", { minIntervalMs: 0 })
    .catch((e) => e as ProviderUnavailableError);
  expect(err).toBeInstanceOf(ProviderUnavailableError);
  expect(err.provider).toBe("typed-skip");
  expect(err.retryAfterMs).toBeGreaterThan(0);
  expect(err.retryAfterMs).toBeLessThanOrEqual(30_000);
  expect(shouldNotRun).not.toHaveBeenCalled();
});

test("a 404 throws a plain Error and leaves no cooldown", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));
  const err = await cachedFetchJson(db, "typed-404", "https://x/o1", { minIntervalMs: 0 }).catch((e) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(ProviderUnavailableError);
});

test("UnavailableProviders dedupes by provider and keeps the longest wait", () => {
  const collector = new UnavailableProviders();
  expect(collector.record(new Error("unrelated"))).toBe(false);
  expect(collector.any).toBe(false);
  expect(collector.record(new ProviderUnavailableError("googlebooks", 30_000, "down"))).toBe(true);
  collector.record(new ProviderUnavailableError("googlebooks", 300_000, "down"));
  collector.record(new ProviderUnavailableError("openlibrary", 30_000, "down"));
  expect(collector.any).toBe(true);
  expect(collector.list).toEqual([
    { provider: "googlebooks", retryAfterMs: 300_000 },
    { provider: "openlibrary", retryAfterMs: 30_000 },
  ]);
});
```

Update the import on line 3 to bring in the new exports:

```ts
import { cachedFetchJson, ProviderUnavailableError, UnavailableProviders } from "../app/providers/http.server";
```

The `afterEach` on line 9 stays exactly as it is — no timer mocking is introduced.

- [ ] **Step 6: Run them to verify they fail**

Run: `npx vitest run tests/provider-http.test.ts`
Expected: FAIL — `ProviderUnavailableError is not exported`, and the renamed `cooldownLadderMs` option is not recognised so the ladder assertions are wrong.

- [ ] **Step 7: Rewrite `app/providers/http.server.ts`**

```ts
import { and, eq, gt } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { providerCache } from "../db/schema";
import type { UnavailableProvider } from "./outage";

const lastCall = new Map<string, number>();
const cooldownUntil = new Map<string, number>();
const cooldownStrikes = new Map<string, number>();

/**
 * A failure that is about the provider rather than the query: a timeout, a network error,
 * a 429 that exhausted the retry ladder, a 5xx, or a call skipped because the provider is
 * already cooling down. Carries how long it will stay down so callers can say so.
 */
export class ProviderUnavailableError extends Error {
  constructor(
    readonly provider: string,
    readonly retryAfterMs: number,
    message: string,
    opts?: { cause: unknown },
  ) {
    super(message, opts);
    this.name = "ProviderUnavailableError";
  }
}

/** Collects ProviderUnavailableErrors across a multi-provider loop, deduped by provider. */
export class UnavailableProviders {
  private byProvider = new Map<string, number>();

  /** Returns whether the error was a provider outage (as opposed to any other failure). */
  record(e: unknown): boolean {
    if (!(e instanceof ProviderUnavailableError)) return false;
    const prev = this.byProvider.get(e.provider) ?? 0;
    this.byProvider.set(e.provider, Math.max(prev, e.retryAfterMs));
    return true;
  }

  get any(): boolean {
    return this.byProvider.size > 0;
  }

  get list(): UnavailableProvider[] {
    return [...this.byProvider].map(([provider, retryAfterMs]) => ({ provider, retryAfterMs }));
  }
}

/** Cools a provider for the next rung of the ladder and returns the duration it set. */
function coolDown(provider: string, ladder: number[]): number {
  const strikes = cooldownStrikes.get(provider) ?? 0;
  const ms = ladder[Math.min(strikes, ladder.length - 1)];
  cooldownStrikes.set(provider, strikes + 1);
  cooldownUntil.set(provider, Date.now() + ms);
  return ms;
}

async function throttle(provider: string, minIntervalMs: number) {
  const last = lastCall.get(provider) ?? 0;
  const wait = last + minIntervalMs - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall.set(provider, Date.now());
}

export async function cachedFetchJson(
  db: Db,
  provider: string,
  url: string,
  opts: {
    ttlSeconds?: number;
    minIntervalMs?: number;
    fetchUrl?: string;
    retryDelaysMs?: number[];
    timeoutMs?: number;
    cooldownLadderMs?: number[];
  } = {},
): Promise<unknown> {
  const {
    ttlSeconds = 60 * 60 * 24 * 7,
    minIntervalMs = 1000,
    fetchUrl,
    retryDelaysMs = [2000, 8000, 30000],
    timeoutMs = 10_000,
    cooldownLadderMs = [30_000, 120_000, 300_000],
  } = opts;
  const now = new Date().toISOString();
  const hit = db.select().from(providerCache)
    .where(and(eq(providerCache.provider, provider), eq(providerCache.key, url), gt(providerCache.expiresAt, now)))
    .get();
  if (hit) return JSON.parse(hit.payload);

  const coolingFor = (cooldownUntil.get(provider) ?? 0) - Date.now();
  if (coolingFor > 0) {
    throw new ProviderUnavailableError(
      provider,
      coolingFor,
      `${provider} cooling down for ${Math.ceil(coolingFor / 1000)}s after a recent failure`,
    );
  }

  let res: Response;
  for (let attempt = 0; ; attempt++) {
    await throttle(provider, minIntervalMs);
    try {
      res = await fetch(fetchUrl ?? url, {
        headers: { "User-Agent": "did-I-read-that (personal tracker)" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const retryAfterMs = coolDown(provider, cooldownLadderMs);
      throw new ProviderUnavailableError(provider, retryAfterMs, `${provider} request failed: ${e}`, { cause: e });
    }
    if (res.status !== 429 || attempt >= retryDelaysMs.length) break;
    await res.body?.cancel();
    await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
  }
  if (!res.ok) {
    const providerFault = res.status === 429 || res.status >= 500;
    const retryAfterMs = providerFault ? coolDown(provider, cooldownLadderMs) : 0;
    await res.body?.cancel().catch(() => {});
    const message = `${provider} ${res.status} for ${url}`;
    throw providerFault
      ? new ProviderUnavailableError(provider, retryAfterMs, message)
      : new Error(message);
  }
  cooldownUntil.delete(provider);
  cooldownStrikes.delete(provider);
  const json = await res.json();
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  db.insert(providerCache)
    .values({ provider, key: url, payload: JSON.stringify(json), expiresAt })
    .onConflictDoUpdate({ target: [providerCache.provider, providerCache.key], set: { payload: JSON.stringify(json), expiresAt } })
    .run();
  return json;
}
```

Note the cooldown is set *before* the body is cancelled, preserving the ordering fixed in commit `171147e`.

- [ ] **Step 8: Run the provider tests**

Run: `npx vitest run tests/provider-http.test.ts tests/outage.test.ts`
Expected: PASS. All 13 pre-existing provider-http tests still pass unchanged.

- [ ] **Step 9: Typecheck and commit**

Run: `npm run typecheck`
Expected: no errors.

```bash
git add app/providers/outage.ts app/providers/http.server.ts tests/outage.test.ts tests/provider-http.test.ts
git commit -m "feat: typed provider-unavailable error and an escalating cooldown

A provider that blips now cools for 30s rather than 5 minutes, and a
success clears the entry. Failures that are about the provider throw a
ProviderUnavailableError carrying the name and the remaining wait.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 2: `checkFollow` reports which providers were unavailable

**Files:**
- Modify: `app/lib/releases.server.ts:10` (stats type), `:68-120` (`checkFollow`), `:122-149` (`runReleaseCheck`), `:209-222` (`checkSeriesNow`)
- Test: `tests/releases.test.ts`

**Interfaces:**
- Consumes: `ProviderUnavailableError`, `UnavailableProviders` from `app/providers/http.server`; `UnavailableProvider` from `app/providers/outage`.
- Produces:
  - `type CheckResult = { found: number; unavailable: UnavailableProvider[] }`
  - `class AllProvidersFailedError extends Error` with readonly `unavailable: UnavailableProvider[]`
  - `checkSeriesNow(db, seriesId, providers): Promise<CheckResult>` (was `Promise<number>`)
  - `ReleaseCheckStats = { checked: number; found: number; failures: number; degraded: number }`

- [ ] **Step 1: Update the existing assertions that the new shape breaks**

In `tests/releases.test.ts`, four `const found = await checkSeriesNow(...)` bindings become destructuring so the assertions below them stay untouched — lines 361, 374, 427, 437:

```ts
const { found } = await checkSeriesNow(db, s.id, [stub([
```

```ts
const { found } = await checkSeriesNow(db, sid, [throwingProvider(), stub([twelveMonths])]);
```

```ts
const { found } = await checkSeriesNow(db, sid, [stub([twelveMonths])]);
```

(the last form appears at both line 427 and line 437).

Three `toEqual` stats assertions gain `degraded: 0` — lines 48, 96, 125:

```ts
expect(stats).toEqual({ checked: 1, found: 1, failures: 0, degraded: 0 });
```

```ts
expect(stats).toEqual({ checked: 0, found: 0, failures: 0, degraded: 0 });
```

```ts
expect(JSON.parse(run.summary!)).toEqual({ checked: 1, found: 1, failures: 1, degraded: 0 });
```

The third stays `degraded: 0` on purpose: that test's flaky provider throws a plain `Error`, which is a failure but not an outage.

- [ ] **Step 2: Write the failing tests for the new behaviour**

Add to the imports at the top of `tests/releases.test.ts`:

```ts
import { AllProvidersFailedError } from "../app/lib/releases.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
```

(fold `AllProvidersFailedError` into the existing multi-line import from `../app/lib/releases.server` rather than adding a second import statement.)

Add this helper next to `throwingProvider` (after line 23):

```ts
function unavailableProvider(name: string, retryAfterMs = 30_000): MetadataProvider {
  return {
    name,
    async searchWorks() { throw new ProviderUnavailableError(name, retryAfterMs, `${name} cooling down`); },
    async lookupByIsbn() { return null; },
  };
}
```

Append these three tests to the end of the file:

```ts
test("checkSeriesNow names the unavailable provider alongside a surviving provider's results", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const { found, unavailable } = await checkSeriesNow(db, sid, [
    unavailableProvider("googlebooks", 174_000),
    stub([twelveMonths]),
  ]);
  expect(found).toBe(1);
  expect(unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 174_000 }]);
});

test("checkSeriesNow reports no outage when every provider answered", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const { unavailable } = await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  expect(unavailable).toEqual([]);
});

test("the all-failed error carries every unavailable provider", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const err = await checkSeriesNow(db, sid, [
    unavailableProvider("googlebooks", 30_000),
    unavailableProvider("openlibrary", 300_000),
  ]).catch((e) => e);
  expect(err).toBeInstanceOf(AllProvidersFailedError);
  expect(err.unavailable).toEqual([
    { provider: "googlebooks", retryAfterMs: 30_000 },
    { provider: "openlibrary", retryAfterMs: 300_000 },
  ]);
  expect(db.select().from(release).all()).toHaveLength(0);
});

test("runReleaseCheck counts a follow that came back short-handed as degraded", async () => {
  const db = createTestDb();
  seedDresden(db);
  const stats = await runReleaseCheck(db, [unavailableProvider("googlebooks"), stub([twelveMonths])]);
  expect(stats).toEqual({ checked: 1, found: 1, failures: 0, degraded: 1 });
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `npx vitest run tests/releases.test.ts`
Expected: FAIL — `AllProvidersFailedError is not exported`, `found` is `undefined` from destructuring a number, stats missing `degraded`.

- [ ] **Step 4: Change `app/lib/releases.server.ts`**

Add to the imports at the top:

```ts
import { UnavailableProviders } from "../providers/http.server";
import type { UnavailableProvider } from "../providers/outage";
```

Replace the stats type on line 10:

```ts
export type ReleaseCheckStats = {
  checked: number; found: number; failures: number; degraded: number;
};

export type CheckResult = { found: number; unavailable: UnavailableProvider[] };

/** Every provider search failed. Carries the ones that failed because they were unavailable. */
export class AllProvidersFailedError extends Error {
  constructor(readonly unavailable: UnavailableProvider[]) {
    super("all provider searches failed");
    this.name = "AllProvidersFailedError";
  }
}
```

Change `checkFollow`'s signature and body (lines 68-120). The four edits are: the return type, the early return, the catch, the throw, and the final return.

```ts
async function checkFollow(
  db: Db,
  f: { id: number; targetId: number },
  providers: MetadataProvider[],
  opts: { backlist?: boolean; initialState?: "new" | "seen" } = {},
): Promise<CheckResult> {
  const [s] = db.select().from(series).where(eq(series.id, f.targetId)).all();
  if (!s) return { found: 0, unavailable: [] };
  const authors = seriesAuthors(db, s.id);
  const knownTitles = seriesWorkTitles(db, s.id);
  const candidates: WorkCandidate[] = [];
  const unavailable = new UnavailableProviders();
  let attempts = 0;
  let failures = 0;
  for (const p of providers) {
    for (const author of authors) {
      attempts++;
      try {
        candidates.push(...(await p.searchWorks({ author, backlist: opts.backlist })));
      } catch (e) {
        failures++;
        unavailable.record(e);
      }
    }
  }
  if (attempts > 0 && failures === attempts) throw new AllProvidersFailedError(unavailable.list);
```

The candidate loop between there and the end is unchanged. The last two lines become:

```ts
  db.update(follow).set({ lastCheckedAt: new Date().toISOString() }).where(eq(follow.id, f.id)).run();
  return { found, unavailable: unavailable.list };
}
```

In `runReleaseCheck`, initialise and populate the new counter:

```ts
  const stats: ReleaseCheckStats = { checked: 0, found: 0, failures: 0, degraded: 0 };
```

```ts
    for (const f of active) {
      try {
        const result = await checkFollow(db, f, providers);
        stats.found += result.found;
        stats.checked++;
        if (result.unavailable.length) stats.degraded++;
      } catch {
        stats.failures++;
      }
    }
```

`checkSeriesNow`'s return type becomes `Promise<CheckResult>`; its body is otherwise unchanged (it already returns `checkFollow(...)` directly).

- [ ] **Step 5: Run the tests**

Run: `npx vitest run tests/releases.test.ts`
Expected: PASS, including all pre-existing tests.

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`
Expected: one error in `app/routes/_app.series_.$id.tsx` — `checkSeriesNow` result is no longer a number. That route is Task 3; the call there is `await checkSeriesNow(...)` with its result discarded, so if typecheck is clean, that is fine too. If it errors, leave it — Task 3 fixes it and this task's commit is still coherent.

- [ ] **Step 7: Commit**

```bash
git add app/lib/releases.server.ts tests/releases.test.ts
git commit -m "feat: checkFollow returns which providers were unavailable

Instead of collapsing every provider failure into a count, the per-provider
catch now records ProviderUnavailableErrors and returns them, and the
all-failed throw carries the same list.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 3: "Find missing books" says which source is missing

**Files:**
- Modify: `app/routes/_app.series_.$id.tsx` — loader (`:36-54`), `find_missing` action (`:142-154`), notice render (`:367-371`)
- Test: `tests/routes.series.test.ts`

**Interfaces:**
- Consumes: `CheckResult`, `AllProvidersFailedError` from Task 2; `encodeUnavailable`, `parseUnavailable`, `outageNotice`, `outageFailureNotice` from Task 1.
- Produces: loader fields `findUnavailable: UnavailableProvider[]` and `providerNames: string[]` beside the existing `findError: boolean`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/routes.series.test.ts`:

```ts
test("the series loader parses findUnavailable and reports the configured providers", async () => {
  const { loader } = await import("../app/routes/_app.series_.$id");
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Outage Parse Series", mediaType: "book" }).returning().all();
  const result = await (loader as any)({
    request: await authedRequest(`http://x/series/${s.id}?findUnavailable=googlebooks:174`),
    params: { id: String(s.id) },
  });
  expect(result.findUnavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 174_000 }]);
  expect(result.providerNames.length).toBeGreaterThan(0);
});

test("the series loader drops a malformed findUnavailable", async () => {
  const { loader } = await import("../app/routes/_app.series_.$id");
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Outage Junk Series", mediaType: "book" }).returning().all();
  const result = await (loader as any)({
    request: await authedRequest(`http://x/series/${s.id}?findUnavailable=%3Cscript%3E:5`),
    params: { id: String(s.id) },
  });
  expect(result.findUnavailable).toEqual([]);
});
```

The fixture provider never fails, so the action's encoding is covered by unit tests on `encodeUnavailable` (Task 1) plus `checkFollow`'s list (Task 2). Do not add a module mock for `getProviders` here — this file shares one in-memory database across every test and a mock would leak into the rest of it.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/routes.series.test.ts`
Expected: FAIL — `expected undefined to deeply equal [ ... ]`; the loader has no `findUnavailable`.

- [ ] **Step 3: Update the loader**

Add to the imports:

```ts
import { encodeUnavailable, outageFailureNotice, outageNotice, parseUnavailable } from "../providers/outage";
import { AllProvidersFailedError } from "../lib/releases.server";
```

(fold `AllProvidersFailedError` into the existing `../lib/releases.server` import on line 17.)

Replace the `findError` line at the end of the loader's returned object:

```ts
    findError: url.searchParams.get("findError") === "1",
    findUnavailable: parseUnavailable(url.searchParams.get("findUnavailable")),
    providerNames: getProviders(db).map((p) => p.name),
```

- [ ] **Step 4: Update the `find_missing` action**

Replace lines 147-153:

```ts
    try {
      const { unavailable } = await checkSeriesNow(db, seriesId, getProviders(db));
      return backToSeries(
        seriesId,
        form,
        unavailable.length ? { findUnavailable: encodeUnavailable(unavailable) } : undefined,
      );
    } catch (e) {
      console.error("find missing books failed:", e);
      const unavailable = e instanceof AllProvidersFailedError ? e.unavailable : [];
      return backToSeries(seriesId, form, {
        findError: "1",
        ...(unavailable.length ? { findUnavailable: encodeUnavailable(unavailable) } : {}),
      });
    }
```

- [ ] **Step 5: Update the notice render**

Replace lines 367-371:

```tsx
      {p.findError ? (
        <p className="mb-6 text-sm text-red-600 dark:text-red-400">
          {outageFailureNotice(p.findUnavailable)}
        </p>
      ) : p.findUnavailable.length ? (
        <p className="mb-6 text-sm text-amber-600 dark:text-amber-400">
          {outageNotice(p.findUnavailable, p.providerNames)}
        </p>
      ) : null}
```

- [ ] **Step 6: Run the tests and typecheck**

Run: `npx vitest run tests/routes.series.test.ts && npm run typecheck`
Expected: PASS, no type errors.

- [ ] **Step 7: Commit**

```bash
git add app/routes/_app.series_.\$id.tsx tests/routes.series.test.ts
git commit -m "feat: name the unavailable provider on Find missing books

A partial result now says which source was skipped and when it will be
retried, instead of rendering as though it were complete.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 4: `/add` stops calling an outage "no results"

**Files:**
- Modify: `app/routes/_app.add.tsx` — loader (`:19-37`), component (`:81-127`)
- Test: `tests/routes.add.test.ts`

**Interfaces:**
- Consumes: `UnavailableProviders` from `app/providers/http.server`; `outageNotice` from `app/providers/outage`.
- Produces: loader returns `{ candidates, unavailable, providerNames }`.

- [ ] **Step 1: Write the failing test**

`tests/routes.add.test.ts` currently never exercises the loader. Add a module mock at the top of the file, immediately after the imports, so `getProviders` yields one provider that is down and one that works:

```ts
vi.mock("../app/providers/index.server", () => ({
  getProviders: () => [
    {
      name: "googlebooks",
      async searchWorks() {
        const { ProviderUnavailableError } = await import("../app/providers/http.server");
        throw new ProviderUnavailableError("googlebooks", 174_000, "googlebooks cooling down");
      },
      async lookupByIsbn() { return null; },
    },
    {
      name: "openlibrary",
      async searchWorks({ title }: { title?: string }) {
        return title === "Dune"
          ? [{ provider: "openlibrary", externalId: "OL1", title: "Dune", authors: ["Frank Herbert"], isbns: [] }]
          : [];
      },
      async lookupByIsbn() { return null; },
    },
  ],
}));
```

Update the vitest import on line 2 to `import { beforeAll, expect, test, vi } from "vitest";`.

Then append:

```ts
test("the add loader reports an unavailable provider beside the surviving results", async () => {
  const { loader } = await import("../app/routes/_app.add");
  const data = await (loader as any)({ request: await authedRequest("http://x/add?q=Dune") });
  expect(data.candidates.map((c: any) => c.title)).toEqual(["Dune"]);
  expect(data.unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 174_000 }]);
  expect(data.providerNames).toEqual(["googlebooks", "openlibrary"]);
});

test("the add loader reports the outage even when nothing came back", async () => {
  const { loader } = await import("../app/routes/_app.add");
  const data = await (loader as any)({ request: await authedRequest("http://x/add?q=Nothing+Matches") });
  expect(data.candidates).toEqual([]);
  expect(data.unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 174_000 }]);
});

test("the add loader returns an empty outage list with no query", async () => {
  const { loader } = await import("../app/routes/_app.add");
  const data = await (loader as any)({ request: await authedRequest("http://x/add") });
  expect(data).toEqual({ candidates: [], unavailable: [], providerNames: [] });
});
```

The four pre-existing `action` tests do not touch `getProviders`, so the mock leaves them alone.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/routes.add.test.ts`
Expected: FAIL — `expected undefined to deeply equal [ ... ]`; the loader returns only `candidates`.

- [ ] **Step 3: Update the loader**

Add to the imports:

```ts
import { UnavailableProviders } from "../providers/http.server";
import { outageNotice, type UnavailableProvider } from "../providers/outage";
```

Replace lines 19-37:

```ts
export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim();
  if (!q) {
    return { candidates: [] as WorkCandidate[], unavailable: [] as UnavailableProvider[], providerNames: [] as string[] };
  }
  const db = getDb();
  const author = url.searchParams.get("author")?.trim() || undefined;
  const seen = new Set<string>();
  const candidates: WorkCandidate[] = [];
  const providers = getProviders(db);
  const unavailable = new UnavailableProviders();
  for (const p of providers) {
    try {
      for (const c of await p.searchWorks({ title: q, author })) {
        const key = matchKey(c.title, c.authors[0]);
        if (!seen.has(key)) { seen.add(key); candidates.push(c); }
      }
    } catch (e) {
      // A provider being down must not read as "nothing found"; report it instead.
      unavailable.record(e);
    }
  }
  return { candidates, unavailable: unavailable.list, providerNames: providers.map((p) => p.name) };
}
```

- [ ] **Step 4: Update the component**

Replace line 82 and add the notice. The component's first lines become:

```tsx
export default function AddPage() {
  const { candidates, unavailable, providerNames } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const notice = unavailable.length ? outageNotice(unavailable, providerNames) : null;
```

Insert the banner immediately before the `<ul className="space-y-2">` on line 99:

```tsx
      {notice && candidates.length ? (
        <p className="mb-4 text-sm text-amber-600 dark:text-amber-400">{notice}</p>
      ) : null}
```

And replace the empty state at lines 122-124 so an outage never reads as "try a different search":

```tsx
      {sp.get("q") && candidates.length === 0 ? (
        <EmptyState
          icon={Search}
          message={notice ?? "No results. Try a different search."}
          className="mt-4"
        />
      ) : null}
```

- [ ] **Step 5: Run the tests and typecheck**

Run: `npx vitest run tests/routes.add.test.ts && npm run typecheck`
Expected: PASS, no type errors.

- [ ] **Step 6: Commit**

```bash
git add app/routes/_app.add.tsx tests/routes.add.test.ts
git commit -m "fix: /add reports a provider outage instead of 'no results'

The loader swallowed provider errors entirely, so a cooling provider
rendered as an empty search with advice to try a different query.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 5: `resolveSjplRecord` carries the outage

**Files:**
- Modify: `app/lib/resolve.server.ts:12-15` (the `Resolution` union), `:45-84` (`resolveSjplRecord`)
- Test: `tests/resolve.test.ts`

**Interfaces:**
- Consumes: `UnavailableProviders` from `app/providers/http.server`; `UnavailableProvider` from `app/providers/outage`.
- Produces: `Resolution` gains a required `unavailable: UnavailableProvider[]` field on every variant.

- [ ] **Step 1: Write the failing tests**

Add to the imports in `tests/resolve.test.ts`:

```ts
import { ProviderUnavailableError } from "../app/providers/http.server";
```

Append:

```ts
test("an unavailable provider is reported on an unresolved record", async () => {
  const p = fake({
    searchWorks: async () => { throw new ProviderUnavailableError("googlebooks", 30_000, "cooling"); },
    lookupByIsbn: async () => { throw new ProviderUnavailableError("googlebooks", 30_000, "cooling"); },
  });
  const r = await resolveSjplRecord(rec({ title: "Dune", isbns: ["9780441013593"] }), [p]);
  expect(r.kind).toBe("unresolved");
  expect(r.unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 30_000 }]);
});

test("an unavailable provider is reported alongside another provider's near matches", async () => {
  const down = fake({
    name: "googlebooks",
    searchWorks: async () => { throw new ProviderUnavailableError("googlebooks", 30_000, "cooling"); },
  });
  const up = fake({ name: "openlibrary", searchWorks: async () => [duneMessiah] });
  const r = await resolveSjplRecord(rec({ title: "Dune / F. H.", authors: ["Herbert, Frank."] }), [down, up]);
  expect(r.kind).toBe("needs_review");
  expect(r.unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 30_000 }]);
});

test("a clean resolution reports no outage", async () => {
  const p = fake({ lookupByIsbn: async () => dune });
  const r = await resolveSjplRecord(rec({ title: "Dune / Frank Herbert.", isbns: ["9780441013593."] }), [p]);
  expect(r.unavailable).toEqual([]);
});

test("a plain provider error is a failure but not an outage", async () => {
  const p = fake({ searchWorks: async () => { throw new Error("boom"); } });
  const r = await resolveSjplRecord(rec({ title: "Dune", authors: ["Herbert, Frank."] }), [p]);
  expect(r.kind).toBe("unresolved");
  expect(r.unavailable).toEqual([]);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/resolve.test.ts`
Expected: FAIL — `expected undefined to deeply equal []`; `Resolution` has no `unavailable`.

- [ ] **Step 3: Update `app/lib/resolve.server.ts`**

Add to the imports:

```ts
import { UnavailableProviders } from "../providers/http.server";
import type { UnavailableProvider } from "../providers/outage";
```

Replace the union at lines 12-15:

```ts
export type Resolution = { unavailable: UnavailableProvider[] } & (
  | { kind: "auto"; candidate: WorkCandidate; method: "isbn" | "title_author" | "direct" }
  | { kind: "needs_review"; candidates: WorkCandidate[] }
  | { kind: "unresolved"; error?: string }
);
```

Then rewrite `resolveSjplRecord`'s body so all six return sites carry the list:

```ts
export async function resolveSjplRecord(
  record: SjplRecord,
  providers: MetadataProvider[],
): Promise<Resolution> {
  let lastError: string | undefined;
  const unavailable = new UnavailableProviders();

  const movie = detectMovie(record);
  if (movie) {
    return {
      kind: "auto", candidate: mergeSeriesFromRecord(movie, record.series), method: "direct",
      unavailable: [],
    };
  }

  const isbns = record.isbns.map(cleanIsbn).filter((i): i is string => !!i);
  for (const isbn of isbns) {
    for (const p of providers) {
      try {
        const hit = await p.lookupByIsbn(isbn);
        if (hit) {
          return {
            kind: "auto", candidate: mergeSeriesFromRecord(hit, record.series), method: "isbn",
            unavailable: unavailable.list,
          };
        }
      } catch (e) {
        lastError = String(e);
        unavailable.record(e);
      }
    }
  }

  const title = record.title ? parseSjplTitle(record.title) : "";
  if (!title) return { kind: "unresolved", error: "no title", unavailable: unavailable.list };
  const author = record.authors[0] ? normalizeCreatorName(record.authors[0]) : undefined;

  const candidates: WorkCandidate[] = [];
  for (const p of providers) {
    try {
      candidates.push(...(await p.searchWorks({ title, author })));
    } catch (e) {
      lastError = String(e);
      unavailable.record(e);
    }
  }

  const key = matchKey(title, author);
  const exact = candidates.find((c) => matchKey(c.title, c.authors[0]) === key);
  if (exact) {
    return {
      kind: "auto", candidate: mergeSeriesFromRecord(exact, record.series), method: "title_author",
      unavailable: unavailable.list,
    };
  }
  if (candidates.length) {
    return { kind: "needs_review", candidates: candidates.slice(0, 5), unavailable: unavailable.list };
  }
  return { kind: "unresolved", error: lastError, unavailable: unavailable.list };
}
```

- [ ] **Step 4: Run the tests and typecheck**

Run: `npx vitest run tests/resolve.test.ts && npm run typecheck`
Expected: PASS, no type errors. `processBatch` ignores the new field for now, which compiles fine.

- [ ] **Step 5: Commit**

```bash
git add app/lib/resolve.server.ts tests/resolve.test.ts
git commit -m "feat: resolveSjplRecord reports unavailable providers

Every resolution now says which providers were down while producing it,
so a needs_review built from one surviving provider is distinguishable.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 6: An outage-blocked import item stays pending

**Files:**
- Modify: `app/db/schema.ts:130-142` (`importItem`)
- Create: `drizzle/0006_<generated-name>.sql` (via `drizzle-kit generate`)
- Modify: `app/lib/import.server.ts:21-50` (`attachWork`), `:52-92` (`processBatch`), `:112-114` (`retryItem`)
- Test: `tests/import.test.ts`

**Interfaces:**
- Consumes: `Resolution.unavailable` from Task 5.
- Produces: `importItem.unavailableProviders` (`text("unavailable_providers")`, nullable, holds a JSON array of provider-name strings); `processBatch` stats `{ auto, duplicate, needsReview, unresolved, requeued, degraded }`.

- [ ] **Step 1: Add the column to the schema**

In `app/db/schema.ts`, add one field to `importItem` after `error` (line 140):

```ts
  error: text("error"),
  unavailableProviders: text("unavailable_providers"),
```

- [ ] **Step 2: Generate the migration**

Run: `npx drizzle-kit generate`
Expected: writes `drizzle/0006_<name>.sql` containing `ALTER TABLE \`import_item\` ADD \`unavailable_providers\` text;` and appends an entry to `drizzle/meta/_journal.json`.

Verify with: `cat drizzle/0006_*.sql`
Expected: exactly the one `ALTER TABLE` statement above. If the generated file contains anything else, stop and report it — the schema has drifted and the extra statements need review before they ship.

- [ ] **Step 3: Update the existing stats assertions**

`tests/import.test.ts` lines 36, 42 and 70 use `toEqual` on the stats object and must gain the two new keys:

```ts
expect(stats).toEqual({ auto: 2, duplicate: 0, needsReview: 0, unresolved: 1, requeued: 0, degraded: 0 });
```

```ts
expect(again).toEqual({ auto: 0, duplicate: 0, needsReview: 0, unresolved: 0, requeued: 0, degraded: 0 });
```

```ts
expect(stats).toEqual({ auto: 1, duplicate: 0, needsReview: 0, unresolved: 1, requeued: 0, degraded: 0 });
```

- [ ] **Step 4: Write the failing tests**

Add to the imports in `tests/import.test.ts`:

```ts
import { ProviderUnavailableError } from "../app/providers/http.server";
```

Append:

```ts
function outageProvider(name = "googlebooks"): MetadataProvider {
  return {
    name,
    async searchWorks() { throw new ProviderUnavailableError(name, 30_000, `${name} cooling down`); },
    async lookupByIsbn() { throw new ProviderUnavailableError(name, 30_000, `${name} cooling down`); },
  };
}

test("an item blocked by an outage stays pending and is retried by a later run", async () => {
  const db = createTestDb();
  const line = '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);

  const first = await processBatch(db, batchId, [outageProvider()]);
  expect(first.requeued).toBe(1);
  expect(first.unresolved).toBe(0);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("pending");
  expect(JSON.parse(item.unavailableProviders!)).toEqual(["googlebooks"]);

  const second = await processBatch(db, batchId, [provider]);
  expect(second.auto).toBe(1);
  const [after] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(after.status).toBe("auto");
  expect(after.unavailableProviders).toBeNull();
});

test("a needs_review produced during an outage is kept and flagged", async () => {
  const db = createTestDb();
  const line = '{"title":"Dune / F. H.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);
  const nearMatch: MetadataProvider = {
    name: "openlibrary",
    async searchWorks() {
      return [{ provider: "openlibrary", externalId: "OL2", title: "Dune Messiah", authors: ["Frank Herbert"], isbns: [] }];
    },
    async lookupByIsbn() { return null; },
  };
  const stats = await processBatch(db, batchId, [outageProvider(), nearMatch]);
  expect(stats.needsReview).toBe(1);
  expect(stats.degraded).toBe(1);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("needs_review");
  expect(JSON.parse(item.unavailableProviders!)).toEqual(["googlebooks"]);
  expect(item.candidates).not.toBeNull();
});

test("an auto match during an outage is not flagged", async () => {
  const db = createTestDb();
  const line = '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);
  const stats = await processBatch(db, batchId, [outageProvider(), provider]);
  expect(stats.auto).toBe(1);
  expect(stats.degraded).toBe(0);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("auto");
  expect(item.unavailableProviders).toBeNull();
});

test("a genuine miss with no outage is still unresolved", async () => {
  const db = createTestDb();
  const line = '{"title":"Nothing Matches This.","authors":[],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);
  const stats = await processBatch(db, batchId, [provider]);
  expect(stats.unresolved).toBe(1);
  expect(stats.requeued).toBe(0);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("unresolved");
  expect(item.unavailableProviders).toBeNull();
});

test("retryItem clears the outage flag", async () => {
  const db = createTestDb();
  const line = '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';
  const { batchId } = createBatchFromJsonl(db, line);
  await processBatch(db, batchId, [outageProvider()]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  retryItem(db, item.id);
  const [after] = db.select().from(importItem).where(eq(importItem.id, item.id)).all();
  expect(after.status).toBe("pending");
  expect(after.unavailableProviders).toBeNull();
});
```

- [ ] **Step 5: Run them to verify they fail**

Run: `npx vitest run tests/import.test.ts`
Expected: FAIL — `stats.requeued` is `undefined`, and the item is `unresolved` rather than `pending`.

- [ ] **Step 6: Update `app/lib/import.server.ts`**

In `attachWork`, clear any stale flag when an item finally lands (the `db.update(importItem).set({...})` at lines 42-47):

```ts
    db.update(importItem).set({
      workId,
      status: finalStatus === "auto" && isDuplicate ? "duplicate" : finalStatus,
      method,
      unavailableProviders: null,
      updatedAt: new Date().toISOString(),
    }).where(eq(importItem.id, itemId)).run();
```

Replace `processBatch`'s signature, stats object and per-item branch (lines 52-85):

```ts
export async function processBatch(
  db: Db,
  batchId: number,
  providers: MetadataProvider[],
): Promise<{
  auto: number; duplicate: number; needsReview: number;
  unresolved: number; requeued: number; degraded: number;
}> {
  const [run] = db.insert(jobRun).values({ type: "import" }).returning().all();
  db.update(importBatch).set({ status: "processing" }).where(eq(importBatch.id, batchId)).run();
  const stats = { auto: 0, duplicate: 0, needsReview: 0, unresolved: 0, requeued: 0, degraded: 0 };

  const pending = db.select().from(importItem)
    .where(and(eq(importItem.batchId, batchId), eq(importItem.status, "pending"))).all();

  for (const item of pending) {
    try {
      const record = JSON.parse(item.raw) as SjplRecord;
      const resolution = await resolveSjplRecord(record, providers);
      const outage = resolution.unavailable.length
        ? JSON.stringify(resolution.unavailable.map((u) => u.provider))
        : null;
      if (resolution.kind === "auto") {
        const dup = attachWork(db, item.id, resolution.candidate, "auto", resolution.method);
        dup ? stats.duplicate++ : stats.auto++;
      } else if (resolution.kind === "needs_review") {
        db.update(importItem).set({
          status: "needs_review",
          candidates: JSON.stringify(resolution.candidates),
          unavailableProviders: outage,
        }).where(eq(importItem.id, item.id)).run();
        stats.needsReview++;
        if (outage) stats.degraded++;
      } else if (outage) {
        // Not a real miss — a provider was down. Leave it pending so a later run retries it.
        db.update(importItem).set({
          unavailableProviders: outage,
          updatedAt: new Date().toISOString(),
        }).where(eq(importItem.id, item.id)).run();
        stats.requeued++;
      } else {
        db.update(importItem).set({
          status: "unresolved",
          error: resolution.error ?? null,
          unavailableProviders: null,
        }).where(eq(importItem.id, item.id)).run();
        stats.unresolved++;
      }
    } catch (e) {
      db.update(importItem).set({ status: "unresolved", error: String(e), updatedAt: new Date().toISOString() })
        .where(eq(importItem.id, item.id)).run();
      stats.unresolved++;
    }
  }
```

The rest of the function — the batch and `jobRun` updates and the `return stats` — is unchanged.

Update `retryItem` at line 112:

```ts
export function retryItem(db: Db, itemId: number): void {
  db.update(importItem)
    .set({ status: "pending", error: null, unavailableProviders: null })
    .where(eq(importItem.id, itemId)).run();
}
```

- [ ] **Step 7: Run the tests and typecheck**

Run: `npx vitest run tests/import.test.ts && npm run typecheck`
Expected: PASS, including all pre-existing tests.

- [ ] **Step 8: Commit**

```bash
git add app/db/schema.ts drizzle/ app/lib/import.server.ts tests/import.test.ts
git commit -m "feat: an import item blocked by an outage stays pending

An unresolved outcome caused only by a provider being down is not a real
miss. It keeps its pending status so a later run retries it, and a
needs_review built during an outage is flagged rather than silently kept.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 7: The batch page explains the outage and offers a bulk retry

**Files:**
- Modify: `app/routes/_app.import_.$batchId.tsx` — loader (`:15-36`), action (`:38-66`), item render (`:113`), component (`:90-139`)
- Test: `tests/routes.import.test.ts`

**Interfaces:**
- Consumes: `importItem.unavailableProviders` and the `processBatch` stats from Task 6; `providerLabels` from Task 1.
- Produces: loader returns `{ items, batchId, outage }` where `outage` is `{ providers: string[]; requeued: number; degraded: number }`, and each item gains `unavailableNames: string[]`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/routes.import.test.ts`:

```ts
test("the batch loader summarises an outage and retry_degraded clears it", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const { eq } = await import("drizzle-orm");
  const db = getDb();

  const { batchId } = createBatchFromJsonl(
    db,
    '{"title":"Outage Book.","authors":[],"isbns":[],"series":[]}',
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem)
    .set({ status: "needs_review", unavailableProviders: JSON.stringify(["googlebooks"]) })
    .where(eq(importItem.id, item.id)).run();

  const { loader, action } = await import("../app/routes/_app.import_.$batchId");
  const data = await (loader as any)({
    request: await authedRequest(`http://x/import/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.outage).toEqual({ providers: ["googlebooks"], requeued: 0, degraded: 1 });
  expect(data.items[0].unavailableNames).toEqual(["googlebooks"]);

  const form = new FormData();
  form.set("intent", "retry_degraded");
  await (action as any)({
    request: await authedRequest(`http://x/import/${batchId}`, { method: "POST", body: form }),
    params: { batchId: String(batchId) },
  });
  const [after] = db.select().from(importItem).where(eq(importItem.id, item.id)).all();
  expect(after.unavailableProviders).toBeNull();
});

test("the batch loader reports no outage when nothing is flagged", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { createBatchFromJsonl } = await import("../app/lib/import.server");
  const db = getDb();
  const { batchId } = createBatchFromJsonl(db, '{"title":"Clean Book.","authors":[],"isbns":[],"series":[]}');

  const { loader } = await import("../app/routes/_app.import_.$batchId");
  const data = await (loader as any)({
    request: await authedRequest(`http://x/import/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.outage).toEqual({ providers: [], requeued: 0, degraded: 0 });
});
```

Note the first test's `retry_degraded` runs a real `processBatch` against the default providers. `tests/routes.import.test.ts` does not set `FIXTURE_PROVIDERS`, so add it to that file's `beforeAll` block alongside the other env vars to keep the suite off the network:

```ts
  process.env.FIXTURE_PROVIDERS = "1";
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/routes.import.test.ts`
Expected: FAIL — `expected undefined to deeply equal { providers: [...] }`; the loader has no `outage`, and `retry_degraded` is rejected as a bad intent.

- [ ] **Step 3: Update the loader**

Replace lines 15-36 of `app/routes/_app.import_.$batchId.tsx`:

```ts
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const items = db.select().from(importItem)
    .where(eq(importItem.batchId, Number(params.batchId))).all()
    .map((i) => {
      let display: string;
      try {
        display = parseSjplTitle((JSON.parse(i.raw).title as string) ?? "(untitled)");
      } catch {
        display = i.raw.slice(0, 80);
      }
      let candidateList: WorkCandidate[];
      try {
        candidateList = i.candidates ? (JSON.parse(i.candidates) as WorkCandidate[]) : [];
      } catch {
        candidateList = [];
      }
      let unavailableNames: string[];
      try {
        unavailableNames = i.unavailableProviders ? (JSON.parse(i.unavailableProviders) as string[]) : [];
      } catch {
        unavailableNames = [];
      }
      return { ...i, display, candidateList, unavailableNames };
    });

  const names = new Set<string>();
  const outage = { providers: [] as string[], requeued: 0, degraded: 0 };
  for (const i of items) {
    if (!i.unavailableNames.length) continue;
    for (const n of i.unavailableNames) names.add(n);
    if (i.status === "pending") outage.requeued++;
    else outage.degraded++;
  }
  outage.providers = [...names];

  return { items, batchId: params.batchId, outage };
}
```

- [ ] **Step 4: Add the `retry_degraded` intent**

Change the drizzle import on line 1:

```ts
import { and, eq, isNotNull } from "drizzle-orm";
```

Add the branch to the action, before the final `else`:

```ts
  } else if (intent === "retry_degraded") {
    db.update(importItem).set({
      status: "pending", error: null, candidates: null, unavailableProviders: null,
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(importItem.batchId, Number(params.batchId)),
      isNotNull(importItem.unavailableProviders),
    )).run();
    await processBatch(db, Number(params.batchId), getProviders(db));
  } else {
```

Note `retry_degraded` carries no `itemId`, so it must be placed as its own branch rather than folded into the `retry` case.

- [ ] **Step 5: Render the banner and the per-item note**

Add to the imports:

```ts
import { providerLabels } from "../providers/outage";
```

Change the component's destructuring on line 91:

```tsx
  const { items, batchId, outage } = useLoaderData<typeof loader>();
```

Insert the banner immediately after `<PageHeader title={...} />` (line 95):

```tsx
      {outage.providers.length ? (
        <div className="mb-6 rounded-xl bg-white p-3 text-sm shadow-raised dark:bg-gray-900 dark:shadow-raised-dark">
          <p className="text-amber-600 dark:text-amber-400">
            {providerLabels(outage.providers)} {outage.providers.length === 1 ? "was" : "were"}{" "}
            unavailable during the last run.
          </p>
          <p className="mt-1 text-gray-500 dark:text-gray-400">
            {outage.requeued
              ? `${outage.requeued} item${outage.requeued === 1 ? "" : "s"} will be retried automatically. `
              : ""}
            {outage.degraded
              ? `${outage.degraded} resolved from the remaining sources only.`
              : ""}
          </p>
          <Form method="post" className="mt-2">
            <input type="hidden" name="intent" value="retry_degraded" />
            <Button type="submit" variant="secondary" size="sm">
              Retry {outage.requeued + outage.degraded}{" "}
              item{outage.requeued + outage.degraded === 1 ? "" : "s"}
            </Button>
          </Form>
        </div>
      ) : null}
```

Add the per-item note after line 113's `error` note:

```tsx
                      {i.error ? <em className="ml-2 text-red-600 dark:text-red-400"> — {i.error}</em> : null}
                      {i.unavailableNames.length ? (
                        <em className="ml-2 text-amber-600 dark:text-amber-400">
                          {" "}— {providerLabels(i.unavailableNames)} unavailable
                        </em>
                      ) : null}
```

- [ ] **Step 6: Run the tests and typecheck**

Run: `npx vitest run tests/routes.import.test.ts && npm run typecheck`
Expected: PASS, no type errors.

- [ ] **Step 7: Run the whole suite**

Run: `npm test`
Expected: PASS. If `tests/releases.test.ts` or `tests/import.test.ts` fail on a stats `toEqual`, a key added in Task 2 or Task 6 was missed — fix the assertion, do not change the stats shape.

- [ ] **Step 8: Commit**

```bash
git add app/routes/_app.import_.\$batchId.tsx tests/routes.import.test.ts
git commit -m "feat: explain a provider outage on the import batch page

Names the provider that was down, splits the affected items into
auto-retried and kept-but-degraded, and offers one button to retry both.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 8: Update the ROADMAP backlog

**Files:**
- Modify: `ROADMAP.md:48-49`

- [ ] **Step 1: Replace the two backlog lines**

Delete lines 48 and 49 (the silent-degradation line and the no-recovery-probe line) — both are now implemented. Replace them with one line recording what was deliberately left:

```markdown
- Provider cooldown state is per-process and in-memory, so it does not survive a restart and is not shared between the web process and any future worker. Fine for a single-user single-process app; revisit if the release sweep ever moves out of process.
```

Leave line 45 (the foreground retry ladder) untouched — it is still open, and this work did not shorten the ladder.

- [ ] **Step 2: Verify the diff**

Run: `git diff ROADMAP.md`
Expected: two lines removed, one added, nothing else touched.

- [ ] **Step 3: Commit**

```bash
git add ROADMAP.md
git commit -m "docs: clear the two provider-degradation backlog lines

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Verification

After Task 8, before opening a PR:

- [ ] `npm test` — full suite green
- [ ] `npm run typecheck` — clean
- [ ] `npx playwright test` — the e2e suite still passes (a worktree needs its own `npm ci` first)
- [ ] Manual check: start the app, open a series, click "Find missing books" with the network offline, confirm the notice names a provider rather than saying "Couldn't reach the metadata provider"
