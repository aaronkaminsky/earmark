import { rmSync } from "node:fs";

// Runs from npm run e2e:server, ahead of the build, because Playwright starts
// webServer before globalSetup and the production server migrates at boot.
rmSync("data/e2e.db", { force: true });
rmSync("data/e2e.db-wal", { force: true });
rmSync("data/e2e.db-shm", { force: true });
