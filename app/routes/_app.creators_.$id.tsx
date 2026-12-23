import { eq } from "drizzle-orm";
import { data, Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.creators_.$id";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { RenameNotice, type RenameProblem } from "../components/RenameNotice";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { creator } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { creatorDetail, CreatorNameTakenError, creatorsOtherThan, deleteCreator, mergeCreators, renameCreator } from "../lib/creators.server";
import { FOLLOW_STATUSES, getCreatorFollow, setCreatorFollowStatus, type FollowStatus } from "../lib/follows.server";
import { isLibraryStatus, LIBRARY_STATUSES } from "../lib/library-status";
import {
  addReleaseToLibrary, checkCreatorNow, creatorCandidates, dismissReleases, releaseIdsForCreator,
} from "../lib/releases.server";
import { getProviders } from "../providers/index.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const id = Number(params.id);
  const detail = creatorDetail(db, id);
  if (!detail) throw new Response("creator not found", { status: 404 });
  const url = new URL(request.url);
  const mergeQ = url.searchParams.get("mergeQ")?.trim() ?? "";
  const backlistQ = url.searchParams.get("backlistQ")?.trim() ?? "";
  const allCandidates = creatorCandidates(db, id);
  const needle = backlistQ.toLowerCase();
  const candidates = needle
    ? allCandidates.filter((c) => c.title.toLowerCase().includes(needle))
    : allCandidates;
  return {
    creator: detail, mergeCandidates: creatorsOtherThan(db, id, mergeQ), mergeQ,
    follow: getCreatorFollow(db, id),
    candidates, backlistQ,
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
    const name = String(form.get("name") ?? "");
    const refuse = (rename: RenameProblem) => data({ rename }, { status: 400 });
    if (!name.trim()) return refuse({ error: "Enter a name.", name });
    try {
      renameCreator(db, id, name);
    } catch (e) {
      if (e instanceof CreatorNameTakenError) {
        return refuse({ error: `Another creator is already called "${e.taken.name}".`, name, taken: e.taken });
      }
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

  if (intent === "find_backlist") {
    await checkCreatorNow(db, id, getProviders(db));
    return redirect(`/creators/${id}`);
  }

  if (intent === "dismiss_candidates" || intent === "add_backlist") {
    const ids = form.getAll("releaseId").map((v) => Number(v));
    if (!ids.length) return redirect(`/creators/${id}`);
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) {
      throw new Response("bad release", { status: 400 });
    }
    // Same allowlist shape /series/:id uses: a submitted id must belong to THIS follow, so a
    // crafted POST cannot reach another creator's candidates.
    const allowed = new Set(releaseIdsForCreator(db, id));
    if (ids.some((n) => !allowed.has(n))) {
      throw new Response("release does not belong to this creator", { status: 400 });
    }
    if (intent === "dismiss_candidates") {
      dismissReleases(db, ids);
      return redirect(`/creators/${id}`);
    }
    const status = String(form.get("status"));
    if (!isLibraryStatus(status)) throw new Response("bad status", { status: 400 });
    for (const releaseId of ids) {
      addReleaseToLibrary(db, releaseId, { status, linkSeries: false });
    }
    return redirect(`/creators/${id}`);
  }

  throw new Response("bad intent", { status: 400 });
}

export default function CreatorPage() {
  const { creator, mergeCandidates, mergeQ, follow, candidates, backlistQ } = useLoaderData<typeof loader>();
  const rename = useActionData<typeof action>()?.rename;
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

        {/* Keyed so that merging into another creator from the notice shows their name, not the refused one. */}
        <Form key={creator.id} method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="rename" />
          <Input name="name" defaultValue={rename?.name ?? creator.name} aria-label="Creator name" />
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

        {rename ? (
          <RenameNotice problem={rename} takenHref={rename.taken && `/creators/${rename.taken.id}`}>
            <Form
              method="post" action={`/creators/${rename.taken?.id}`}
              onSubmit={(e) => { if (!confirm(`Merge "${creator.name}" into "${rename.taken?.name}"? This cannot be undone.`)) e.preventDefault(); }}
            >
              <input type="hidden" name="intent" value="merge_creator" />
              <input type="hidden" name="sourceId" value={creator.id} />
              <Button type="submit" variant="secondary" size="sm">Merge {creator.name} into them</Button>
            </Form>
          </RenameNotice>
        ) : null}
      </div>

      <Backlist candidates={candidates} backlistQ={backlistQ} creatorId={creator.id} />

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

function Backlist({
  candidates, backlistQ, creatorId,
}: {
  candidates: { id: number; title: string; publicationDate: string | null; state: string }[];
  backlistQ: string;
  creatorId: number;
}) {
  const bulkId = `backlist-bulk-${creatorId}`;
  return (
    <Card className="mb-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          Backlist <span className="font-normal text-gray-500 dark:text-gray-400">({candidates.length})</span>
        </h2>
        <Form method="post">
          <input type="hidden" name="intent" value="find_backlist" />
          <Button type="submit" variant="secondary">Find their backlist</Button>
        </Form>
      </div>

      <Form method="get" className="mb-3 flex items-center gap-2">
        <Input name="backlistQ" defaultValue={backlistQ} placeholder="Filter by title" aria-label="Filter backlist" />
        <Button type="submit" variant="secondary" size="sm">Filter backlist</Button>
      </Form>

      {candidates.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {backlistQ ? "No backlist candidates match that filter." : "No backlist candidates. Use “Find their backlist” to look."}
        </p>
      ) : (
        <>
          <Form method="post" id={bulkId} className="mb-2 flex flex-wrap items-center gap-2">
            <input type="hidden" name="intent" value="dismiss_candidates" />
            <Button type="submit" variant="secondary" size="sm">Dismiss selected</Button>
          </Form>
          <ul className="space-y-1">
            {candidates.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 py-1 text-sm">
                <input type="checkbox" name="releaseId" value={r.id} form={bulkId} aria-label={`Select ${r.title}`} />
                <span className="flex-1">
                  {r.title}
                  {r.publicationDate ? (
                    <span className="ml-2 text-gray-500 dark:text-gray-400">{r.publicationDate}</span>
                  ) : null}
                </span>
                <Form method="post" className="flex items-center gap-1">
                  <input type="hidden" name="intent" value="add_backlist" />
                  <input type="hidden" name="releaseId" value={r.id} />
                  <Select name="status" defaultValue="read" aria-label={`Status for ${r.title}`}>
                    {LIBRARY_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </Select>
                  <Button type="submit" size="sm">Add</Button>
                </Form>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
