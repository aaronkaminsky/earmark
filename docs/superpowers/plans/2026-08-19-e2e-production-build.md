# Run e2e Against a Production Build — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove Vite's dependency optimizer from the e2e path by serving the suite from a production build, eliminating the intermittent flakiness on ROADMAP line 60.

**Architecture:** Playwright's `webServer` stops running `npm run dev` and instead runs a new `npm run e2e:server`, which resets the e2e database, builds, and serves via `react-router-serve` — the same pair the Dockerfile runs. The port moves from a fixed 3000 to a free ephemeral port probed at config load, so a stray dev server cannot collide. The database reset moves out of Playwright's `globalSetup`, which provably runs *after* `webServer` starts, into the server command — so its ordering is structural rather than dependent on an undocumented hook order.

**Tech Stack:** Playwright 1.61, React Router 8.3 (`@react-router/serve`), Vite 8, better-sqlite3, tsx.

Design spec: `docs/superpowers/specs/2026-08-18-e2e-production-build-design.md`

## Global Constraints

- `reuseExistingServer` stays `false`. Never change it to `true`: a reused stray dev server lacks `DATABASE_PATH=data/e2e.db` and `FIXTURE_PROVIDERS=1`, so the destructive suite would run against `data/app.db`, the real library.
- No application code changes. Only `playwright.config.ts`, `package.json`, `e2e/global-setup.ts` → `scripts/reset-e2e-db.ts`, and `ROADMAP.md` are touched.
- The e2e server command must call `npm run build` and `npm run start` rather than inlining `react-router build` / `react-router-serve`, so the e2e path and the Docker path cannot drift apart.
- Every value in `webServer.env` must be a string — `PORT: String(port)`, never a number.
- Never raise per-test timeouts to make a failure go away. A timeout here is a signal, not a setting.
- Run `npm ci` in the worktree before any e2e command. A worktree starts with an empty `node_modules/.bin`; Vitest tolerates this but Playwright reports "Process from config.webServer was not able to start. Exit code: 1", which reads like a port conflict and is not one.

---

### Task 1: Probe a free port for the e2e server

Isolates the port change from the production-build switch, so that if Task 2's suite fails we know it is the server change and not the port plumbing. The dev server stays in place for this task.

**Files:**
- Modify: `playwright.config.ts:7-10`

**Interfaces:**
- Consumes: nothing.
- Produces: a module-scope `const port: number` in `playwright.config.ts`, used by `use.baseURL` and `webServer.port`. Task 2 additionally passes it as `PORT` in `webServer.env`.

- [ ] **Step 1: Record the real library's checksum, then confirm the suite is green**

The checksum guard comes first because every later step runs the destructive suite. This change touches database-reset logic, where the failure mode is unrecoverable, so the baseline must predate the first e2e run rather than the last.

A green baseline also matters because the failure being fixed is intermittent — without it, a failure in step 4 is ambiguous.

Run:
```bash
SCRATCH=/private/tmp/claude-501/-Users-aaronkaminsky-code-did-I-read-that-already/56125cac-ee9d-4b74-9706-2b078978884d/scratchpad
shasum -a 256 /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db | tee "$SCRATCH/app-db-before.txt"
npm ci
npm run e2e
```
Expected: `6 passed`. If specs fail, re-run once before investigating — a cold Vite cache makes the first run take ~45s and fail the first one or two specs alphabetically. That is the very bug being fixed, not a blocker for starting.

- [ ] **Step 2: Replace the fixed port with a probe**

Rewrite `playwright.config.ts` in full:

