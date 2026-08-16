import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  workers: 1,
  use: { baseURL: "http://localhost:3000" },
  webServer: {
    command: "npm run dev -- --port 3000",
    port: 3000,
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
