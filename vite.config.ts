import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  envDir: false,
  plugins: [tailwindcss(), reactRouter()],
  optimizeDeps: {
    /**
     * Server-only packages, reached solely through `*.server.ts`. The production
     * client bundle contains none of them, but Vite's dev-time dependency
     * scanner follows those imports anyway and pre-bundles them for the client.
     * Because the scan route is the only path to `@anthropic-ai/sdk`, the
     * discovery happens the first time anyone opens /scan — mid-session — and
     * "optimized dependencies changed" forces a full page reload that destroys
     * the chosen photo and every other bit of React state. Excluding them keeps
     * them out of the client graph, so no such reload can fire.
     */
    exclude: [
      "@anthropic-ai/sdk",
      "bcryptjs",
      "better-sqlite3",
      "drizzle-orm",
      "drizzle-orm/better-sqlite3",
      "drizzle-orm/better-sqlite3/migrator",
      "drizzle-orm/sqlite-core",
    ],
  },
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
});
