# Run the e2e suite against a production build

Date: 2026-08-18
Motivating measurement: a cold dep-optimizer cache makes `npm run e2e` take ~45s and fail the first
one or two specs alphabetically — observed 4-5 times across sessions, never reproducible on demand
by any other means

## Problem

Playwright runs against the Vite **dev** server (`playwright.config.ts:9` → `npm run dev`), so every
page the suite loads is transformed on demand. When Vite decides mid-run that it needs to
re-optimize dependencies, it forces a full page reload, and whichever assertion was in flight fails.

The symptom is intermittent and looks like unrelated test bugs. Three failures were seen on
2026-08-16 across specs with nothing in common — `core-loop` and `series-management` timing out at
30s, `releases` failing a `toHaveValue` — each passing in isolation immediately afterwards. One run
logged `[vite] Failed to fetch manifest patches` and still passed.

Database contention is already ruled out: Vitest never touches `data/*.db`, since every unit test
builds its own `:memory:` database via `createTestDb`.

The trigger, unlike the flakiness, *is* reproducible: anything that invalidates
`node_modules/.vite` — a fresh `npm ci`, or a merge bringing in changed route files — produces the
~45s-and-failing first run, with subsequent runs green at ~10-13s.

Raising the timeout would hide this rather than fix it. Pre-warming deps or pinning them with
`optimizeDeps.include` would narrow the window but leaves the on-demand transform in the path, and
still tests something other than what ships.

## Approach

Serve the e2e suite from a production build (`react-router build` + `react-router-serve`), the same
pair the Dockerfile already runs. There is no dependency optimizer in that path at all, so the
failure mode is removed rather than mitigated — and the suite starts exercising the artifact that
actually ships.

A full production build measures **6.5s** on this machine (3.4s client + 1.4s SSR). That is a
deterministic cost traded against an intermittent ~35s penalty plus real flakes.

### Ordering: where the database reset lives

Playwright starts `webServer` **before** `globalSetup`. Measured directly, with a stub server and a
timestamping setup hook: `WEBSERVER_CMD_AT 1787116425752`, `GLOBAL_SETUP_AT 1787116425831` — the
hook runs 79ms later. So `e2e/global-setup.ts`, which deletes `data/e2e.db` and its `-wal`/`-shm`
companions, runs against an already-started server.

**A correction to an earlier draft of this document.** It claimed that `react-router-serve`
migrates at boot where the dev server migrates lazily, and that the delete would therefore land
after the server had created the file, leaving it writing to an unlinked inode. That is wrong.
`migrate()` sits inside `create()` in `app/db/client.server.ts`, reached only through `getDb()`'s
lazy `singleton ??=`, so it runs on the first request that queries the database — in production
exactly as in dev. Verified by booting a production server with a fresh `DATABASE_PATH`: no
database file existed after boot, nor after a `/login` request that returned 200.

The reset still moves into the server command, but not as a bug fix. Putting the reset inside the
server command makes `DATABASE_PATH` the single source of truth for **both** the reset and the
server, so they cannot disagree. The old `globalSetup` hardcoded `data/e2e.db` while the server
read its path from the environment — a latent divergence that would have gone unnoticed until
someone changed one and not the other. As the first link of `npm run e2e:server` the reset is also
unconditionally ordered before the server starts, removing any dependence on Playwright's
undocumented `webServer`/`globalSetup` ordering.

The honest cost of this move: it is what makes `npm run e2e:server` independently invocable outside
Playwright — and therefore dangerous, since a bare invocation with the wrong `DATABASE_PATH` would
delete the wrong database. That is why `scripts/reset-e2e-db.ts` carries two guards (see below)
rather than the bare `rmSync` calls the earlier `globalSetup` hook had.

### Port selection

The suite moves off the fixed port 3000 to a free ephemeral port probed at config load.

`reuseExistingServer` stays `false`, and this is deliberate: flipping it to `true` would let
Playwright reuse a stray server on the expected port. That server would almost certainly be a dev
server, which has neither `DATABASE_PATH=data/e2e.db` nor `FIXTURE_PROVIDERS=1` — so the destructive
e2e suite would run against `data/app.db`, the real library. Probing a free port removes the
collision that made `false` annoying, without taking on that risk.

