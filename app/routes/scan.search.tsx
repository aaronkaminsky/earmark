import type { Route } from "./+types/scan.search";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { searchSources } from "../lib/book-search.server";
import { findOwnedByScan } from "../lib/catalog.server";
import { ownCopy, type ScanCandidate } from "../lib/scan.server";
import { getProviders } from "../providers/index.server";
import { outageNotice } from "../providers/outage";

/** The search inside a scan row: your own copy first, then the sources. A loader-only resource route. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const params = new URL(request.url).searchParams;
  const title = params.get("q")?.trim() ?? "";
  if (!title) return { candidates: [] as ScanCandidate[], notice: null };
  const authors = (params.get("author") ?? "").split(",").map((a) => a.trim()).filter(Boolean);
  const db = getDb();
  const own = findOwnedByScan(db, { title, authors });
  const found = await searchSources(getProviders(db), { title, author: authors[0] });
  const seen = new Set<number>();
  const candidates = (own ? [own, ...found.candidates] : found.candidates)
    .map((c): ScanCandidate => ({ ...c, existing: ownCopy(db, c) }))
    // Several results can be the one book you own; offering it once is enough.
    .filter(({ existing }) => !existing || (!seen.has(existing.workId) && !!seen.add(existing.workId)));
  return { candidates, notice: found.unavailable.length ? outageNotice(found.unavailable, found.providerNames) : null };
}
