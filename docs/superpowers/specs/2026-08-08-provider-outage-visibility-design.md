# Making a provider outage visible, and short-lived

Date: 2026-08-08
Closes the two backlog lines deferred by the 2026-08-06 provider HTTP hardening work.

## Problem

PR #28 gave `cachedFetchJson` a timeout and a per-provider cooldown. Both work, and both made an
existing gap sharper. Its own spec named the two halves it did not fix; this is those two halves.

**1. A degraded result is indistinguishable from a real one.** Every caller that talks to more than
one provider catches per-provider failures and drops them on the floor:

```ts
// app/lib/releases.server.ts:84 — checkFollow
try { candidates.push(...(await p.searchWorks({ author, backlist: opts.backlist }))); }
catch { failures++; }
...
if (attempts > 0 && failures === attempts) throw new Error("all provider searches failed");
```

```ts
// app/routes/_app.add.tsx:34 — the /add loader
} catch { /* provider down: show what we have */ }
```

So "Find missing books" renders a Google-Books-less result set with no sign one source was skipped,
and `/add` shows **"No results. Try a different search."** — advice that is actively wrong when the
truth is that a provider is cooling down. `resolveSjplRecord` has the same shape one level deeper:
it collapses every provider failure into a single `lastError` string and will happily return
`needs_review` built from one provider's candidates.

**2. The cooldown never ends early.** `cooldownUntil` is set on failure and read on entry, but is
never cleared on success and has one flat duration:

```ts
const cooldownMs = 5 * 60_000;      // app/providers/http.server.ts:34
cooldownUntil.set(provider, Date.now() + cooldownMs);
```

A provider that hiccups for one second is blocked for the next five minutes. Restarting the process
is the only early exit. This is worst in `processBatch`, where each item's degraded outcome is
written to `import_item` and stays there: a five-minute outage part-way through a batch leaves a
permanent trail of `unresolved` rows that no later run reconsiders.

## Decisions

**Report which provider, and when it will be back.** A notice that says only "results may be
incomplete" cannot be acted on. Naming the provider and the retry window turns it into information:
*"Showing Open Library results only — Google Books is unavailable, retrying in about 3 minutes."*
Every failure that matters already sets a cooldown, so the remaining time is knowable both for the
call that just failed and for a call skipped because the provider was already cooling.

**Carry the fact in a typed error, not in a global lookup.** The alternative — exporting
`providerCoolingFor(name)` and letting callers ask after the fact — cannot tell "this search was
degraded" apart from "this provider is cooling but every call we made was served from cache." It
would sometimes produce a notice that is false, which is the bug being fixed. An
`AsyncLocalStorage` collector was also rejected: `maybeStartBackgroundReleaseCheck` launches the
sweep with a bare `void runReleaseCheck(...)`, where context propagation is easy to get subtly
wrong, and it would make the data flow invisible at every call site.

**Escalate the cooldown instead of a probe.** First failure cools 30s, then 2m, then 5m and stays
there; any success deletes the entry and resets the ladder. A blip now costs 30 seconds rather than
five minutes, while a genuinely rate-limited Google Books still settles at today's five. A
half-open probe would reach the same place but needs an in-flight flag to stop a thundering herd at
the half-elapsed mark — more state, for a provider count of two.

*Accepted cost:* strikes reset only on success, so a failure an hour after an unrelated one still
counts as a repeat and cools for 2m rather than 30s. It is capped at 5m either way; a decay rule is
not worth the state.

**Treat an outage-caused `unresolved` as not-yet-attempted.** In an import batch, an item that
found nothing *because a provider was down* has not really been resolved. It stays `pending` so any
later `processBatch` run retries it — the self-heal the current code lacks. An item that reached
`needs_review` is kept, because its candidates are real, but flagged so it can be retried in bulk.

**`auto` and `duplicate` are left clean.** Those come from an ISBN hit or an exact title+author
match. One provider being down does not weaken a definitive match, and flagging them would bury the
items that genuinely need another look.

**A real column, not a parsed string.** The batch banner needs to know which providers were
unavailable for which items. Encoding that into the existing `error` text column and parsing it
back on read would work without a migration, but makes a display string load-bearing. A nullable
`import_item.unavailable_providers` column is honest, queryable, and costs one auto-applied
migration.

## Design

### `app/providers/http.server.ts`

```ts
export class ProviderUnavailableError extends Error {
  constructor(
    readonly provider: string,
    readonly retryAfterMs: number,
    message: string,
    opts?: { cause: unknown },
  );
}
```

