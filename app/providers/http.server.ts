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
    const retryAfterMs = providerFault ? coolDown(provider, cooldownLadderMs) : undefined;
    await res.body?.cancel().catch(() => {});
    const message = `${provider} ${res.status} for ${url}`;
    if (retryAfterMs !== undefined) {
      throw new ProviderUnavailableError(provider, retryAfterMs, message);
    }
    throw new Error(message);
  }
  const json = await res.json();
  cooldownUntil.delete(provider);
  cooldownStrikes.delete(provider);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  db.insert(providerCache)
    .values({ provider, key: url, payload: JSON.stringify(json), expiresAt })
    .onConflictDoUpdate({ target: [providerCache.provider, providerCache.key], set: { payload: JSON.stringify(json), expiresAt } })
    .run();
  return json;
}