```ts
import { defineConfig } from "@playwright/test";
import { createServer } from "node:net";

/**
 * The server needs its port up front and Playwright needs the same value for
 * baseURL, so it is chosen here instead of being fixed. An ephemeral port also
 * means a dev server left running on 3000 cannot fail the run.
 */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") srv.close(() => resolve(addr.port));
      else srv.close(() => reject(new Error("could not determine a free port")));
    });
  });
}

// Playwright re-imports this config in each worker process, separately from
// the process that starts webServer. Without caching, that second import
// would probe a different free port than the one the server is listening
// on, and every test would get ECONNREFUSED.
const port = process.env.__E2E_PORT ? Number(process.env.__E2E_PORT) : await freePort();
process.env.__E2E_PORT = String(port);

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  workers: 1,
  use: { baseURL: `http://localhost:${port}` },
  webServer: {
    command: `npm run dev -- --port ${port}`,
    port,
    reuseExistingServer: false,
    env: {
      FIXTURE_PROVIDERS: "1",
      FIXTURE_VISION: "1",
      SCANS_DIR: "data/e2e-scans",
      DATABASE_PATH: "data/e2e.db",
      SESSION_SECRET: "e2e-secret",
      APP_PASSWORD_HASH: "$2b$10$4bzztOsIJkNx27DnGQhukuPgCrQVY9cqXX2xu57zQyeDIxTH2N5GC",
    },
  },
});
```

- [ ] **Step 3: Verify the top-level await typechecks**

`tsconfig.json` has `include: ["**/*"]`, so this file is compiled by `tsc`. Top-level `await` is legal at `module: "ES2022"`, but confirm rather than assume.

Run: `npm run typecheck`
Expected: no output, exit 0. A failure mentioning "Top-level 'await' expressions are only allowed when..." means the tsconfig assumption is wrong — stop and report rather than downgrading the config.

- [ ] **Step 4: Verify the suite still passes on the probed port**

Run: `npm run e2e`
Expected: `6 passed`.

- [ ] **Step 5: Prove a stray server on 3000 no longer collides**

This is the behaviour the change buys, and the only step that actually distinguishes it from the old config.

Run:
```bash
node -e "require('http').createServer((q,s)=>s.end('busy')).listen(3000)" &
BUSY=$!
npm run e2e
kill $BUSY
```
Expected: `6 passed`. On the old config this failed immediately with a port-3000 conflict.

- [ ] **Step 6: Commit**

```bash
git add playwright.config.ts
git commit -m "test: run e2e on a free ephemeral port

A stray dev server on 3000 turned a run into a hard failure, because
reuseExistingServer must stay false — reusing one would point the
destructive suite at the real library rather than data/e2e.db."
```

---

### Task 2: Serve the suite from a production build

**Files:**
- Rename: `e2e/global-setup.ts` → `scripts/reset-e2e-db.ts` (via `git mv`) — moved out of `e2e/`,
  Playwright's `testDir`, alongside the repo's other one-off scripts (`scripts/hash-password.ts`,
  `scripts/backfill-release-language.ts`), since a script that deletes databases should not sit
  where a future `testMatch` change could have a worker import and execute it mid-run.
- Modify: `package.json:5-12` (scripts)
- Modify: `playwright.config.ts` (command, `PORT`, timeout, drop `globalSetup`)

**Interfaces:**
- Consumes: `const port` from Task 1.
- Produces: `npm run e2e:server`, which resets the database, builds, and serves. Nothing later depends on its internals, only that it occupies `$PORT` once ready.

- [ ] **Step 1: Convert the setup hook into a standalone script**

Playwright starts `webServer` **before** `globalSetup` — measured at 79ms apart — so the hook runs against an already-started server. Moving the reset into the server command makes it unconditionally first, removing any dependence on that undocumented ordering. It also makes `DATABASE_PATH` the single source of truth for both the reset and the server, so they cannot disagree — the old `globalSetup` hardcoded `data/e2e.db` while the server read its path from the environment, a latent divergence that would have gone unnoticed until someone changed one and not the other.

(An earlier revision of this plan justified the move by claiming `react-router-serve` migrates at boot. That was wrong: `migrate()` is inside `create()`, reached only via `getDb()`'s lazy `singleton ??=`, so it runs on the first query in production exactly as in dev — verified by booting a production server with a fresh `DATABASE_PATH` and finding no database file.)

The honest cost: this is what makes `npm run e2e:server` independently invocable outside Playwright — and therefore dangerous, since a bare invocation with the wrong `DATABASE_PATH` would delete the wrong database. That is why the script below carries two guards rather than the bare `rmSync` calls the old `globalSetup` hook had.

Run: `git mv e2e/global-setup.ts scripts/reset-e2e-db.ts`

Then replace the contents of `scripts/reset-e2e-db.ts` — the same deletes, executed directly instead of exported as a hook, with the path taken from the environment and guarded:

```ts
import { rmSync } from "node:fs";
import { basename } from "node:path";

