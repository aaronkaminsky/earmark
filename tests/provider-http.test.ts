import { afterEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { cachedFetchJson, cachedPostJson, ProviderAuthError, ProviderUnavailableError, UnavailableProviders } from "../app/providers/http.server";

// http.server.ts holds module-level state (lastCall, cooldownUntil, cooldownStrikes) that
// vi.unstubAllGlobals() does not reset. Every cooldown test below therefore
// uses its own provider name, and this file must run in order, unshuffled
// and unparallelised, or state from one test will leak into another.
afterEach(() => vi.unstubAllGlobals());

test("fetches once, then serves from cache", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: 1 })));
  vi.stubGlobal("fetch", fetchMock);
  const a = await cachedFetchJson(db, "test", "https://x/1", { minIntervalMs: 0 });
  const b = await cachedFetchJson(db, "test", "https://x/1", { minIntervalMs: 0 });
  expect(a).toEqual({ ok: 1 });
  expect(b).toEqual({ ok: 1 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("throws on non-2xx and caches nothing", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 500 })));
  await expect(cachedFetchJson(db, "test", "https://x/2", { minIntervalMs: 0, cooldownLadderMs: [0] })).rejects.toThrow("500");
  expect(db.$client.prepare("SELECT count(*) c FROM provider_cache").get()).toMatchObject({ c: 0 });
});

test("retries 429 with backoff then succeeds", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response("slow down", { status: 429 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 2 })));
  vi.stubGlobal("fetch", fetchMock);
  const out = await cachedFetchJson(db, "test", "https://x/3", { minIntervalMs: 0, retryDelaysMs: [0] });
  expect(out).toEqual({ ok: 2 });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("gives up after retries exhausted and does not retry non-429", async () => {
  const db = createTestDb();
  const always429 = vi.fn().mockResolvedValue(new Response("no", { status: 429 }));
  vi.stubGlobal("fetch", always429);
  await expect(cachedFetchJson(db, "test", "https://x/4", { minIntervalMs: 0, retryDelaysMs: [0, 0], cooldownLadderMs: [0] }))
    .rejects.toThrow("429");
  expect(always429).toHaveBeenCalledTimes(3);

  const once500 = vi.fn().mockResolvedValue(new Response("no", { status: 500 }));
  vi.stubGlobal("fetch", once500);
  await expect(cachedFetchJson(db, "test", "https://x/5", { minIntervalMs: 0, retryDelaysMs: [0], cooldownLadderMs: [0] }))
    .rejects.toThrow("500");
  expect(once500).toHaveBeenCalledTimes(1);
});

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
    cachedFetchJson(db, "cancel-429", "https://x/c2", { minIntervalMs: 0, retryDelaysMs: [0], cooldownLadderMs: [0] }),
  ).rejects.toThrow("429");
  // Once per retry, plus once on the final failing exit.
  expect(cancel429).toHaveBeenCalledTimes(2);
});

test("the cooldown is set before the response body is cancelled", async () => {
  const db = createTestDb();
  let releaseCancel!: () => void;
  let cancelEntered!: () => void;
  const cancelStarted = new Promise<void>((r) => { cancelEntered = r; });
  const cancel = vi.fn().mockImplementation(() => {
    cancelEntered();
    return new Promise<void>((r) => { releaseCancel = r; });
  });
  const failing = () => {
    const res = new Response("boom", { status: 500 });
    Object.defineProperty(res, "body", { value: { cancel }, configurable: true });
    return res;
  };
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => failing()));

  const firstCall = cachedFetchJson(db, "ordering", "https://x/order1", { minIntervalMs: 0 });
  await cancelStarted;

  // The first call's body-cancel is still pending. If the cooldown were only
  // set after that await resolves, this concurrent call for the same
  // provider would slip through and hit fetch again.
  const shouldNotRun = vi.fn();
  vi.stubGlobal("fetch", shouldNotRun);
  const err = await cachedFetchJson(db, "ordering", "https://x/order2", { minIntervalMs: 0 })
    .catch((e) => e as ProviderUnavailableError);
  expect(err).toBeInstanceOf(ProviderUnavailableError);
  expect((err as ProviderUnavailableError).message).toMatch(/cooling down/i);
  expect(shouldNotRun).not.toHaveBeenCalled();

  releaseCancel();
  await expect(firstCall).rejects.toThrow("500");
});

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
    cachedFetchJson(db, "cool-expiry", "https://x/h1", { minIntervalMs: 0, cooldownLadderMs: [0] }),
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

test("cooling one provider leaves another provider callable", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
  await expect(cachedFetchJson(db, "iso-a", "https://x/j1", { minIntervalMs: 0 })).rejects.toThrow("500");

  const other = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: 1 })));
  vi.stubGlobal("fetch", other);
  expect(await cachedFetchJson(db, "iso-b", "https://x/j2", { minIntervalMs: 0 })).toEqual({ ok: 1 });
  expect(other).toHaveBeenCalledTimes(1);
});

