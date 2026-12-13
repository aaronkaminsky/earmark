import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  envDir: false,
  plugins: [tailwindcss(), reactRouter()],
  server: {
    /**
     * Port 3000, and fail if it is taken. Without strictPort Vite quietly moves
     * to 3001 when an old dev server still holds 3000, and the browser keeps
     * talking to the old server, which never sees newly installed packages.
     */
    port: 3000,
    strictPort: true,
    /**
     * Listen on every interface so a phone on the same Wi-Fi can reach the dev
     * server (phone layout, scan). This also exposes Vite's dev endpoints to
     * that network; on untrusted Wi-Fi use `npm run dev:local`.
     */
    host: true,
  },
  optimizeDeps: {
    /**
     * Every client dependency, listed so the optimized set is complete when the
     * dev server starts rather than being filled in as pages are visited. Left
     * to discover them lazily, Vite finds `clsx` and `lucide-react` partway
     * through the first page of a cold session and announces "optimized
     * dependencies changed" — a full reload that lands on whatever the user was
     * doing. On the login page that is a form being filled, and the reload
     * discards it; a Playwright login fails outright on a cold cache and
     * succeeds against the same server once warm.
     *
     * Keep this in step with the real client dependencies. To regenerate after
     * adding one, warm a dev server and read the keys of
     * `node_modules/.vite/deps/_metadata.json`.
     */
    include: [
      "clsx",
      "cmdk",
      "lucide-react",
      "react",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
      "react-dom",
      "react-dom/client",
      "react-router",
      "react-router/dom",
    ],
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