// Runs as the first link in the `npm run e2e:server` chain so the reset is
// unconditionally ordered before the server starts, rather than relying on
// undocumented ordering between Playwright's webServer and globalSetup.
const path = process.env.DATABASE_PATH;
if (!path) throw new Error("DATABASE_PATH must be set — run this via `npm run e2e`, not directly");
// Positive allowlist: only ever delete a file that is by definition disposable.
// DATABASE_PATH also points at the real library (see .env.example, Dockerfile),
// so without this check a stray `DATABASE_PATH=data/app.db` in the shell would
// delete the user's actual data instead of merely serving it.
if (basename(path) !== "e2e.db") {
  throw new Error(
    `refusing to reset ${path}: only a database path whose filename is exactly "e2e.db" may be reset; this guards against deleting data/app.db, the real library`,
  );
}
rmSync(path, { force: true });
rmSync(`${path}-wal`, { force: true });
rmSync(`${path}-shm`, { force: true });
```

Both throws must stay above every `rmSync`, and this file must remain the first link of the `&&` chain — that placement is what stops a bare `npm run e2e:server` from reaching the build or the server.

- [ ] **Step 2: Add the e2e server script**

In `package.json`, add `e2e:server` to `scripts`, leaving every other script untouched:

```json
  "scripts": {
    "build": "react-router build",
    "dev": "node --env-file-if-exists=.env node_modules/.bin/react-router dev",
    "start": "react-router-serve ./build/server/index.js",
    "typecheck": "react-router typegen && tsc",
    "test": "vitest run",
    "e2e": "playwright test",
    "e2e:server": "tsx scripts/reset-e2e-db.ts && npm run build && npm run start"
  },
```

- [ ] **Step 3: Point Playwright at it**

In `playwright.config.ts`, delete the `globalSetup` line, and change `webServer` to:

```ts
  webServer: {
    command: "npm run e2e:server",
    port,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: String(port),
      FIXTURE_PROVIDERS: "1",
      FIXTURE_VISION: "1",
      SCANS_DIR: "data/e2e-scans",
      DATABASE_PATH: "data/e2e.db",
      SESSION_SECRET: "e2e-secret",
      APP_PASSWORD_HASH: "$2b$10$4bzztOsIJkNx27DnGQhukuPgCrQVY9cqXX2xu57zQyeDIxTH2N5GC",
    },
  },
```

The default `webServer.timeout` is 60s; the build measures 6.5s but 120s leaves room on a cold machine. `PORT` is what `react-router-serve` reads (`node_modules/@react-router/serve/dist/cli.js:82`).

Leave the `freePort()` function and the two `process.env.__E2E_PORT` cache lines above `defineConfig` exactly as Task 1 left them. That cache is load-bearing: Playwright re-imports this config in its worker process, and without it the workers probe a different port than the server is listening on, failing every test with connection-refused. Only the `globalSetup` line and the `webServer` block change in this step.

- [ ] **Step 4: Verify the suite passes against the production server**

Run: `npm run typecheck && npm run e2e`
Expected: typecheck silent, then `6 passed`. The run now includes ~6.5s of build before the first spec.

- [ ] **Step 5: Prove the database survived the run**

Confirms the reset ran and the suite populated a fresh database — that the reset is ordered before the server and did not leave it empty.

Run:
```bash
ls -l data/e2e.db
node -e "const d=require('better-sqlite3')('data/e2e.db',{readonly:true});console.log('works:',d.prepare('select count(*) c from work').get().c)"
```
Expected: the file exists and is non-zero in size, and `works:` reports a count **greater than 0**. A count of 0, or a missing file, means the reset is still landing after boot — stop and report.

- [ ] **Step 6: Commit**

```bash
git add playwright.config.ts package.json scripts/reset-e2e-db.ts
git commit -m "test: serve e2e from a production build

