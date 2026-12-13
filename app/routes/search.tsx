import type { Route } from "./+types/search";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { quickSearch } from "../lib/search.server";

/** Quick search for the command palette: a loader-only resource route, behind the same session as every page. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const q = new URL(request.url).searchParams.get("q") ?? "";
  try {
    return { ...quickSearch(getDb(), q), failed: false };
  } catch (e) {
    console.error("quick search failed", e);
    return { works: [], series: [], creators: [], failed: true };
  }
}
