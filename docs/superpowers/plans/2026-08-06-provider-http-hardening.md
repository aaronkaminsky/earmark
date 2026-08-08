# Provider HTTP Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a rate-limited or hung metadata provider cost one bounded failure instead of ~45 seconds on every click.

**Architecture:** Three changes to the single function every provider call goes through, `cachedFetchJson` in `app/providers/http.server.ts`: a per-attempt request timeout, cancelling the response body on the failing exits, and an in-memory per-provider cooldown checked after the cache lookup.

**Tech Stack:** Node 24, Drizzle ORM over better-sqlite3, Vitest. No new dependencies.

Spec: `docs/superpowers/specs/2026-08-06-provider-http-hardening-design.md`

## Global Constraints

- **The cache lookup keeps winning.** The cooldown check runs *after* it, so a cooling provider still serves anything already cached. Cooldown suppresses network calls, not data.
- **Cool down only on failures about the provider, not the query:** network error or timeout, a 429 that exhausted the retry ladder, or a 5xx. **Not** other 4xx — a 404 is about the query.
- **A timeout is not retried.** It fails fast.
- **Do not change** the existing throttle, the retry ladder values, the cache write, the TTL, or the thrown message format (`` `${provider} ${res.status} for ${url}` ``). Existing tests assert on that message.
- **Never weaken an existing assertion.** One existing test needs `cooldownMs: 0` added so it keeps testing what it tests today; that is the only permitted edit to existing tests.
- **Style.** Match surrounding code: no comments on code you did not change, no type annotations beyond what the file already uses.
- **Commands.** `npm test`, `npm run typecheck`. Run from the worktree root.

---

### Task 1: Timeout and body cancellation

**Files:**
- Modify: `app/providers/http.server.ts` (the retry loop, `:27-35`)
- Test: `tests/provider-http.test.ts`

**Interfaces:**
- Produces: `cachedFetchJson(db, provider, url, opts)` gains `timeoutMs?: number` (default `10_000`). Task 2 adds `cooldownMs` to the same options object.

- [ ] **Step 1: Write the failing tests**

Add to `tests/provider-http.test.ts`. The file already imports `cachedFetchJson`, `createTestDb`, and `vi`, and has an `afterEach(() => vi.unstubAllGlobals())`.

```ts
test("a timeout rejects rather than hanging", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("The operation was aborted")));
    }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(
    cachedFetchJson(db, "timeout-test", "https://x/timeout", { minIntervalMs: 0, timeoutMs: 10 }),
  ).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("the response body is cancelled on the failing paths", async () => {
  const db = createTestDb();
  const cancel = vi.fn().mockResolvedValue(undefined);
  const failing = () => {
    const res = new Response("nope", { status: 500 });
    Object.defineProperty(res, "body", { value: { cancel }, configurable: true });
    return res;
  };
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => failing()));
  await expect(cachedFetchJson(db, "cancel-500", "https://x/c1", { minIntervalMs: 0 })).rejects.toThrow("500");
  expect(cancel).toHaveBeenCalledTimes(1);

  const cancel429 = vi.fn().mockResolvedValue(undefined);
  const rateLimited = () => {
    const res = new Response("no", { status: 429 });
    Object.defineProperty(res, "body", { value: { cancel: cancel429 }, configurable: true });
    return res;
  };
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => rateLimited()));
  await expect(
    cachedFetchJson(db, "cancel-429", "https://x/c2", { minIntervalMs: 0, retryDelaysMs: [0], cooldownMs: 0 }),
  ).rejects.toThrow("429");
  // Once per retry, plus once on the final failing exit.
  expect(cancel429).toHaveBeenCalledTimes(2);
});
```

The second test is the one that matters: today the final exit throws without cancelling, so the 500 case sees 0 calls and the 429 case sees 1 instead of 2.

