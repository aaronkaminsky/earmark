import { and, eq, gt } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { providerCache } from "../db/schema";

const lastCall = new Map<string, number>();
const cooldownUntil = new Map<string, number>();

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
    cooldownMs?: number;
  } = {},
): Promise<unknown> {
  const {
    ttlSeconds = 60 * 60 * 24 * 7,
    minIntervalMs = 1000,
    fetchUrl,
    retryDelaysMs = [2000, 8000, 30000],
    timeoutMs = 10_000,
    cooldownMs = 5 * 60_000,
  } = opts;
  const now = new Date().toISOString();
  const hit = db.select().from(providerCache)
    .where(and(eq(providerCache.provider, provider), eq(providerCache.key, url), gt(providerCache.expiresAt, now)))
    .get();
  if (hit) return JSON.parse(hit.payload);

  const coolingFor = (cooldownUntil.get(provider) ?? 0) - Date.now();
  if (coolingFor > 0) {
    throw new Error(`${provider} cooling down for ${Math.ceil(coolingFor / 1000)}s after a recent failure`);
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
      cooldownUntil.set(provider, Date.now() + cooldownMs);
      throw e;
    }
    if (res.status !== 429 || attempt >= retryDelaysMs.length) break;
    await res.body?.cancel();
    await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
  }
  if (!res.ok) {
    if (res.status === 429 || res.status >= 500) {
      cooldownUntil.set(provider, Date.now() + cooldownMs);
    }
    await res.body?.cancel().catch(() => {});
    throw new Error(`${provider} ${res.status} for ${url}`);
  }
  const json = await res.json();
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  db.insert(providerCache)
    .values({ provider, key: url, payload: JSON.stringify(json), expiresAt })
    .onConflictDoUpdate({ target: [providerCache.provider, providerCache.key], set: { payload: JSON.stringify(json), expiresAt } })
    .run();
  return json;
}
