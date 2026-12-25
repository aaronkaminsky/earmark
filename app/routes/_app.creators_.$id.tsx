import { eq } from "drizzle-orm";
import { data, Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.creators_.$id";
import { Backlist } from "../components/Backlist";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { RenameNotice, type RenameProblem } from "../components/RenameNotice";
import { Select } from "../components/Select";
import { SeriesSuggestions } from "../components/SeriesSuggestions";
import { getDb } from "../db/client.server";
import { creator } from "../db/schema";
import { throwAsResponse } from "../lib/action-error";
import { requireAuth } from "../lib/auth.server";
import type { CollectedIn } from "../lib/collected-in";
import { collectionsForRows } from "../lib/collected-in.server";
import { creatorDetail, CreatorNameTakenError, creatorsOtherThan, deleteCreator, mergeCreators, renameCreator } from "../lib/creators.server";
import { FOLLOW_STATUSES, getCreatorFollow, setCreatorFollowStatus, type FollowStatus } from "../lib/follows.server";
import { isLibraryStatus } from "../lib/library-status";
import { CAN_UNDO } from "../lib/merge-entries";
import { isReleasePlotsRunning, maybeStartReleasePlots } from "../lib/release-plots.server";
import {
  addReleaseToLibrary, checkCreatorNow, creatorCandidates, dismissReleases, releaseIdsForCreator,
} from "../lib/releases.server";
import { hardcoverErrorMessage } from "../lib/hardcover-link.server";
import { linkSuggestedSeries, suggestSeries, worksWithoutSeries } from "../lib/series-suggestions.server";
import type { SeriesSuggestion } from "../lib/series-suggestions";
import { getProviders, getSeriesSource } from "../providers/index.server";
import { pageTitle } from "../lib/page-title";
import { deleted, merged, recordUndo } from "../lib/undo.server";

/** What the "Not in a series" box shows; null without a series source. Looks up only when the URL asks. */
async function loadSuggestions(db: ReturnType<typeof getDb>, creatorId: number, asked: boolean) {
  const source = getSeriesSource(db);
  if (!source?.seriesByIsbn) return null;
  const unplaced = worksWithoutSeries(db, creatorId).length;
  let rows: SeriesSuggestion[] = [];
  let error: string | null = null;
  if (asked) {
    try {
      rows = await suggestSeries(db, source, creatorId);
    } catch (e) {
      console.error("series suggestions failed:", e);
      error = hardcoverErrorMessage(e);
    }
  }
  return { unplaced, asked, error, rows };
}

export const meta = ({ loaderData }: Route.MetaArgs) => pageTitle(loaderData?.creator.name ?? "Not found");

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const id = Number(params.id);
  const detail = creatorDetail(db, id);
  if (!detail) throw new Response("creator not found", { status: 404 });
  maybeStartReleasePlots(db, { providers: getProviders(db), seriesSource: getSeriesSource(db) });
  const url = new URL(request.url);
  const mergeQ = url.searchParams.get("mergeQ")?.trim() ?? "";
  const backlistQ = url.searchParams.get("backlistQ")?.trim() ?? "";
  const allCandidates = creatorCandidates(db, id);
  const needle = backlistQ.toLowerCase();
  const candidates = needle
    ? allCandidates.filter((c) => c.title.toLowerCase().includes(needle))
    : allCandidates;
  let collectedIn: Record<number, CollectedIn[]> = {};
  try {
    collectedIn = await collectionsForRows(db, getSeriesSource(db), candidates);
  } catch (e) {
    console.error("creator page: could not match the backlist with collections", e);
  }
  return {
    creator: detail, mergeCandidates: creatorsOtherThan(db, id, mergeQ), mergeQ,
    follow: getCreatorFollow(db, id),
    candidates, collectedIn, backlistQ, looking: isReleasePlotsRunning(),
    suggest: await loadSuggestions(db, id, url.searchParams.get("suggest") === "1"),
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
      throwAsResponse(e);
    }
    return redirect(`/creators/${id}`);
  }

  if (intent === "delete_creator") {
    const row = db.select().from(creator).where(eq(creator.id, id)).get();
    if (!row) throw new Response("creator not found", { status: 404 });
    try {
      recordUndo(db, deleted("creator", row), () => deleteCreator(db, id));
    } catch (e) {
      throwAsResponse(e);
    }
    return redirect("/creators");
  }

  if (intent === "merge_creator") {
    const sourceId = Number(form.get("sourceId"));
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      throw new Response("bad creator", { status: 400 });
    }
    const [target, source] = [id, sourceId].map((x) => db.select().from(creator).where(eq(creator.id, x)).get());
    if (!target || !source) throw new Response("creator not found", { status: 404 });
    recordUndo(db, merged("creator", source, target), () => mergeCreators(db, id, sourceId));
    return redirect(`/creators/${id}`);
  }

  if (intent === "find_backlist") {
    await checkCreatorNow(db, id, getProviders(db));
    return redirect(`/creators/${id}`);
  }

  if (intent === "link_suggested") {
    const source = getSeriesSource(db);
    if (!source) throw new Response("no series source", { status: 400 });
    const picks = new Map(form.getAll("workId").map((w) => [Number(w), String(form.get(`series-${w}`))]));
    try {
      await linkSuggestedSeries(db, source, id, picks);
    } catch (e) {
      if (e instanceof Error && e.message === "series was not offered") throw new Response(e.message, { status: 400 });
      console.error("linking suggested series failed:", e);
      return data({ suggestError: hardcoverErrorMessage(e) }, { status: 502 });
    }
    return redirect(`/creators/${id}?suggest=1`);
  }

  if (intent === "dismiss_candidates" || intent === "add_backlist" || intent === "add_selected") {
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
    if (intent === "add_selected") {
      // No status control of its own, so a status the book already has is kept (as in addReleasesToSeries).
      db.transaction(() => {
        for (const releaseId of ids) {
          addReleaseToLibrary(db, releaseId, { status: "want_to_read", linkSeries: false, preserveExistingStatus: true });
        }
      });
      return redirect(`/creators/${id}?suggest=1`);
    }
    const status = String(form.get("status"));
    if (!isLibraryStatus(status)) throw new Response("bad status", { status: 400 });
    for (const releaseId of ids) {
      addReleaseToLibrary(db, releaseId, { status, linkSeries: false });
    }
    return redirect(`/creators/${id}?suggest=1`);
  }

  throw new Response("bad intent", { status: 400 });
}

