import { and, eq } from "drizzle-orm";
import { useState } from "react";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import type { Route } from "./+types/_app.scan_.$batchId";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { CoverThumb } from "../components/CoverThumb";
import { PageHeader } from "../components/PageHeader";
import { ScanFind } from "../components/ScanFind";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { importBatch, importItem } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { processBatch, retryItem } from "../lib/import.server";
import { isValidCandidate } from "../lib/book-search.server";
import { isLibraryStatus, SCAN_STATUSES } from "../lib/library-status";
import { statusWord } from "../lib/status-label";
import { addScannedBooks, finishScan, scanBatch, scanCost, settleScanItem, totalVisionSpend, type ScanItem, type ScanPick } from "../lib/scan.server";
import { keepInPlace } from "../lib/scan-groups";
import { formatUsd } from "../lib/vision-pricing";
import { getProviders } from "../providers/index.server";
import { providerLabels } from "../providers/outage";
import { pageTitle } from "../lib/page-title";

export type GroupKey = "pick" | "ready" | "owned" | "no_match" | "added" | "set_aside";

export const GROUP_LABELS: Record<GroupKey, string> = {
  pick: "Pick a match",
  ready: "Ready to add",
  owned: "Already in your library",
  no_match: "No match",
  added: "Added",
  set_aside: "Set aside",
};

const OPEN = ["pending", "needs_review", "unresolved"];

/** The order the work needs doing: decisions first, settled rows last. */
const GROUP_ORDER: GroupKey[] = ["pick", "ready", "owned", "no_match", "added", "set_aside"];

/**
 * Candidate count decides before ownership does: a row with two candidates needs a
 * choice whether or not one of them is already on the shelf.
 */
function groupOf(item: ScanItem): GroupKey {
  if (item.status === "skipped") return "set_aside";
  if (item.status === "resolved" || item.status === "auto" || item.status === "duplicate") {
    return "added";
  }
  if (!item.candidates.length) return "no_match";
  if (item.candidates.length > 1) return "pick";
  return item.candidates[0].existing ? "owned" : "ready";
}

