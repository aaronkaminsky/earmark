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
// on, and every test would get ECONNREFUSED. The cache works because
// Playwright's worker processes inherit the orchestrator's environment —
// that inheritance is the load-bearing assumption a future Playwright
// upgrade could break.
const port = process.env.__E2E_PORT ? Number(process.env.__E2E_PORT) : await freePort();
process.env.__E2E_PORT = String(port);

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  use: { baseURL: `http://localhost:${port}` },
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
      APP_URL: "https://earmark.example.ts.net",
      // Filename must stay exactly "e2e.db" — scripts/reset-e2e-db.ts allowlists
      // on basename() and refuses to delete anything else.
      DATABASE_PATH: "data/e2e.db",
      SESSION_SECRET: "e2e-secret",
      APP_PASSWORD_HASH: "$2b$10$4bzztOsIJkNx27DnGQhukuPgCrQVY9cqXX2xu57zQyeDIxTH2N5GC",
    },
  },
});
