import { rmSync } from "node:fs";

// Runs as the first link in the `npm run e2e:server` chain so the reset is
// unconditionally ordered before the server starts, rather than relying on
// undocumented ordering between Playwright's webServer and globalSetup.
const path = process.env.DATABASE_PATH;
if (!path) throw new Error("DATABASE_PATH must be set — run this via `npx playwright test`, not directly");
rmSync(path, { force: true });
rmSync(`${path}-wal`, { force: true });
rmSync(`${path}-shm`, { force: true });