Thrown on the three paths that today throw a bare `Error`:

- the cooldown skip (`:44`), with `retryAfterMs` = time remaining;
- a `fetch` rejection — timeout or network (`:55`), with `cause` set to the original error so the
  message stays diagnosable;
- a `!res.ok` that is 429 or >= 500 (`:64`).

A non-429 4xx still throws a plain `Error`. A 404 is about the query, not provider health, and must
not render as an outage.

The `cooldownMs?: number` option becomes `cooldownLadderMs?: number[]`, default
`[30_000, 120_000, 300_000]`, beside a second module-level map:

```ts
const cooldownStrikes = new Map<string, number>();
```

The n-th consecutive failure cools for `ladder[min(n, ladder.length - 1)]` and increments the
strike count; a helper returns the duration it set so the error can report it. On a successful
response — immediately after the `!res.ok` block, before the cache write — both `cooldownUntil` and
`cooldownStrikes` delete the provider's entry.

The cache lookup still precedes the cooldown check, unchanged: a cooling provider must keep serving
what is already cached.

A small collector lives in the same module, beside the error it collects:

```ts
export class UnavailableProviders {
  record(e: unknown): boolean;          // true if it was a ProviderUnavailableError
  get list(): UnavailableProvider[];    // deduped by provider, longest retryAfterMs wins
  get any(): boolean;
}
```

### `app/providers/types.ts`

Gains the shared shape and a display-name map — this is the module routes already import from, so
it stays client-safe:

```ts
export type UnavailableProvider = { provider: string; retryAfterMs: number };
export function providerLabel(name: string): string;   // "googlebooks" -> "Google Books"
```

`providerLabel` falls back to the raw name for anything unmapped (e.g. the fixture provider).

### `app/lib/releases.server.ts`

`checkFollow` returns `{ found: number; unavailable: UnavailableProvider[] }` instead of a bare
number. Its per-provider catch records into an `UnavailableProviders` collector *in addition to*
incrementing `failures`; the existing all-failed condition keeps its exact meaning but throws a new
exported `AllProvidersFailedError` carrying the same list, so total failure can name providers too.

`checkSeriesNow` passes the result through. `runReleaseCheck` reads `.found` off the new return
shape, and `ReleaseCheckStats` gains a `degraded` counter — incremented once per follow that came
back with a non-empty `unavailable` — which lands in the `job_run` summary, the only record that a
background sweep ran short-handed.

### `app/routes/_app.series_.$id.tsx`

`find_missing` is a POST that redirects, so the list rides back in the URL beside the existing
`findError=1`:

```
?findUnavailable=googlebooks:174
```

`provider:seconds`, comma-separated. The loader validates on read — name against
`/^[a-z0-9_-]{1,20}$/`, seconds `0..3600` — and drops anything that fails, so a hand-edited URL
cannot put arbitrary text in the notice.

The loader re-derives which providers *did* answer from `getProviders(db)`; no second parameter is
needed. The three notices:

| state | message |
|---|---|
| partial | Showing Open Library results only — Google Books is unavailable, retrying in about 3 minutes. |
| all failed, named | Couldn't reach Open Library or Google Books. Try again in about 3 minutes. |
| all failed, unnamed | *today's text* — Couldn't reach the metadata provider. Try again in a moment. |

The third row is the fallback for a failure that set no cooldown, and keeps the existing string
rather than inventing a worse one.

### `app/routes/_app.add.tsx`

The loader is a plain GET, so it returns `unavailable` in its data with no encoding. The
`EmptyState` at `:122` is the real fix: when `unavailable` is non-empty, the message becomes the
outage notice instead of "No results. Try a different search." When results *did* come back, the
notice renders above the list.

### `app/lib/resolve.server.ts`

`Resolution` gains a shared field across all three variants:

```ts
export type Resolution = { unavailable: UnavailableProvider[] } & (
  | { kind: "auto"; candidate: WorkCandidate; method: "isbn" | "title_author" | "direct" }
  | { kind: "needs_review"; candidates: WorkCandidate[] }
  | { kind: "unresolved"; error?: string }
);
```

`resolveSjplRecord` keeps its existing `lastError` behaviour and additionally records provider
errors into a collector, returning `unavailable` from all six return sites. `detectMovie`'s early
return and the `no title` return use an empty list — neither has called a provider.

### Migration `drizzle/0006_*.sql`

```sql
ALTER TABLE `import_item` ADD `unavailable_providers` text;
```

