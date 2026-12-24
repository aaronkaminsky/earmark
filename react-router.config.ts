import type { Config } from "@react-router/dev/config";
import { allowedOriginHosts } from "./app/lib/app-url";

export default {
  // Config options...
  // Server-side render by default, to enable SPA mode set this to `false`
  ssr: true,
  // Built into the server bundle, so a new APP_URL needs a new build.
  allowedActionOrigins: allowedOriginHosts(process.env.APP_URL),
} satisfies Config;
