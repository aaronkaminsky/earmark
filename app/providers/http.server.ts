import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { providerCache } from "../db/schema";
import type { UnavailableProvider } from "./outage";

/** How the app waits its turn. Tests of what is asked, not how fast, replace `wait` so they needn't sit through it. */
export const pacing = { wait: (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)) };

/** Waits before asking a busy (429) source again: one short one while somebody is waiting for the page, or a job's longer ones. */
const BRIEF_RETRIES_MS = [2000];
const PATIENT_RETRIES_MS = [2000, 8000, 30000];
const patience = new AsyncLocalStorage<true>();

/** Wraps a background job or a bulk lookup, so that every request made inside it waits out a busy source. */
export const patient = <A extends unknown[], R>(job: (...args: A) => Promise<R>) =>
  (...args: A): Promise<R> => patience.run(true, () => job(...args));

const lastCall = new Map<string, number>();
const cooldownUntil = new Map<string, number>();
const cooldownStrikes = new Map<string, number>();

/** True while the provider is in a failure cooldown (a cache hit can still be served during one). */
export function isCoolingDown(provider: string): boolean {
  return (cooldownUntil.get(provider) ?? 0) > Date.now();
}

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

/** The provider rejected our credentials (401/403). Not transient: it cools down for hours. */
export class ProviderAuthError extends ProviderUnavailableError {
  constructor(provider: string, retryAfterMs: number, message: string) {
    super(provider, retryAfterMs, message);
    this.name = "ProviderAuthError";
  }
}

const AUTH_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const USER_AGENT = "Earmark (+https://github.com/aaronkaminsky/earmark)";

type RequestOpts = {
  ttlSeconds?: number;
  minIntervalMs?: number;
  retryDelaysMs?: number[];
  timeoutMs?: number;
  cooldownLadderMs?: number[];
};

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
  // Reserve the slot synchronously, so concurrent callers queue behind each other instead of
  // all reading the same lastCall and firing together.
  const next = Math.max((lastCall.get(provider) ?? 0) + minIntervalMs, Date.now());
  lastCall.set(provider, next);
  const wait = next - Date.now();
  if (wait > 0) await pacing.wait(wait);
}

async function cachedRequestJson(
  db: Db,
  provider: string,
  cacheKey: string,
  requestUrl: string,
  init: RequestInit,
  opts: RequestOpts & { logUrl: string; authIsOutage?: boolean; rejectBody?: (json: unknown) => string | null; cacheOnly?: boolean },
): Promise<unknown> {
  const {
    ttlSeconds = 60 * 60 * 24 * 7,
    minIntervalMs = 1000,
    retryDelaysMs = patience.getStore() ? PATIENT_RETRIES_MS : BRIEF_RETRIES_MS,
    timeoutMs = 10_000,
    cooldownLadderMs = [30_000, 120_000, 300_000],
    logUrl,
    authIsOutage,
    rejectBody,
    cacheOnly,
  } = opts;
  const now = new Date().toISOString();
  // Cache-only callers (page loads) take any cached row, expired or not: a stale answer is still
  // the right thing to display, and they never wait on the network or trip a cooldown.
  const hit = db.select().from(providerCache)
    .where(and(eq(providerCache.provider, provider), eq(providerCache.key, cacheKey),
      cacheOnly ? undefined : gt(providerCache.expiresAt, now)))
    .get();
  if (hit) return JSON.parse(hit.payload);
  if (cacheOnly) return null;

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
      res = await fetch(requestUrl, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      const retryAfterMs = coolDown(provider, cooldownLadderMs);
      throw new ProviderUnavailableError(provider, retryAfterMs, `${provider} request failed: ${e}`, { cause: e });
    }
    if (res.status !== 429 || attempt >= retryDelaysMs.length) break;
    await res.body?.cancel();
    await pacing.wait(retryDelaysMs[attempt]);
  }
  if (!res.ok) {
    if (authIsOutage && (res.status === 401 || res.status === 403)) {
      await res.body?.cancel().catch(() => {});
      cooldownUntil.set(provider, Date.now() + AUTH_COOLDOWN_MS);
      throw new ProviderAuthError(provider, AUTH_COOLDOWN_MS, `${provider} rejected the credentials (${res.status})`);
    }
    const providerFault = res.status === 429 || res.status >= 500;
    const retryAfterMs = providerFault ? coolDown(provider, cooldownLadderMs) : undefined;
    await res.body?.cancel().catch(() => {});
    const message = `${provider} ${res.status} for ${logUrl}`;
    if (retryAfterMs !== undefined) {
      throw new ProviderUnavailableError(provider, retryAfterMs, message);
    }
    throw new Error(message);
  }
  const json = await res.json();
  const rejected = rejectBody?.(json);
  if (rejected) throw new Error(`${provider}: ${rejected}`);
  cooldownUntil.delete(provider);
  cooldownStrikes.delete(provider);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  db.insert(providerCache)
    .values({ provider, key: cacheKey, payload: JSON.stringify(json), expiresAt })
    .onConflictDoUpdate({ target: [providerCache.provider, providerCache.key], set: { payload: JSON.stringify(json), expiresAt } })
    .run();
  return json;
}

export async function cachedFetchJson(
  db: Db, provider: string, url: string, opts: RequestOpts & { fetchUrl?: string; headers?: Record<string, string> } = {},
): Promise<unknown> {
  // `fetchUrl` and `headers` may carry an API key, so the cache key and error messages use `url` alone.
  return cachedRequestJson(db, provider, url, opts.fetchUrl ?? url, { headers: { "User-Agent": USER_AGENT, ...opts.headers } },
    { ...opts, logUrl: url, authIsOutage: !!opts.headers });
}

/**
 * POST variant for GraphQL. The cache key hashes the body, never the headers, so a credential
 * cannot land in provider_cache. 401/403 are outages (ProviderAuthError), and `rejectBody` lets
 * a caller refuse a 200 that carries errors so it is neither returned nor cached.
 */
export async function cachedPostJson(
  db: Db, provider: string, url: string, body: unknown,
  opts: RequestOpts & { headers?: Record<string, string>; rejectBody?: (json: unknown) => string | null; cacheOnly?: boolean } = {},
): Promise<unknown> {
  const payload = JSON.stringify(body);
  const cacheKey = `POST ${url} ${createHash("sha256").update(payload).digest("hex")}`;
  return cachedRequestJson(db, provider, cacheKey, url, {
    method: "POST",
    headers: { "User-Agent": USER_AGENT, "content-type": "application/json", ...opts.headers },
    body: payload,
  }, { ...opts, logUrl: url, authIsOutage: true });
}
