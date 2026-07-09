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
