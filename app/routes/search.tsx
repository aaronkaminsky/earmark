import type { Route } from "./+types/search";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { viewOf } from "../lib/side.server";
import { QUICK_LIMIT, quickSearch } from "../lib/search.server";

/** Quick search for the command palette: a loader-only resource route, behind the same session as every page. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const q = new URL(request.url).searchParams.get("q") ?? "";
  try {
    const db = getDb();
    const view = await viewOf(db, request);
    if (view.side === "both") return { ...quickSearch(db, q), elsewhere: null, failed: false };
    // Everything found, cut to length only once the other side is out of it.
    const all = quickSearch(db, q, -1);
    const { rows, elsewhere } = view.pick(
      [...all.works.map((r) => ({ kind: "work" as const, id: r.id })), ...all.series.map((r) => ({ kind: "series" as const, id: r.id })), ...all.creators.map((r) => ({ kind: "creator" as const, id: r.id }))],
      (r, has) => has(r.kind, r.id),
    );
    const on = (kind: (typeof rows)[number]["kind"]) => {
      const ids = new Set(rows.filter((r) => r.kind === kind).map((r) => r.id));
      return <T extends { id: number }>(list: T[]) => list.filter((r) => ids.has(r.id)).slice(0, QUICK_LIMIT);
    };
    return { works: on("work")(all.works), series: on("series")(all.series), creators: on("creator")(all.creators), elsewhere, failed: false };
  } catch (e) {
    console.error("quick search failed", e);
    return { works: [], series: [], creators: [], elsewhere: null, failed: true };
  }
}