Removes Vite's dependency optimizer from the e2e path, the leading
suspect for the intermittent flakiness, and makes the suite exercise
the artifact Docker actually ships.

The database reset moves out of globalSetup into the server command, so
its ordering is structural rather than resting on Playwright's
undocumented webServer/globalSetup order, and the server command is
self-contained. It also refuses to run without a DATABASE_PATH, and
refuses any path that is not an e2e database."
```

---

### Task 3: Acceptance and roadmap update

**Files:**
- Modify: `ROADMAP.md:60` (strike), `ROADMAP.md:62` (amend)

**Interfaces:**
- Consumes: the working suite from Task 2.
- Produces: nothing consumed by later tasks.

- [ ] **Step 1: The cold-cache acceptance test**

The flakiness itself is not reproducible on demand, but its trigger is — this exact command previously took ~45s and failed the first one or two specs alphabetically, confirmed 4-5 times across sessions.

Run:
```bash
rm -rf node_modules/.vite
npm run e2e
```
Expected: `6 passed`. There is no optimizer left to warm, so this should now look like any other run.

- [ ] **Step 2: Run the full suite three times**

The house rule for e2e changes in this repo: all specs share one database, so a spec that passes alone and fails in-suite is an ordering bug rather than a flake.

Run: `for i in 1 2 3; do npm run e2e || echo "RUN $i FAILED"; done`
Expected: `6 passed` three times, no `RUN n FAILED` line.

- [ ] **Step 3: Confirm the real library is untouched**

Compares against the baseline captured in Task 1 Step 1, so it covers every destructive run in this plan.

Run:
```bash
SCRATCH=/private/tmp/claude-501/-Users-aaronkaminsky-code-did-I-read-that-already/56125cac-ee9d-4b74-9706-2b078978884d/scratchpad
shasum -a 256 /Users/aaronkaminsky/code/did-I-read-that-already/data/app.db | diff - "$SCRATCH/app-db-before.txt" && echo UNCHANGED
```
Expected: `UNCHANGED`.

- [ ] **Step 4: Strike the flakiness line from the roadmap**

Delete the whole of `ROADMAP.md:60` — the bullet beginning **"The e2e suite is intermittently flaky, and it looks like infrastructure rather than the tests."**

- [ ] **Step 5: Amend the useContext line rather than striking it**

This change removes the optimizer from e2e only; `npm run dev` still runs it, so the error stays reachable when browsing manually. Replace the final sentence of `ROADMAP.md:62` — currently "Same suspected mechanism as the e2e flakiness above, so a fix there (pre-warming deps, or running e2e against a production build) likely closes this too." — with:

```
The e2e suite no longer runs the dep optimizer at all (it serves a production build as of
2026-08-19), so this can no longer originate there — but `npm run dev` still optimizes, so a
manual browsing session can still hit it.
```

- [ ] **Step 6: Commit**

```bash
git add ROADMAP.md
git commit -m "docs: strike the e2e flakiness line

Amends rather than strikes the useContext line: e2e no longer runs the
dep optimizer, but npm run dev still does."
```

---

## Verification Summary

| Check | Command | Expected |
|---|---|---|
| Typecheck | `npm run typecheck` | silent, exit 0 |
| Suite | `npm run e2e` | `6 passed` |
| Cold cache | `rm -rf node_modules/.vite && npm run e2e` | `6 passed` |
| Stability | 3× full suite | green each time |
| DB survived | `select count(*) from work` on `data/e2e.db` | > 0 |
| Real library safe | sha256 of `data/app.db` | unchanged |
| Unit tests | `npm test` | unchanged from baseline |

Use `rtk proxy` for Playwright and Vitest runs when the result matters — this project's output filter has previously reported a failed run as `PASS (0) FAIL (0)`.