export default function CreatorPage() {
  const { creator, mergeCandidates, mergeQ, follow, candidates, collectedIn, backlistQ, looking, suggest } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const rename = result && "rename" in result ? result.rename : undefined;
  const suggestError = result && "suggestError" in result ? result.suggestError : null;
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
              onSubmit={(e) => { if (!confirm(`Merge "${creator.name}" into "${rename.taken?.name}"? ${CAN_UNDO}`)) e.preventDefault(); }}
            >
              <input type="hidden" name="intent" value="merge_creator" />
              <input type="hidden" name="sourceId" value={creator.id} />
              <Button type="submit" variant="secondary" size="sm">Merge {creator.name} into them</Button>
            </Form>
          </RenameNotice>
        ) : null}
      </div>

      {suggest ? <SeriesSuggestions key={`suggest-${creator.id}`} {...suggest} error={suggestError ?? suggest.error} /> : null}

      <Backlist key={creator.id} candidates={candidates} backlistQ={backlistQ} creatorName={creator.name} looking={looking} collectedIn={collectedIn} />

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
          The creator you pick is absorbed into {creator.name} and then deleted. {CAN_UNDO}
        </p>
        <Form method="get" className="mb-2 flex flex-wrap items-center gap-2">
          <Input name="mergeQ" defaultValue={mergeQ} placeholder="Filter creators by name" className="w-52" aria-label="Filter merge candidates by name" />
          <Button type="submit" variant="secondary" size="sm">Filter creators</Button>
        </Form>
        {mergeCandidates.rows.length ? (
          <Form
            method="post"
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => { if (!confirm(`Merge that creator into "${creator.name}"? ${CAN_UNDO}`)) e.preventDefault(); }}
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
