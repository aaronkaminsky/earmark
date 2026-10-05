import { eq } from "drizzle-orm";
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.creators_.$id";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { creator } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { creatorDetail, creatorsOtherThan, deleteCreator, mergeCreators, renameCreator } from "../lib/creators.server";
import { FOLLOW_STATUSES, getCreatorFollow, setCreatorFollowStatus, type FollowStatus } from "../lib/follows.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const id = Number(params.id);
  const detail = creatorDetail(db, id);
  if (!detail) throw new Response("creator not found", { status: 404 });
  const url = new URL(request.url);
  const mergeQ = url.searchParams.get("mergeQ")?.trim() ?? "";
  return {
    creator: detail, mergeCandidates: creatorsOtherThan(db, id, mergeQ), mergeQ,
    follow: getCreatorFollow(db, id),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const id = Number(params.id);

  if (intent === "follow") {
    const status = String(form.get("status"));
    if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) {
      throw new Response("bad status", { status: 400 });
    }
    const [row] = db.select().from(creator).where(eq(creator.id, id)).all();
    if (!row) throw new Response("creator not found", { status: 404 });
    setCreatorFollowStatus(db, id, status as FollowStatus);
    return redirect(`/creators/${id}`);
  }

  if (intent === "rename") {
    try {
      renameCreator(db, id, String(form.get("name") ?? ""));
    } catch (e) {
      const message = e instanceof Error ? e.message : "rename failed";
      throw new Response(message, { status: message === "creator not found" ? 404 : 400 });
    }
    return redirect(`/creators/${id}`);
  }

  if (intent === "delete_creator") {
    try {
      deleteCreator(db, id);
    } catch (e) {
      const message = e instanceof Error ? e.message : "delete failed";
      throw new Response(message, { status: message === "creator not found" ? 404 : 400 });
    }
    return redirect("/creators");
  }

  if (intent === "merge_creator") {
    const sourceId = Number(form.get("sourceId"));
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      throw new Response("bad creator", { status: 400 });
    }
    try {
      mergeCreators(db, id, sourceId);
    } catch (e) {
      const message = e instanceof Error ? e.message : "merge failed";
      throw new Response(message, { status: message === "creator not found" ? 404 : 400 });
    }
    return redirect(`/creators/${id}`);
  }

  throw new Response("bad intent", { status: 400 });
}

export default function CreatorPage() {
  const { creator, mergeCandidates, mergeQ, follow } = useLoaderData<typeof loader>();
  return (
    <div>
      <PageHeader title={creator.name} />

      <div className="mb-6 flex flex-wrap gap-3">
        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="follow" />
          {follow?.status === "active" ? (
            <>
              <input type="hidden" name="status" value="archived" />
              <Button type="submit" variant="secondary">Archive</Button>
            </>
          ) : follow ? (
            <>
              <input type="hidden" name="status" value="active" />
              <Button type="submit" variant="secondary">Resume watching</Button>
            </>
          ) : (
            <>
              <input type="hidden" name="status" value="active" />
              <Button type="submit">Follow</Button>
            </>
          )}
        </Form>

        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="rename" />
          <Input name="name" defaultValue={creator.name} aria-label="Creator name" />
          <Button type="submit" variant="secondary">Rename</Button>
        </Form>

        {creator.works.length === 0 ? (
          <Form
            method="post"
            onSubmit={(e) => { if (!confirm(`Delete "${creator.name}"?`)) e.preventDefault(); }}
          >
            <input type="hidden" name="intent" value="delete_creator" />
            <Button type="submit" variant="secondary">Delete creator</Button>
          </Form>
        ) : null}
      </div>

      <Card>
        <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
          Works ({new Set(creator.works.map((w) => w.workId)).size})
        </h2>
        {creator.works.length ? (
          <ul className="space-y-1.5 text-sm">
            {creator.works.map((w) => (
              <li key={`${w.workId}-${w.role}`}>
                <Link to={`/works/${w.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link>
                {w.seriesNames ? <span className="text-gray-500 dark:text-gray-400"> · {w.seriesNames}</span> : null}
                {w.role !== "author" ? <span className="text-gray-500 dark:text-gray-400"> · {w.role}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            No works. This creator can be deleted.
          </p>
        )}
      </Card>

      <Card className="mt-6">
        <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">Merge another creator into this one</h2>
        <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
          The creator you pick is absorbed into {creator.name} and then deleted. This cannot be undone.
        </p>
        <Form method="get" className="mb-2 flex flex-wrap items-center gap-2">
          <Input name="mergeQ" defaultValue={mergeQ} placeholder="Filter creators by name" className="w-52" aria-label="Filter merge candidates by name" />
          <Button type="submit" variant="secondary" size="sm">Filter creators</Button>
        </Form>
        {mergeCandidates.rows.length ? (
          <Form
            method="post"
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => { if (!confirm(`Merge that creator into "${creator.name}"? This cannot be undone.`)) e.preventDefault(); }}
          >
            <input type="hidden" name="intent" value="merge_creator" />
            <Select name="sourceId" className="min-w-56" aria-label="Creator to absorb">
              {mergeCandidates.rows.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} — {c.workCount} {c.workCount === 1 ? "work" : "works"}
                </option>
              ))}
            </Select>
            <Button type="submit" variant="secondary" size="sm">Merge into this creator</Button>
          </Form>
        ) : (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {mergeQ ? `No creators matching "${mergeQ}".` : "No other creators to merge."}
          </p>
        )}
        {mergeCandidates.truncated ? (
          <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
            Showing the 50 most-credited matches. Filter to narrow the list.
          </p>
        ) : null}
      </Card>
    </div>
  );
}