`cooldownMs: 0` appears here because Task 2 adds that option; passing it now keeps this test correct after Task 2 lands. Until then it is an ignored extra property, which TypeScript accepts on an inline object only if the option exists — so **add `cooldownMs?: number` to the options type in this task**, even though nothing reads it until Task 2.

- [ ] **Step 2: Run the tests to verify they fail**

```bash
npm test -- tests/provider-http.test.ts
```

Expected: the timeout test FAILS (no `signal` is passed, so the mock never aborts and the promise hangs until vitest's timeout); the cancellation test FAILS on the call counts.

- [ ] **Step 3: Write the implementation**

In `app/providers/http.server.ts`, extend the options destructuring:

```ts
  const {
    ttlSeconds = 60 * 60 * 24 * 7,
    minIntervalMs = 1000,
    fetchUrl,
    retryDelaysMs = [2000, 8000, 30000],
    timeoutMs = 10_000,
  } = opts;
```

and the options type on the signature:

```ts
  opts: {
    ttlSeconds?: number;
    minIntervalMs?: number;
    fetchUrl?: string;
    retryDelaysMs?: number[];
    timeoutMs?: number;
    cooldownMs?: number;
  } = {},
```

Then the loop and the failing exit:

```ts
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    await throttle(provider, minIntervalMs);
    res = await fetch(fetchUrl ?? url, {
      headers: { "User-Agent": "did-I-read-that (personal tracker)" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status !== 429 || attempt >= retryDelaysMs.length) break;
    await res.body?.cancel();
    await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${provider} ${res.status} for ${url}`);
  }
```

A timeout rejects out of `fetch`, so it propagates without retrying — which is the intent. Do not wrap it in a try/catch in this task; Task 2 adds one to set the cooldown.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npm test -- tests/provider-http.test.ts
```

Expected: PASS, including all four pre-existing tests. The message format is unchanged, so the tests asserting `.rejects.toThrow("500")` and `("429")` must still pass — if one fails, read it before changing anything.

- [ ] **Step 5: Typecheck, full suite, commit**

```bash
npm run typecheck && npm test
git add app/providers/http.server.ts tests/provider-http.test.ts
git commit -m "fix: bound provider requests with a timeout and cancel bodies on failure"
```

---

### Task 2: Per-provider cooldown

**Files:**
- Modify: `app/providers/http.server.ts`
- Test: `tests/provider-http.test.ts`
- Modify: `ROADMAP.md`

**Interfaces:**
- Consumes: the `cooldownMs?: number` option added to the type in Task 1.
- Produces: `cachedFetchJson` throws immediately, without calling `fetch`, while the named provider is cooling. Default cooldown `5 * 60_000`.

- [ ] **Step 1: Note the state-leak hazard before writing anything**

`http.server.ts` holds module-level state (`lastCall`, and now `cooldownUntil`), and **every existing test in `tests/provider-http.test.ts` uses the provider name `"test"`**. `vi.unstubAllGlobals()` in `afterEach` resets the fetch stub but **not** module state, so a cooldown set by one test persists into the next.

Trace the file in order, because more than one test is affected:

| # | test | uses | effect |
|---|---|---|---|
| 1 | fetches once, then serves from cache | `"test"` | success, no cooldown |
| 2 | throws on non-2xx and caches nothing | `"test"` | 500 → **sets a cooldown on `"test"`** |
| 3 | retries 429 with backoff then succeeds | `"test"` | **would break** — blocked by test 2's cooldown |
| 4 | gives up after retries exhausted… | `"test"` | 429-exhaust sets a cooldown, so its own second (500) call **would break** |

Mitigations, all in the test file:

- Every new test in this task uses its **own** provider name.
- Test 2 gets `cooldownMs: 0` — it is the one that poisons test 3.
- Test 4 gets `cooldownMs: 0` on **both** of its `cachedFetchJson` calls — its first call would otherwise block its second.

Test 3 needs no change once test 2 stops setting a cooldown; it never triggers one itself.

- [ ] **Step 2: Write the failing tests**