Feasibility was verified rather than assumed. Playwright needs the port at config-load time, but
Node's port probing is async; top-level `await` in a TS config resolves this and works here
(`"type": "module"` in `package.json` puts Playwright's config loader in ESM mode). A probe config
resolved a port and listed all 6 specs, exit 0.

`react-router-serve` takes its port from `process.env.PORT`
(`node_modules/@react-router/serve/dist/cli.js:82`), so setting it in `webServer.env` is sufficient.

## Changes

Three files.

**`playwright.config.ts`**

- Probe a free port at module scope via `node:net` (`listen(0)` on `127.0.0.1`, read
  `address().port`, close).
- Use it for `use.baseURL`, `webServer.port`, and `PORT` in `webServer.env`.
- `webServer.command` becomes `npm run e2e:server`.
- `webServer.timeout` set to 120s, so a build on a cold machine has room (default is 60s).
- Drop the `globalSetup` key.
- `reuseExistingServer: false` and the rest of `webServer.env` are unchanged.

**`package.json`**

- Add `"e2e:server": "tsx scripts/reset-e2e-db.ts && npm run build && npm run start"`.
- `tsx` is already a devDependency; reusing `npm run build`/`npm run start` keeps the e2e path and
  the Docker path from drifting apart.

**`e2e/global-setup.ts` → `scripts/reset-e2e-db.ts`**

- Same three `rmSync` calls, converted from a default-exported hook to a directly-executed script,
  and moved out of `e2e/` (Playwright's `testDir`) alongside the repo's other one-off scripts.
- The path to delete is read from `process.env.DATABASE_PATH` rather than hardcoded — the script
  throws before any deletion if the variable is missing.
- A positive allowlist restricts deletion to a path whose filename is exactly `e2e.db`
  (`basename(path) === "e2e.db"`), so the script also throws before any deletion if `DATABASE_PATH`
  names anything else. This exists because `.env.example` and the `Dockerfile` both document
  `DATABASE_PATH` as the setting that points at the real library (`data/app.db`) — without the
  guard, an exported `DATABASE_PATH=data/app.db` in the invoking shell would delete it.
- Both guards sit above every `rmSync` call, and this script is the first link of the
  `e2e:server` `&&` chain, so a rejected `DATABASE_PATH` never reaches the build or the server.

No application code changes.

## Verification

The flakiness cannot be summoned on demand, but its trigger can:

1. **Cold-cache acceptance.** `rm -rf node_modules/.vite && npm run e2e`. Before: ~45s, first one or
   two specs fail. After: green, and steady — there is no optimizer left to warm.
2. **Full suite 3×**, the house rule for e2e changes here, since a spec that passes alone and fails
   in-suite is an ordering bug rather than a flake.
3. **The database actually survives the run.** Assert `data/e2e.db` exists and is non-empty after a
   run. This confirms the reset ran and the suite populated a fresh database — that the reset is
   ordered before the server and did not leave it empty.
4. **Concurrent dev server.** Leave `npm run dev` running on 3000 and confirm a full e2e run is
   unaffected — the behaviour the port change buys.
5. **`data/app.db` untouched.** sha256 before and after, since this change touches database-reset
   logic and the failure mode there is unrecoverable.

Prerequisite when verifying in a worktree: run `npm ci` there first. A worktree starts with an
empty `node_modules/.bin`, which Vitest tolerates but which leaves Playwright unable to start a
server — it surfaces as "Process from config.webServer was not able to start. Exit code: 1", which
reads like a port conflict and is not one. `data/` and `data/e2e-scans` need no setup: both are
created on demand by `client.server.ts:13` and `scan.server.ts:49`.

## Accepted trade-offs

- **6.5s of build on every run.** Deliberate: the alternative (reusing a build when `build/` looks
  newer than `app/`) trades a fixed small cost for stale-artifact bugs, which are exactly the class
  of confusing failure this change exists to remove.
- **Worse in-page debugging.** `app/root.tsx:63` renders a stack trace only when
  `import.meta.env.DEV`, so a failing spec shows the generic error boundary. The server-side stack
  still prints to the terminal.
- **A small TOCTOU window** between closing the probe socket and the server binding the port. The
  probe also only checks half the surface: it binds `127.0.0.1` (`srv.listen(0, "127.0.0.1")`)
  while `react-router-serve` binds all interfaces, so an existing listener on `::1` for that port
  would not conflict with the probe but would conflict with the server. OS ephemeral ports also
  cycle rather than being reissued immediately. Both gaps still fail loudly with `EADDRINUSE` at
  startup rather than corrupting a run, so the trade-off stands.
- **No dev-server escape hatch.** Considered and rejected: a second path leaves the flaky one
  available to be used by accident, and a 6.5s rebuild does not meaningfully obstruct the
  edit-a-route-and-re-run loop. There is also a coverage cost: the e2e suite was the only automated
  consumer of `npm run dev` (CI runs typecheck, vitest, build, and a Docker smoke test, never the
  dev server), so a regression that breaks only the dev server now reaches a human only when
  someone runs it manually — and the open `useContext` bug (see Out of scope) lives precisely
  there.

## Out of scope

- **The `useContext` login error** (ROADMAP line 62) is the same suspected mechanism — two React
  copies from a stale dep-optimizer cache — but this change only removes the optimizer from *e2e*.
  Browsing via `npm run dev` still runs it, so that error remains reachable manually. Line 60 is
  struck; line 62 is amended to record that e2e is no longer exposed, not deleted.
- **`data/e2e-scans`** is not reset between runs. Pre-existing, unrelated to this change.
- Vitest is untouched.