export const meta = ({ params }: Route.MetaArgs) => pageTitle(`Scan #${params.batchId}`);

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
    label: GROUP_LABELS[key],
    items: found.items.filter((i) => groupOf(i) === key),
  }));

  const open = found.items.filter((i) => OPEN.includes(i.status)).length;

  return {
    batchId,
    status,
    groups,
    open,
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
  // A direct lookup rather than scanBatch: the action only needs the batch's source,
  // not every candidate on every item annotated against the whole work catalog.
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  if (!batch || batch.source !== "photo") throw new Response("not found", { status: 404 });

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

  if (intent === "settle") {
    let pick: ScanPick;
    const chosen = form.get("candidate");
    if (chosen !== null) {
      let parsed: unknown = null;
      try { parsed = JSON.parse(String(chosen)); } catch { /* refused below */ }
      if (!isValidCandidate(parsed)) return { error: "That result can't be added. Search again." };
      pick = { candidate: parsed };
    } else {
      const title = String(form.get("title") ?? "").trim();
      if (!title) return { error: "Enter a title." };
      pick = { title, authors: String(form.get("authors") ?? "").split(",").map((a) => a.trim()).filter(Boolean) };
    }
    try {
      return { settled: settleScanItem(db, batchId, Number(form.get("itemId")), pick, String(form.get("status"))) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  if (intent === "retry_missing") {
    const missed = db.select().from(importItem)
      .where(and(eq(importItem.batchId, batchId), eq(importItem.status, "unresolved"))).all();
    for (const item of missed) retryItem(db, item.id);
    await processBatch(db, batchId, getProviders(db));
    return null;
  }

  if (intent === "done") {
    finishScan(db, batchId);
    return { done: true };
  }

  throw new Response("bad intent", { status: 400 });
}

export default function ScanBatchPage() {
  const { batchId, status, groups: loaded, open, cost, spend } = useLoaderData<typeof loader>();
  const data = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  // Rows settled from their own search stay where they are, saying what happened, until the page is next opened.
  const [kept, setKept] = useState<ReadonlyMap<number, GroupKey>>(new Map());
  const groups = keepInPlace(loaded, kept);

  const selectable = groups
    .filter((g) => g.key === "pick" || g.key === "ready" || g.key === "owned" || g.key === "set_aside")
    .flatMap((g) => g.items)
    .filter((i) => !i.workId && i.candidates.length > 0);

  return (
    <div>
      <PageHeader title={`Scan #${batchId}`} />

      <details className="mb-6">
        <summary className="cursor-pointer text-sm text-gray-500 dark:text-gray-400">
          Show the photo
        </summary>
        <img src={`/scans/${batchId}`} alt="The scanned shelf" className="mt-2 max-h-96 rounded-xl" />
      </details>

      {data && "error" in data && data.error ? (
        <p className="mb-4 text-sm text-red-600 dark:text-red-400">
          Nothing was added — {data.error}
        </p>
      ) : null}
      {data && "added" in data ? (
        <p className="mb-4 text-sm text-green-700 dark:text-green-400">
          Added {data.added} book{data.added === 1 ? "" : "s"}.
        </p>
      ) : null}

      <Form method="post">
        {groups.map((group) => {
          if (!group.items.length) return null;
          return (
            <section key={group.key} className="mb-6">
              <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
                {GROUP_LABELS[group.key]} <Badge>{group.key === "added" ? group.items.length : group.items.filter((i) => !i.workId).length}</Badge>
                {group.key === "no_match" && group.items.some((i) => !i.workId) ? (
                  <Button
                    type="submit" name="intent" value="retry_missing" variant="secondary" size="sm"
                    disabled={busy} className="ml-auto"
                  >
                    {busy ? "Looking…" : "Look them up again"}
                  </Button>
                ) : null}
              </h2>
              <ul className="space-y-2">
                {group.items.map((item) => {
                  // A set-aside row can still be added if it has something to add.
                  const addable = !item.workId && (group.key === "pick" || group.key === "ready" || group.key === "owned"
                    || (group.key === "set_aside" && item.candidates.length > 0));
                  const top = item.candidates[0];
                  // Has its own search, or did until it was settled there.
                  const findable = group.key === "no_match" || (group.key === "set_aside" && !item.candidates.length)
                    || (item.workId !== null && kept.has(item.id));
                  return (
                    <li
                      key={item.id}
                      className="rounded-xl bg-white p-3 text-sm shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
                    >
                      <div className={`flex gap-3 ${findable ? "items-start" : "items-center"}`}>
                        {addable ? (
                          <input
                            type="checkbox"
                            name={`include.${item.id}`}
                            defaultChecked={group.key !== "owned" && group.key !== "set_aside" && !top?.loose}
                            aria-label={`Add ${top?.title ?? item.book.title}`}
                          />
                        ) : null}
                        <CoverThumb coverUrl={top?.coverUrl} mediaType={top?.mediaType ?? "book"} />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium">
                            {item.workId ? (
                              <Link to={`/works/${item.workId}`} className="hover:text-orange-600 dark:hover:text-orange-400">
                                {top?.title ?? item.book.title}
                              </Link>
                            ) : (
                              top?.title ?? item.book.title
                            )}
                            {top?.authors.length ? ` — ${top.authors.join(", ")}` : ""}
                            {top ? (
                              <span className="ml-1 text-gray-500 dark:text-gray-400">[{top.provider}]</span>
                            ) : null}
                          </div>
                          <div className="text-xs italic text-gray-500 dark:text-gray-400">
                            read as: “{item.book.title}
                            {item.book.authors.length ? ` · ${item.book.authors.join(", ")}` : ""}”
                          </div>
                          {top?.loose && addable ? (
                            <div className="text-xs text-amber-600 dark:text-amber-400">
                              Close match. Tick it if it's the right book.
                            </div>
                          ) : null}
                          {group.key === "owned" && top?.existing ? (
                            <div className="mt-1">
                              <Badge tone={top.existing.status}>
                                Already in your library — {statusWord(top.existing.status, top.mediaType ?? "book")}
                              </Badge>
                            </div>
                          ) : null}
                          {group.key === "no_match" && item.unavailable.length ? (
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                                  <span className="text-xs text-amber-600 dark:text-amber-400">
                                    {providerLabels(item.unavailable)} unavailable during the run
                                  </span>
                                  {/* This row alone; "Look them up again" covers every missed book. */}
                                  <Button
                                    type="submit"
                                    name="retryItemId"
                                    value={item.id}
                                    variant="secondary"
                                    size="sm"
                                  >
                                    Retry
                                  </Button>
                            </div>
                          ) : null}
                          {findable ? (
                            <ScanFind
                              itemId={item.id} book={item.book} workId={item.workId} status={status}
                              onSettle={() => setKept((k) => new Map(k).set(item.id, group.key))}
                            />
                          ) : null}
                          {group.key === "pick" || (group.key === "set_aside" && item.candidates.length > 1) ? (
                            <div className="mt-2 space-y-1">
                              {item.candidates.map((c, idx) => (
                                <label key={idx} className="flex items-center gap-2 text-xs">
                                  <input
                                    type="radio"
                                    name={`candidate.${item.id}`}
                                    value={idx}
                                    defaultChecked={idx === 0}
                                  />
                                  {c.title} — {c.authors.join(", ")} [{c.provider}]
                                  {c.existing ? (
                                    <Badge tone={c.existing.status}>in library</Badge>
                                  ) : null}
                                </label>
                              ))}
                            </div>
                          ) : (
                            <input type="hidden" name={`candidate.${item.id}`} value="0" />
                          )}
                        </div>
                        {addable ? (
                          <Select name={`status.${item.id}`} defaultValue={status} aria-label={`Status for ${top?.title ?? item.book.title}`}>
                            {SCAN_STATUSES.map((s) => <option key={s} value={s}>{statusWord(s, "book", "title")}</option>)}
                          </Select>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}

        {selectable.length ? (
          <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-orange-50 md:bottom-0 p-3 text-sm dark:bg-orange-900/20">
            <span className="text-gray-600 dark:text-gray-300">
              {cost !== null ? `This scan cost ${formatUsd(cost)}. ` : ""}
              {formatUsd(spend.usd)} across {spend.scans} scan{spend.scans === 1 ? "" : "s"}.
            </span>
            <Button type="submit" name="intent" value="add" disabled={busy}>
              {busy ? "Adding…" : "Add books"}
            </Button>
          </div>
        ) : null}

        {/* After Add in the tree, so implicit submission (Enter) never lands on Done. */}
        {open > 0 ? (
          <div className="mt-4">
            <Button type="submit" name="intent" value="done" variant="secondary" disabled={busy}>
              Done with this scan
            </Button>
          </div>
        ) : null}
      </Form>

      <p className="mt-6 text-sm">
        <Link to="/scan" className="underline hover:text-orange-600 dark:hover:text-orange-400">
          Scan another shelf
        </Link>
      </p>
    </div>
  );
}