```ts
test("a 429 that exhausts the ladder cools the provider down", async () => {
  const db = createTestDb();
  const always429 = vi.fn().mockResolvedValue(new Response("no", { status: 429 }));
  vi.stubGlobal("fetch", always429);
  await expect(
    cachedFetchJson(db, "cool-429", "https://x/d1", { minIntervalMs: 0, retryDelaysMs: [0] }),
  ).rejects.toThrow("429");
  expect(always429).toHaveBeenCalledTimes(2);

  const after = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: 1 })));
  vi.stubGlobal("fetch", after);
  await expect(
    cachedFetchJson(db, "cool-429", "https://x/d2", { minIntervalMs: 0 }),
  ).rejects.toThrow(/cooling down/i);
  expect(after).not.toHaveBeenCalled();
});

test("a 500 cools down but a 404 does not", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
  await expect(cachedFetchJson(db, "cool-500", "https://x/e1", { minIntervalMs: 0 })).rejects.toThrow("500");
  const afterServerError = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: 1 })));
  vi.stubGlobal("fetch", afterServerError);
  await expect(cachedFetchJson(db, "cool-500", "https://x/e2", { minIntervalMs: 0 })).rejects.toThrow(/cooling down/i);
  expect(afterServerError).not.toHaveBeenCalled();

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));
  await expect(cachedFetchJson(db, "cool-404", "https://x/f1", { minIntervalMs: 0 })).rejects.toThrow("404");
  const afterNotFound = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: 2 })));
  vi.stubGlobal("fetch", afterNotFound);
  expect(await cachedFetchJson(db, "cool-404", "https://x/f2", { minIntervalMs: 0 })).toEqual({ ok: 2 });
  expect(afterNotFound).toHaveBeenCalledTimes(1);
});

test("a cached value still serves while the provider is cooling", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ cached: true }))));
  expect(await cachedFetchJson(db, "cool-cache", "https://x/g1", { minIntervalMs: 0 })).toEqual({ cached: true });

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
  await expect(cachedFetchJson(db, "cool-cache", "https://x/g2", { minIntervalMs: 0 })).rejects.toThrow("500");

  const shouldNotRun = vi.fn();
  vi.stubGlobal("fetch", shouldNotRun);
  expect(await cachedFetchJson(db, "cool-cache", "https://x/g1", { minIntervalMs: 0 })).toEqual({ cached: true });
  expect(shouldNotRun).not.toHaveBeenCalled();
});

test("the cooldown expires", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
  await expect(
    cachedFetchJson(db, "cool-expiry", "https://x/h1", { minIntervalMs: 0, cooldownMs: 0 }),
  ).rejects.toThrow("500");

  const after = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: 3 })));
  vi.stubGlobal("fetch", after);
  expect(await cachedFetchJson(db, "cool-expiry", "https://x/h2", { minIntervalMs: 0 })).toEqual({ ok: 3 });
  expect(after).toHaveBeenCalledTimes(1);
});

test("a timeout cools the provider down", async () => {
  const db = createTestDb();
  const hanging = vi.fn().mockImplementation((_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("The operation was aborted")));
    }));
  vi.stubGlobal("fetch", hanging);
  await expect(
    cachedFetchJson(db, "cool-timeout", "https://x/i1", { minIntervalMs: 0, timeoutMs: 10 }),
  ).rejects.toThrow();

  const after = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: 4 })));
  vi.stubGlobal("fetch", after);
  await expect(cachedFetchJson(db, "cool-timeout", "https://x/i2", { minIntervalMs: 0 })).rejects.toThrow(/cooling down/i);
  expect(after).not.toHaveBeenCalled();
});
```

Note the cache-still-serves test relies on the cache being keyed by `(provider, url)`, so `g1` is cached while `g2` triggers the cooldown.

- [ ] **Step 3: Add `cooldownMs: 0` to the two existing tests that need it**

Per the table in Step 1:

