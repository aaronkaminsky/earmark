import { afterEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { cachedFetchJson } from "../app/providers/http.server";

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
  await expect(cachedFetchJson(db, "test", "https://x/2", { minIntervalMs: 0 })).rejects.toThrow("500");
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
  await expect(cachedFetchJson(db, "test", "https://x/4", { minIntervalMs: 0, retryDelaysMs: [0, 0] }))
    .rejects.toThrow("429");
  expect(always429).toHaveBeenCalledTimes(3);

  const once500 = vi.fn().mockResolvedValue(new Response("no", { status: 500 }));
  vi.stubGlobal("fetch", once500);
  await expect(cachedFetchJson(db, "test", "https://x/5", { minIntervalMs: 0, retryDelaysMs: [0] }))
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
