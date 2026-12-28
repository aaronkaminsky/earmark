import { and, eq, isNotNull } from "drizzle-orm";
import { Form, Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import_.$batchId";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { importBatch, importItem } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { NETFLIX } from "../lib/history.server";
import { processBatch, resolveItemWithCandidate, retryItem, skipItem } from "../lib/import.server";
import { getProviders } from "../providers/index.server";
import { providerLabels } from "../providers/outage";
import type { WorkCandidate } from "../providers/types";
import { parseSjplTitle } from "../lib/normalize";
import { pageTitle } from "../lib/page-title";

export const meta = ({ params }: Route.MetaArgs) => pageTitle(`Batch #${params.batchId}`);

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  // Photo batches belong to Slice 1b's /scan review path, not this SJPL one: its
  // resolve intent defaults to source "sjpl" / status "read", which would misrecord
  // an owned-but-unread book as read from library history.
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, Number(params.batchId))).all();
  if (!batch || batch.source === "photo" || batch.source === NETFLIX) throw new Response("not found", { status: 404 });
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
  const batchId = Number(params.batchId);

  // Above the intent chain, not inside one branch: this route is the SJPL triage
  // table, and photo batches belong to /scan/:batchId, whose resolve defaults differ
  // (source "vision", per-book status). A POST runs before the loader's own guard, so
  // this is the only thing standing in the way. Self-contained on purpose — it must
  // not depend on processBatch's !isPhoto gate in another file.
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  if (!batch || batch.source === "photo" || batch.source === NETFLIX) throw new Response("not found", { status: 404 });

  const form = await request.formData();
  const intent = String(form.get("intent"));

  /** Every per-item intent scopes to the batch in the URL; a bare item id is not authority. */
  function itemInBatch(id: number) {
    const [item] = db.select().from(importItem)
      .where(and(eq(importItem.id, id), eq(importItem.batchId, batchId))).all();
    if (!item) throw new Response("item not found", { status: 404 });
    return item;
  }

  if (intent === "resolve") {
    const item = itemInBatch(Number(form.get("itemId")));
    const candidates = JSON.parse(item.candidates ?? "[]") as WorkCandidate[];
    const rawCandidateIndex = form.get("candidateIndex");
    if (rawCandidateIndex === null || rawCandidateIndex === "") {
      throw new Response("bad candidate index", { status: 400 });
    }
    const candidateIndex = Number(rawCandidateIndex);
    if (!Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= candidates.length) {
      throw new Response("bad candidate index", { status: 400 });
    }
    resolveItemWithCandidate(db, item.id, candidates[candidateIndex]);
  } else if (intent === "skip") {
    skipItem(db, itemInBatch(Number(form.get("itemId"))).id);
  } else if (intent === "retry") {
    retryItem(db, itemInBatch(Number(form.get("itemId"))).id);
    await processBatch(db, batchId, getProviders(db));
  } else if (intent === "retry_degraded") {
    db.update(importItem).set({
      status: "pending", error: null, candidates: null, unavailableProviders: null,
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(importItem.batchId, batchId),
      isNotNull(importItem.unavailableProviders),
    )).run();
    await processBatch(db, batchId, getProviders(db));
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
