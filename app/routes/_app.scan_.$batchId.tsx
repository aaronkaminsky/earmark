import { and, eq } from "drizzle-orm";
import type { Route } from "./+types/_app.scan_.$batchId";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { importItem } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { processBatch, retryItem } from "../lib/import.server";
import { isLibraryStatus } from "../lib/library-status";
import { addScannedBooks, scanBatch, scanCost, totalVisionSpend, type ScanItem } from "../lib/scan.server";
import { getProviders } from "../providers/index.server";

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

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const batchId = Number(params.batchId);
  if (!Number.isInteger(batchId)) throw new Response("not found", { status: 404 });

  const db = getDb();
  // Guard above the intent chain, not inside one branch: this route only ever
  // operates on photo batches, and that should not depend on a check in another file.
  if (!scanBatch(db, batchId)) throw new Response("not found", { status: 404 });

  const form = await request.formData();

  // Retry is a submit button inside the same form as Add — a button carries one
  // name/value pair, so the item id travels as the value under its own name rather
  // than as a second field. Its presence is the intent.
  const retryRaw = form.get("retryItemId");
  if (retryRaw !== null) {
    const itemId = Number(retryRaw);
    const [item] = db.select().from(importItem)
      .where(and(eq(importItem.id, itemId), eq(importItem.batchId, batchId))).all();
    if (!item) throw new Response("item not found", { status: 404 });
    retryItem(db, item.id);
    await processBatch(db, batchId, getProviders(db));
    return null;
  }

  const intent = String(form.get("intent"));

  if (intent === "add") {
    const choices: { itemId: number; candidateIndex: number; status: string }[] = [];
    for (const key of form.keys()) {
      const match = /^include\.(\d+)$/.exec(key);
      if (!match) continue;
      const itemId = Number(match[1]);
      choices.push({
        itemId,
        candidateIndex: Number(form.get(`candidate.${itemId}`)),
        status: String(form.get(`status.${itemId}`) ?? "read"),
      });
    }
    if (!choices.length) return { error: "Nothing was selected." };

    try {
      // Validates batch ownership, candidate index and status itself, in one
      // transaction — a bad row takes the whole submission with it rather than
      // adding half a shelf.
      const added = addScannedBooks(db, batchId, choices);
      return { added };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  throw new Response("bad intent", { status: 400 });
}

export default function ScanBatchPage() {
  return <PageHeader title="Scan" />;
}
