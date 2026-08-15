import type { Route } from "./+types/_app.scan_.$batchId";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { isLibraryStatus } from "../lib/library-status";
import { scanBatch, scanCost, totalVisionSpend, type ScanItem } from "../lib/scan.server";

export type GroupKey = "pick" | "ready" | "owned" | "no_match" | "added";

export const GROUP_LABELS: Record<GroupKey, string> = {
  pick: "Pick a match",
  ready: "Ready to add",
  owned: "Already in your library",
  no_match: "No match",
  added: "Added",
};

/** The order the work needs doing: decisions first, settled rows last. */
const GROUP_ORDER: GroupKey[] = ["pick", "ready", "owned", "no_match", "added"];

/**
 * Candidate count decides before ownership does: a row with two candidates needs a
 * choice whether or not one of them is already on the shelf.
 */
function groupOf(item: ScanItem): GroupKey {
  if (item.status === "resolved" || item.status === "auto" || item.status === "duplicate") {
    return "added";
  }
  if (!item.candidates.length) return "no_match";
  if (item.candidates.length > 1) return "pick";
  return item.candidates[0].existing ? "owned" : "ready";
}

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const batchId = Number(params.batchId);
  if (!Number.isInteger(batchId)) throw new Response("not found", { status: 404 });

  const db = getDb();
  const found = scanBatch(db, batchId);
  if (!found) throw new Response("not found", { status: 404 });

  // The capture page's choice rides the URL: no item carries a library status until
  // it is added, so there is nowhere to store it. A stale or hand-typed value is
  // harmless because it is validated here.
  const raw = new URL(request.url).searchParams.get("status") ?? "";
  const status = isLibraryStatus(raw) ? raw : "read";

  const groups = GROUP_ORDER.map((key) => ({
    key,
    items: found.items.filter((i) => groupOf(i) === key),
  }));

  return {
    batchId,
    status,
    groups,
    cost: scanCost(db, batchId),
    spend: totalVisionSpend(db),
  };
}

export default function ScanBatchPage() {
  return <PageHeader title="Scan" />;
}
