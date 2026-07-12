import { Form, Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import_.$batchId";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.server";
import { importItem } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { processBatch, resolveItemWithCandidate, retryItem, skipItem } from "../lib/import.server";
import { getProviders } from "../providers/index.server";
import type { WorkCandidate } from "../providers/types";
import { parseSjplTitle } from "../lib/normalize";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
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
      return { ...i, display, candidateList };
    });
  return { items, batchId: params.batchId };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const itemId = Number(form.get("itemId"));
  if (intent === "resolve") {
    const [item] = db.select().from(importItem).where(eq(importItem.id, itemId)).all();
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
  } else {
    throw new Response("bad intent", { status: 400 });
  }
  return null;
}

function ItemActions({ id }: { id: number }) {
  return (
    <>
      <Form method="post" style={{ display: "inline" }}>
        <input type="hidden" name="intent" value="skip" />
        <input type="hidden" name="itemId" value={id} />
        <button type="submit">Skip</button>
      </Form>{" "}
      <Form method="post" style={{ display: "inline" }}>
        <input type="hidden" name="intent" value="retry" />
        <input type="hidden" name="itemId" value={id} />
        <button type="submit">Retry</button>
      </Form>
    </>
  );
}

export default function BatchPage() {
  const { items, batchId } = useLoaderData<typeof loader>();
  const groups = ["needs_review", "unresolved", "pending", "auto", "duplicate", "resolved", "skipped"];
  return (
    <div>
      <h1>Batch #{batchId}</h1>
      {groups.map((g) => {
        const rows = items.filter((i) => i.status === g);
        if (!rows.length) return null;
        return (
          <section key={g}>
            <h2>{g} ({rows.length})</h2>
            <ul>
              {rows.map((i) => (
                <li key={i.id}>
                  {i.workId ? <Link to={`/works/${i.workId}`}>{i.display}</Link> : i.display}
                  {i.error ? <em> — {i.error}</em> : null}
                  {g === "needs_review" &&
                    i.candidateList.map((c, idx) => (
                      <Form method="post" key={idx} style={{ display: "inline" }}>
                        <input type="hidden" name="intent" value="resolve" />
                        <input type="hidden" name="itemId" value={i.id} />
                        <input type="hidden" name="candidateIndex" value={idx} />
                        <button type="submit">
                          {c.title} — {c.authors.join(", ")} ({c.provider})
                        </button>
                      </Form>
                    ))}
                  {(g === "needs_review" || g === "unresolved") && <ItemActions id={i.id} />}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
