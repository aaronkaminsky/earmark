import { eq, notInArray } from "drizzle-orm";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { HistoryLoad } from "../components/HistoryLoad";
import { PageHeader } from "../components/PageHeader";
import { Textarea } from "../components/Textarea";
import { getDb } from "../db/client.server";
import { importBatch, importItem } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { HISTORY_PATH } from "../lib/history";
import { NETFLIX, netflixBatch } from "../lib/history.server";
import { createBatchFromJsonl, processBatch } from "../lib/import.server";
import { getProviders } from "../providers/index.server";
import { pageTitle } from "../lib/page-title";
import { HEADING, TEXT_BUTTON } from "../lib/ui";

export const meta = () => pageTitle("Import");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  // Photo batches go through the vision review path (Slice 1b's /scan), not this
  // SJPL-import list: resolving an item here defaults to source "sjpl" / status
  // "read", which would misrecord an owned-but-unread book as read from library history.
  // Netflix history has its own page too.
  const batches = db.select().from(importBatch).where(notInArray(importBatch.source, ["photo", NETFLIX])).all().map((b) => {
    const items = db.select().from(importItem).where(eq(importItem.batchId, b.id)).all();
    const counts: Record<string, number> = {};
    for (const i of items) counts[i.status] = (counts[i.status] ?? 0) + 1;
    return { ...b, counts, total: items.length };
  });
  const history = netflixBatch(db);
  const waiting = history === null ? [] : db.select({ status: importItem.status }).from(importItem).where(eq(importItem.batchId, history)).all();
  return { batches, netflix: { total: waiting.length, left: waiting.filter((r) => r.status !== "resolved" && r.status !== "skipped").length } };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = form.get("intent");
  if (intent === "create") {
    const jsonl = String(form.get("jsonl") ?? "");
    try {
      const { batchId } = createBatchFromJsonl(db, jsonl);
      return redirect(`/import/${batchId}`);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (intent === "process") {
    const batchId = Number(form.get("batchId"));
    if (batchId === netflixBatch(db)) throw new Response("not found", { status: 404 });
    await processBatch(db, batchId, getProviders(db));
    return redirect(`/import/${batchId}`);
  }
  throw new Response("bad intent", { status: 400 });
}

export default function ImportPage() {
  const { batches, netflix } = useLoaderData<typeof loader>();
  const data = useActionData<typeof action>();
  return (
    <div>
      <PageHeader title="Import" />
      <section className="mb-8">
        <h2 className={HEADING}>Netflix history</h2>
        {netflix.total ? (
          <p className="text-sm">
            <Link to={HISTORY_PATH} className={TEXT_BUTTON}>{netflix.left ? "Carry on with the review" : "Open the review"}</Link>
            <span className="text-gray-500 dark:text-gray-400">{netflix.left ? ` · ${netflix.left} of ${netflix.total} titles left` : " · every title is decided"}</span>
          </p>
        ) : <HistoryLoad />}
      </section>
      <h2 className={HEADING}>Library checkouts</h2>
      <Form method="post" className="mb-6 space-y-2">
        <input type="hidden" name="intent" value="create" />
        <Textarea name="jsonl" rows={6} placeholder="Paste JSONL from scripts/parse_sjpl_export.py" className="w-full" />
        {data?.error ? <p className="text-sm text-red-600 dark:text-red-400">{data.error}</p> : null}
        <Button type="submit">Stage import</Button>
      </Form>
      <div className="overflow-x-auto rounded-xl bg-white shadow-card dark:bg-gray-900 dark:shadow-card-dark">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <th className="px-4 py-3">Batch</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Counts</th><th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {batches.map((b) => (
              <tr key={b.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                <td className="px-4 py-2"><Link to={`/import/${b.id}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">#{b.id} ({b.total} items)</Link></td>
                <td className="px-4 py-2"><Badge>{b.status}</Badge></td>
                <td className="px-4 py-2 text-gray-600 dark:text-gray-400">{Object.entries(b.counts).map(([k, v]) => `${k}:${v}`).join(" ")}</td>
                <td className="px-4 py-2">
                  <Form method="post">
                    <input type="hidden" name="intent" value="process" />
                    <input type="hidden" name="batchId" value={b.id} />
                    <Button type="submit" variant="secondary">Process</Button>
                  </Form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
