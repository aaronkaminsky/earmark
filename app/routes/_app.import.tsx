import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { createBatchFromJsonl, processBatch } from "../lib/import.server";
import { getProviders } from "../providers/index.server";
import { importBatch, importItem } from "../db/schema";
import { eq } from "drizzle-orm";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const batches = db.select().from(importBatch).all().map((b) => {
    const items = db.select().from(importItem).where(eq(importItem.batchId, b.id)).all();
    const counts: Record<string, number> = {};
    for (const i of items) counts[i.status] = (counts[i.status] ?? 0) + 1;
    return { ...b, counts, total: items.length };
  });
  return { batches };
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
    await processBatch(db, batchId, getProviders(db));
    return redirect(`/import/${batchId}`);
  }
  throw new Response("bad intent", { status: 400 });
}

export default function ImportPage() {
  const { batches } = useLoaderData<typeof loader>();
  const data = useActionData<typeof action>();
  return (
    <div>
      <h1>Import</h1>
      <Form method="post">
        <input type="hidden" name="intent" value="create" />
        <textarea name="jsonl" rows={6} placeholder="Paste JSONL from scripts/parse_sjpl_export.py" />
        {data?.error ? <p>{data.error}</p> : null}
        <button type="submit">Stage import</button>
      </Form>
      <table>
        <thead><tr><th>Batch</th><th>Status</th><th>Counts</th><th></th></tr></thead>
        <tbody>
          {batches.map((b) => (
            <tr key={b.id}>
              <td><Link to={`/import/${b.id}`}>#{b.id} ({b.total} items)</Link></td>
              <td>{b.status}</td>
              <td>{Object.entries(b.counts).map(([k, v]) => `${k}:${v}`).join(" ")}</td>
              <td>
                <Form method="post">
                  <input type="hidden" name="intent" value="process" />
                  <input type="hidden" name="batchId" value={b.id} />
                  <button type="submit">Process</button>
                </Form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