test("a 429 that is retried into a success leaves no cooldown behind", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response("slow down", { status: 429 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 2 })));
  vi.stubGlobal("fetch", fetchMock);
  const out = await cachedFetchJson(db, "pin-429", "https://x/k1", { minIntervalMs: 0, retryDelaysMs: [0] });
  expect(out).toEqual({ ok: 2 });

  const after = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: 3 })));
  vi.stubGlobal("fetch", after);
  expect(await cachedFetchJson(db, "pin-429", "https://x/k2", { minIntervalMs: 0 })).toEqual({ ok: 3 });
  expect(after).toHaveBeenCalledTimes(1);
});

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
  expect((err as ProviderUnavailableError).retryAfterMs).toBe(30_000);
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
  expect((err as ProviderUnavailableError).provider).toBe("typed-skip");
  expect((err as ProviderUnavailableError).retryAfterMs).toBeGreaterThan(0);
  expect((err as ProviderUnavailableError).retryAfterMs).toBeLessThanOrEqual(30_000);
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
  const err = await cachedPostJson(db, "post-auth", "https://x/gql", { q: 1 }, { minIntervalMs: 0 }).catch((e) => e) as ProviderAuthError;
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

test("concurrent calls to one provider are spaced by minIntervalMs", async () => {
  const db = createTestDb();
  const times: number[] = [];
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => {
    times.push(Date.now());
    return new Response(JSON.stringify({ ok: 1 }));
  }));
  // A warm-up call makes lastCall recent, so both concurrent callers below have to wait.
  await cachedFetchJson(db, "throttle-race", "https://x/t0", { minIntervalMs: 200 });
  times.length = 0;
  await Promise.all([
    cachedFetchJson(db, "throttle-race", "https://x/t1", { minIntervalMs: 200 }),
    cachedFetchJson(db, "throttle-race", "https://x/t2", { minIntervalMs: 200 }),
  ]);
  expect(times).toHaveLength(2);
  expect(times[1] - times[0]).toBeGreaterThanOrEqual(190);
});

test("POST cacheOnly returns null on a miss without fetching, and the payload on a hit", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ data: 7 })));
  vi.stubGlobal("fetch", fetchMock);
  expect(await cachedPostJson(db, "post-cacheonly", "https://x/gql", { q: 1 }, { minIntervalMs: 0, cacheOnly: true })).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  await cachedPostJson(db, "post-cacheonly", "https://x/gql", { q: 1 }, { minIntervalMs: 0 });
  expect(await cachedPostJson(db, "post-cacheonly", "https://x/gql", { q: 1 }, { minIntervalMs: 0, cacheOnly: true }))
    .toEqual({ data: 7 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("POST cacheOnly serves an expired row without fetching; a normal call refetches it", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ data: "old" })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ data: "new" })));
  vi.stubGlobal("fetch", fetchMock);
  await cachedPostJson(db, "post-cacheonly-stale", "https://x/gql", { q: 1 }, { minIntervalMs: 0 });
  db.$client.prepare("UPDATE provider_cache SET expires_at = ? WHERE provider = ?")
    .run(new Date(Date.now() - 60_000).toISOString(), "post-cacheonly-stale");
  expect(await cachedPostJson(db, "post-cacheonly-stale", "https://x/gql", { q: 1 }, { minIntervalMs: 0, cacheOnly: true }))
    .toEqual({ data: "old" });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  // positive control: without cacheOnly the expired row is a miss and refetches
  expect(await cachedPostJson(db, "post-cacheonly-stale", "https://x/gql", { q: 1 }, { minIntervalMs: 0 }))
    .toEqual({ data: "new" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("POST cacheOnly during a cooldown is a miss, not a throw, and waits on no throttle", async () => {
  const db = createTestDb();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("no", { status: 500 })));
  await expect(cachedPostJson(db, "post-cacheonly-cool", "https://x/gql", { q: 1 },
    { minIntervalMs: 0, retryDelaysMs: [], cooldownLadderMs: [60_000] })).rejects.toThrow("500");
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const t0 = Date.now();
  expect(await cachedPostJson(db, "post-cacheonly-cool", "https://x/gql", { q: 2 }, { minIntervalMs: 5_000, cacheOnly: true })).toBeNull();
  expect(Date.now() - t0).toBeLessThan(1_000);
  expect(fetchMock).not.toHaveBeenCalled();
  // positive control: the same call without cacheOnly is refused by the cooldown
  await expect(cachedPostJson(db, "post-cacheonly-cool", "https://x/gql", { q: 2 }, { minIntervalMs: 0 })).rejects.toThrow(/cooling down/i);
});