Generated with `drizzle-kit generate` from the schema change; applied automatically by the
`migrate()` call in `app/db/client.server.ts:18`. Holds a JSON array of provider names, or `NULL`
for every existing row and every item processed without an outage.

### `app/lib/import.server.ts`

`processBatch`, per item, once `resolution.unavailable` is non-empty:

- `unresolved` → the item is **left `pending`** (no status write) with `unavailableProviders` set.
  Any later `processBatch` run picks it up again.
- `needs_review` → written as today, plus `unavailableProviders`.
- `auto` / `duplicate` → written as today, `unavailableProviders` stays `NULL`.

The outer `catch (e)` is untouched: `resolveSjplRecord` handles provider errors internally, so
anything reaching it is a genuine failure that belongs in `error`.

`processBatch`'s returned stats gain `requeued` (left pending for a later run) and `degraded`
(kept but flagged). `retryItem` clears `unavailableProviders` along with `error`.
The batch's final status stays `done`; a done batch with pending rows already renders a Pending
group, and the banner explains why they are there.

### `app/routes/_app.import_.$batchId.tsx`

The loader derives the banner from the rows themselves — no redirect parameter, no state to keep in
sync: the union of provider names across items with `unavailable_providers` set, split into counts
by `pending` (retried automatically) and `needs_review` (kept, retryable).

```
Batch #12
 ⚠ Google Books was unavailable during the last run.
   8 items will be retried automatically. 3 resolved from Open Library only.
   [ Retry those 3 ]
```

A new `retry_degraded` intent clears the flagged `needs_review` items back to `pending` — dropping
their `candidates`, `error` and `unavailable_providers` — and runs `processBatch`, which sweeps up
the requeued `pending` items in the same pass. Per-item, line 113's existing red `error` note is
joined by an equivalent note for `unavailable_providers`.

## Testing

`tests/provider-http.test.ts` — the five existing `cooldownMs: 0` call sites become
`cooldownLadderMs: [0]`; no existing assertion changes:

- Consecutive failures cool for 30s, then 2m, then 5m, and stay at 5m on the fourth.
- A success between two failures resets the ladder: the second failure cools 30s again.
- A success clears an active cooldown — asserted by a fetch happening on the next call.
- The cooldown skip throws `ProviderUnavailableError` with the provider name and a plausible
  `retryAfterMs`.
- A 429-exhausted ladder and a 500 both throw `ProviderUnavailableError`; a 404 throws a plain
  `Error` and leaves no cooldown.
- `UnavailableProviders` dedupes by provider, keeps the longest `retryAfterMs`, and returns `false`
  from `record()` for an unrelated error.

`tests/releases.test.ts` — `checkFollow` returns the failing provider in `unavailable` while still
returning the surviving provider's `found` count; all-providers-down throws an error carrying both
names.

`tests/routes.add.test.ts` — a loader whose only provider is unavailable returns `unavailable` and
the page renders the outage notice rather than "No results"; a partial outage renders both the
notice and the surviving results.

`tests/routes.series.test.ts` — `find_missing` redirects with a well-formed `findUnavailable`; the
loader rejects a malformed one; the partial and all-failed notices render their respective text.

`tests/resolve.test.ts` — `resolveSjplRecord` reports `unavailable` on `needs_review` and on
`unresolved`, and an empty list when every provider answered.

`tests/import.test.ts` — an outage-caused `unresolved` leaves the item `pending` with
`unavailable_providers` set and is picked up by a second `processBatch` run; a `needs_review` under
outage keeps its candidates and is flagged; an `auto` under outage is not flagged.

`tests/routes.import.test.ts` — the banner counts and names providers; `retry_degraded` clears the
flags and re-runs.

Existing provider tests use the fixture provider, which never throws, so nothing else in the suite
changes behaviour.

## Out of scope

- The 429 retry ladder for foreground requests (ROADMAP line 45). Still the full `[2s, 8s, 30s]` on
  a first failure. The escalating cooldown makes the *repeat* cost cheap; making the first click
  cheaper remains a separate judgement about how patient a background sweep should be.
- Persisting the cooldown across restarts. Still deliberately in-memory, for the reasons in the
  2026-08-06 spec: a restart stays a natural "try again now" lever.
- Provider pagination, the `release` table's global unique constraint, and the never-marked-checked
  follow that re-triggers a sweep every ten minutes. Separate ROADMAP lines, none of them in these
  files.
- Surfacing provider health anywhere outside the three flows above — no status page, no dashboard
  widget. The notice appears where the degraded result appears, and nowhere else.