- `"throws on non-2xx and caches nothing"` — add `cooldownMs: 0` to its single `cachedFetchJson` call.
- `"gives up after retries exhausted and does not retry non-429"` — add `cooldownMs: 0` to **both** of its `cachedFetchJson` calls.

Change nothing else in either test — not the assertions, not the call counts, not the provider names. If a *third* existing test turns out to need it, stop and report rather than editing further; it means the cooldown is firing somewhere the trace above did not predict.

- [ ] **Step 4: Run the tests to verify they fail**

```bash
npm test -- tests/provider-http.test.ts
```

Expected: the five new cooldown tests FAIL (nothing throws "cooling down"; the follow-up fetches happen). Tasks 1's tests and the four pre-existing tests still PASS.

- [ ] **Step 5: Write the implementation**

Add beside the existing `lastCall` map at the top of `app/providers/http.server.ts`:

```ts
const cooldownUntil = new Map<string, number>();
```

Destructure the new option:

```ts
    cooldownMs = 5 * 60_000,
```

After the cache lookup and before the retry loop:

```ts
  const coolingFor = (cooldownUntil.get(provider) ?? 0) - Date.now();
  if (coolingFor > 0) {
    throw new Error(`${provider} cooling down for ${Math.ceil(coolingFor / 1000)}s after a recent failure`);
  }
```

Wrap the fetch so a rejection sets the cooldown, and set it on the failing statuses:

```ts
    try {
      res = await fetch(fetchUrl ?? url, {
        headers: { "User-Agent": "did-I-read-that (personal tracker)" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      cooldownUntil.set(provider, Date.now() + cooldownMs);
      throw e;
    }
```

```ts
  if (!res.ok) {
    await res.body?.cancel();
    if (res.status === 429 || res.status >= 500) {
      cooldownUntil.set(provider, Date.now() + cooldownMs);
    }
    throw new Error(`${provider} ${res.status} for ${url}`);
  }
```

The cooldown is set only on the *final* failing exit, not on each retried 429 — a 429 that later succeeds must leave no cooldown behind. The existing test `"retries 429 with backoff then succeeds"` pins that.

- [ ] **Step 6: Run the tests to verify they pass**

```bash
npm test -- tests/provider-http.test.ts
```

Expected: PASS, all tests. Then the full suite:

```bash
npm run typecheck && npm test
```

Expected: PASS. Other test files exercise providers through `cachedFetchJson` — if one now fails because a cooldown leaked into it, **report it rather than editing that file**; it means a provider name is shared and the controller needs to decide.

- [ ] **Step 7: Amend the ROADMAP line**

`ROADMAP.md` currently reads:

```
- Provider fetches have no timeout (`app/providers/http.server.ts`), and the retry ladder runs in full even for a foreground button press — a rate-limited provider can make "Find missing books" hang for minutes. Consider an `AbortSignal.timeout` and a shortened ladder for foreground requests.
```

**Amend it, do not delete it** — only the timeout half shipped. Replace with:

```
- The provider retry ladder still runs in full on the first failure of a foreground button press (`app/providers/http.server.ts`). A timeout and a per-provider cooldown now bound the cost and stop it repeating, but the first rate-limited click still pays the full `[2s, 8s, 30s]` ladder. Consider a shortened ladder when the caller is a foreground request.
```

Leave every other backlog line untouched.

- [ ] **Step 8: Commit**

```bash
git add app/providers/http.server.ts tests/provider-http.test.ts ROADMAP.md
git commit -m "fix: cool a provider down after a failure instead of re-paying the ladder"
```

---

## Verification

From the worktree root:

```bash
npm run typecheck && npm test && npm run e2e
```

All three must pass. `app/providers/index.server.ts` returns `fixtureProvider()` under `FIXTURE_PROVIDERS=1`, and `app/providers/fixture.server.ts` returns literals without ever importing `http.server.ts` — so the e2e suite structurally cannot exercise this change. Run it anyway as a regression check on the rest of the app, not as coverage of this code.

Paste the real output — do not summarise it as "tests pass".
