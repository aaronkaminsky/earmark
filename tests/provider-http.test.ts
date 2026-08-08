import { afterEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { cachedFetchJson } from "../app/providers/http.server";

// http.server.ts holds module-level state (lastCall, cooldownUntil) that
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
  await expect(cachedFetchJson(db, "test", "https://x/2", { minIntervalMs: 0, cooldownMs: 0 })).rejects.toThrow("500");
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
  await expect(cachedFetchJson(db, "test", "https://x/4", { minIntervalMs: 0, retryDelaysMs: [0, 0], cooldownMs: 0 }))
    .rejects.toThrow("429");
  expect(always429).toHaveBeenCalledTimes(3);

  const once500 = vi.fn().mockResolvedValue(new Response("no", { status: 500 }));
  vi.stubGlobal("fetch", once500);
  await expect(cachedFetchJson(db, "test", "https://x/5", { minIntervalMs: 0, retryDelaysMs: [0], cooldownMs: 0 }))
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
    cachedFetchJson(db, "cancel-429", "https://x/c2", { minIntervalMs: 0, retryDelaysMs: [0], cooldownMs: 0 }),
  ).rejects.toThrow("429");
  // Once per retry, plus once on the final failing exit.
  expect(cancel429).toHaveBeenCalledTimes(2);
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
