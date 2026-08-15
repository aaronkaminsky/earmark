import { and, eq, isNotNull } from "drizzle-orm";
import { Form, Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import_.$batchId";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { importBatch, importItem } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { processBatch, resolveItemWithCandidate, retryItem, skipItem } from "../lib/import.server";
import { getProviders } from "../providers/index.server";
import { providerLabels } from "../providers/outage";
import type { WorkCandidate } from "../providers/types";
import { parseSjplTitle } from "../lib/normalize";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  // Photo batches belong to Slice 1b's /scan review path, not this SJPL one: its
  // resolve intent defaults to source "sjpl" / status "read", which would misrecord
  // an owned-but-unread book as read from library history.
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, Number(params.batchId))).all();
  if (batch?.source === "photo") throw new Response("not found", { status: 404 });
  const items = db.select().from(importItem)
    .where(eq(importItem.batchId, Number(params.batchId))).all()
    .map((i) => {
      let display: string;
      try {
        display = parseSjplTitle((JSON.parse(i.raw).title as string) ?? "(untitled)");
      } catch {
        display = i.raw.slice(0, 80);
      }
      let candidateList: WorkCandidate[];
      try {
        candidateList = i.candidates ? (JSON.parse(i.candidates) as WorkCandidate[]) : [];
      } catch {
        candidateList = [];
      }
      let unavailableNames: string[];
      try {
        unavailableNames = i.unavailableProviders ? (JSON.parse(i.unavailableProviders) as string[]) : [];
      } catch {
        unavailableNames = [];
      }
      return { ...i, display, candidateList, unavailableNames };
    });

  const names = new Set<string>();
  const outage = { providers: [] as string[], requeued: 0, degraded: 0 };
  for (const i of items) {
    if (!i.unavailableNames.length) continue;
    for (const n of i.unavailableNames) names.add(n);
    if (i.status === "pending") outage.requeued++;
    else outage.degraded++;
  }
  outage.providers = [...names];

  return { items, batchId: params.batchId, outage };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const itemId = Number(form.get("itemId"));
  if (intent === "resolve") {
    // Same guard as the loader: a POST runs the action first, so the loader's photo-batch
    // 404 never executes on the way in. Scope the item lookup to the batch named in the
    // URL too, or an item from any batch could be resolved through any batch's URL.
    const [batch] = db.select().from(importBatch).where(eq(importBatch.id, Number(params.batchId))).all();
    if (batch?.source === "photo") throw new Response("not found", { status: 404 });
    const [item] = db.select().from(importItem)
      .where(and(eq(importItem.id, itemId), eq(importItem.batchId, Number(params.batchId)))).all();
    if (!item) throw new Response("item not found", { status: 404 });
    const candidates = JSON.parse(item.candidates ?? "[]") as WorkCandidate[];
    const rawCandidateIndex = form.get("candidateIndex");
    if (rawCandidateIndex === null || rawCandidateIndex === "") {
      throw new Response("bad candidate index", { status: 400 });
    }
    const candidateIndex = Number(rawCandidateIndex);
    if (!Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= candidates.length) {
      throw new Response("bad candidate index", { status: 400 });
    }
    resolveItemWithCandidate(db, itemId, candidates[candidateIndex]);
  } else if (intent === "skip") {
    skipItem(db, itemId);
  } else if (intent === "retry") {
    retryItem(db, itemId);
    await processBatch(db, Number(params.batchId), getProviders(db));
  } else if (intent === "retry_degraded") {
    db.update(importItem).set({
      status: "pending", error: null, candidates: null, unavailableProviders: null,
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(importItem.batchId, Number(params.batchId)),
      isNotNull(importItem.unavailableProviders),
    )).run();
    await processBatch(db, Number(params.batchId), getProviders(db));
  } else {
    throw new Response("bad intent", { status: 400 });
  }
  return null;
}

function ItemActions({ id }: { id: number }) {
  return (
    <span className="flex gap-2">
      <Form method="post">
        <input type="hidden" name="intent" value="skip" />
        <input type="hidden" name="itemId" value={id} />
        <Button type="submit" variant="secondary" size="sm">Skip</Button>
      </Form>
      <Form method="post">
        <input type="hidden" name="intent" value="retry" />
        <input type="hidden" name="itemId" value={id} />
        <Button type="submit" variant="secondary" size="sm">Retry</Button>
      </Form>
    </span>
  );
}

const GROUP_LABELS: Record<string, string> = {
  needs_review: "Needs review", unresolved: "Unresolved", pending: "Pending",
  auto: "Auto-resolved", duplicate: "Duplicate", resolved: "Resolved", skipped: "Skipped",
};

export default function BatchPage() {
  const { items, batchId, outage } = useLoaderData<typeof loader>();
  const groups = ["needs_review", "unresolved", "pending", "auto", "duplicate", "resolved", "skipped"];
  return (
    <div>
      <PageHeader title={`Batch #${batchId}`} />
      {outage.providers.length ? (
        <div className="mb-6 rounded-xl bg-white p-3 text-sm shadow-raised dark:bg-gray-900 dark:shadow-raised-dark">
          <p className="text-amber-600 dark:text-amber-400">
            {providerLabels(outage.providers)} {outage.providers.length === 1 ? "was" : "were"}{" "}
            unavailable during the last run.
          </p>
          <p className="mt-1 text-gray-500 dark:text-gray-400">
            {outage.requeued
              ? `${outage.requeued} item${outage.requeued === 1 ? "" : "s"} left to retry on the next run. `
              : ""}
            {outage.degraded
              ? `${outage.degraded} item${outage.degraded === 1 ? "" : "s"} resolved from the remaining sources only.`
              : ""}
          </p>
          <Form method="post" className="mt-2">
            <input type="hidden" name="intent" value="retry_degraded" />
            <Button type="submit" variant="secondary" size="sm">
              Retry {outage.requeued + outage.degraded}{" "}
              item{outage.requeued + outage.degraded === 1 ? "" : "s"}
            </Button>
          </Form>
        </div>
      ) : null}
      {groups.map((g) => {
        const rows = items.filter((i) => i.status === g);
        if (!rows.length) return null;
        return (
          <section key={g} className="mb-6">
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
              {GROUP_LABELS[g] ?? g} <Badge>{rows.length}</Badge>
            </h2>
            <ul className="space-y-2">
              {rows.map((i) => (
                <li
                  key={i.id}
                  className="rounded-xl bg-white p-3 text-sm shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {i.workId ? <Link to={`/works/${i.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{i.display}</Link> : i.display}
                      {i.error ? <em className="ml-2 text-red-600 dark:text-red-400"> — {i.error}</em> : null}
                      {i.unavailableNames.length ? (
                        <em className="ml-2 text-amber-600 dark:text-amber-400">
                          {" "}— {providerLabels(i.unavailableNames)} unavailable
                        </em>
                      ) : null}
                    </span>
                    {(g === "needs_review" || g === "unresolved" ||
                      (g === "pending" && i.unavailableNames.length > 0)) && <ItemActions id={i.id} />}
                  </div>
                  {g === "needs_review" && i.candidateList.length ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {i.candidateList.map((c, idx) => (
                        <Form method="post" key={idx}>
                          <input type="hidden" name="intent" value="resolve" />
                          <input type="hidden" name="itemId" value={i.id} />
                          <input type="hidden" name="candidateIndex" value={idx} />
                          <Button type="submit" variant="secondary" className="text-xs">
                            {c.title} — {c.authors.join(", ")} ({c.provider})
                          </Button>
                        </Form>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
