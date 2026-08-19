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
