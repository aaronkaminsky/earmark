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
