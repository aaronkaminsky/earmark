# Hardening the provider HTTP layer

Date: 2026-08-06
Motivating measurement: a "Find missing books" click costs ~45s, every time, while Google Books is rate-limited

## Problem

`cachedFetchJson` (`app/providers/http.server.ts`) is the single path every metadata provider call
goes through. Three defects in it, all cheap to fix, combine into one user-visible symptom.

**1. No request timeout.** `fetch` is called with no `AbortSignal` (`:30`). Node's undici falls back
to its 300-second header and body timeouts, so a hung provider can occupy a request handler for
roughly five minutes. This matters more since PR #27, which put an ordinary-looking button
("Find missing books") in front of a synchronous provider call.

**2. The response body is leaked on the failing path.** The retry loop cancels the body only when
it is about to retry:

```ts
for (let attempt = 0; ; attempt++) {
  await throttle(provider, minIntervalMs);
  res = await fetch(fetchUrl ?? url, { headers: { ... } });
  if (res.status !== 429 || attempt >= retryDelaysMs.length) break;   // breaks without cancelling
  await res.body?.cancel();
  await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
}
if (!res.ok) throw new Error(`${provider} ${res.status} for ${url}`);  // body never consumed
```

Every non-2xx that is not a retried 429 — and every 429 that exhausts the ladder — throws with the
body neither read nor cancelled.

**3. Failures are never remembered, so the cost repeats forever.** A 429 that exhausts the ladder
throws, and nothing is written to `provider_cache`. The next call re-runs the whole ladder:
`[2000, 8000, 30000]` ms of sleeps plus four requests, per provider, per author.

PR #27 measured the real consequence against the live library: Google Books returns persistent 429s
when unkeyed (observed across three separate sessions, surviving the full ladder), and a
"Find missing books" click on a three-author series took **~45 seconds** — almost entirely Google
Books backoff. That cost is paid on every click, not just the first.

## Decisions

**Fail fast rather than retry a timeout.** A 10-second `AbortSignal.timeout` per attempt, and a
timeout is not retried. For a foreground button press a second 10-second wait is worse than an
honest failure, and PR #27's per-provider error handling in `checkFollow` means one provider timing
out no longer costs the others' results.

**Cool a provider down after a failure that is about the provider, not the query.** After a network
error or timeout, a 429 that exhausted the ladder, or a 5xx, the provider is skipped for **5
minutes** and calls to it throw immediately. Other 4xx do not trigger it — a 404 says something
about the query, not about provider health.

Five minutes is short enough that a recovering provider is retried without a restart, and long
enough that a page the user clicks repeatedly does not re-pay the ladder.

**The cooldown check runs after the cache lookup, not before.** A cooling provider must still serve
anything already cached; the cooldown suppresses network calls, not data.

**Keep the cooldown in memory, not in `provider_cache`.** Two reasons. `cachedFetchJson` returns
`JSON.parse(hit.payload)` directly, so a failure marker stored in that table would surface to
callers as though it were data — the table has no column to distinguish a negative entry. And
module state means restarting the app is a natural "try again now" lever, with no schema change and
no migration.

*Accepted cost:* the cooldown does not survive a restart and is per-process. For a single-user,
single-process app that is the right trade.

**Both new behaviours are configurable** (`timeoutMs`, `cooldownMs`) for the same reason
`retryDelaysMs` already is: the tests need to drive them without real waiting.

## Design

### `app/providers/http.server.ts`

A second module-level map beside the existing `lastCall`:

```ts
const cooldownUntil = new Map<string, number>();
```

`cachedFetchJson`'s options gain `timeoutMs` (default `10_000`) and `cooldownMs` (default
`5 * 60_000`).

Order of operations inside the function:

1. Cache lookup — unchanged, and still wins over everything.
2. **Cooldown check.** If `cooldownUntil.get(provider)` is in the future, throw immediately with a
   message naming the provider and the remaining seconds. No fetch, no throttle, no sleep.
3. The retry loop, with the fetch wrapped so a rejection (timeout or network error) sets the
   cooldown and rethrows.
4. On `!res.ok`: cancel the body, set the cooldown if the status is 429 or >= 500, then throw the
   same message as today.
5. Success path — unchanged.

The existing throttle, retry ladder, cache write and TTL behaviour are untouched.

### Test isolation

`http.server.ts` holds module-level state, and every existing test in
`tests/provider-http.test.ts` uses the provider name `"test"`. Adding a cooldown map would leak
across tests in that file: the "gives up after retries exhausted" test exhausts a 429 and then
asserts a fresh 500 call happens, which a cooldown would short-circuit.

Two mitigations, both in the test file rather than in production code:

- The new cooldown tests use their own provider names.
- The existing test that chains a 429 exhaustion into a 500 assertion passes `cooldownMs: 0`, so it
  keeps testing exactly what it tests today.

No existing assertion is changed or removed.

## Testing

`tests/provider-http.test.ts`:

- A timeout rejects, and the provider is then in cooldown.
- A 429 that exhausts the ladder puts the provider in cooldown; the next call throws **without
  calling fetch at all** (asserted on the mock's call count).
- A 500 puts the provider in cooldown; a 404 does **not** — the next call after a 404 still fetches.
- A cached value is still served while the provider is cooling (cache lookup precedes the cooldown
  check).
- The cooldown expires: with `cooldownMs: 0`, the following call fetches again.
- The failing path cancels the response body — asserted with a `Response` whose `body.cancel` is
  spied, covering both the exhausted-429 exit and the plain non-2xx exit.

## Out of scope

- Shortening the retry ladder for foreground requests. The cooldown removes the repeated cost,
  which is the part that hurts; making the *first* failure cheaper is a separate judgement about
  how patient a background sweep should be.

  ROADMAP line 45 currently covers both halves — *"Consider an `AbortSignal.timeout` and a
  shortened ladder for foreground requests."* It must be **amended, not struck**: the timeout half
  ships here, the ladder half does not.
- Provider pagination, the `release` table's global unique constraint, and the
  never-marked-checked follow that re-triggers a sweep every ten minutes. All separate ROADMAP
  lines; none of them live in this file.
- Persisting the cooldown, or surfacing "provider is cooling down" in the UI. A cooling provider
  today degrades results silently: `checkFollow` counts per-provider failures and only throws when
  every provider fails, so a partial result from the surviving providers renders with no indication
  one was skipped, and `/add`'s loader swallows provider errors entirely, so a cooling provider
  just looks like "no results." The cooldown stops that cost from repeating on later clicks; it
  does not make the first rate-limited click any cheaper, which still pays the full
  `[2s, 8s, 30s]` ladder. Both gaps are now ROADMAP backlog lines.
