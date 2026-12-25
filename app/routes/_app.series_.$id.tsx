import { eq } from "drizzle-orm";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.series_.$id";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { PageHeader } from "../components/PageHeader";
import { RowMenu } from "../components/RowMenu";
import { SeriesBooks } from "../components/SeriesBooks";
import { SeriesCandidates } from "../components/SeriesCandidates";
import { SeriesHardcover } from "../components/SeriesHardcover";
import { SeriesMaintenance } from "../components/SeriesMaintenance";
import { SeriesTypePicker } from "../components/SeriesTypePicker";
import { getDb } from "../db/client.server";
import { series } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { getSeriesFollow } from "../lib/follows.server";
import { pageTitle } from "../lib/page-title";
import { seriesCandidates } from "../lib/releases.server";
import { publishNotice } from "../lib/save-notice";
import { handleSeriesAction } from "../lib/series-actions.server";
import { loadComparison } from "../lib/series-compare.server";
import { groupLabel, readUpTo, seriesStanding, type GroupedComparison } from "../lib/series-standing";
import { pendingUndoForTarget, seriesOtherThan, seriesProgress, worksNotInSeries } from "../lib/series.server";
import { hardcoverAuthRejected } from "../providers/hardcover.server";
import { getProviders, getSeriesSource } from "../providers/index.server";
import { outageFailureNotice, outageNotice, parseUnavailable } from "../providers/outage";

export const meta = ({ loaderData }: Route.MetaArgs) => pageTitle(loaderData?.seriesName ?? "Not found");

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const seriesId = Number(params.id);
  const url = new URL(request.url);
  const addAuthor = url.searchParams.get("addAuthor")?.trim() ?? "";
  const mergeQ = url.searchParams.get("mergeQ")?.trim() ?? "";
  const row = db.select().from(series).where(eq(series.id, seriesId)).get();
  if (!row) throw new Response("series not found", { status: 404 });
  const source = getSeriesSource(db);
  const matched = (row.hardcoverStatus === "matched" || row.hardcoverStatus === "manual");
  let compare: GroupedComparison | null = null;
  if (source && matched) {
    try {
      compare = await loadComparison(db, source, seriesId, { cacheOnly: true });
    } catch (e) {
      console.error("loading the Hardcover comparison failed:", e);
    }
  }
  const progress = seriesProgress(db, seriesId);
  return {
    ...progress,
    standing: pageStanding(progress, compare),
    addAuthor,
    mergeQ,
    otherSeries: seriesOtherThan(db, seriesId, mergeQ),
    addableWorks: worksNotInSeries(db, seriesId, addAuthor),
    follow: getSeriesFollow(db, seriesId),
    pendingUndo: pendingUndoForTarget(db, seriesId),
    candidates: seriesCandidates(db, seriesId),
    nowWatching: url.searchParams.get("nowWatching") === "1",
    findError: url.searchParams.get("findError") === "1",
    findUnavailable: parseUnavailable(url.searchParams.get("findUnavailable")),
    providerNames: getProviders(db).map((p) => p.name),
    hardcover: source
      ? { status: row.hardcoverStatus, name: row.hardcoverName, slug: row.hardcoverSlug }
      : null,
    hardcoverAuthRejected: hardcoverAuthRejected(),
    hardcoverError: url.searchParams.get("hardcoverError"),
    compare,
    compareLoadable: !!source && matched && compare === null,
    compareError: url.searchParams.get("compareError"),
  };
}

/** What the header card says: from the Hardcover comparison when there is one, else from the library's own books. */
function pageStanding(p: ReturnType<typeof seriesProgress>, compare: GroupedComparison | null) {
  const titleOf = (workId: number | null | undefined) => p.works.find((w) => w.workId === workId)?.title ?? null;
  if (compare) {
    const { main, also, waiting } = seriesStanding(compare);
    return {
      readUpTo: readUpTo(compare)?.title ?? titleOf(p.lastReadWorkId),
      next: main ? { title: main.title, groupName: null } : also, waitingFor: waiting?.title ?? null,
    };
  }
  const next = titleOf(p.nextUnreadWorkId);
  const also = titleOf(p.alsoNext?.workId);
  return {
    readUpTo: titleOf(p.readUpToWorkId),
    next: next != null ? { title: next, groupName: null }
      : also != null ? { title: also, groupName: groupLabel({ kind: p.alsoNext!.kind, name: null }) } : null,
    waitingFor: titleOf(p.waitingWorkId),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  return handleSeriesAction(getDb(), Number(params.id), form);
}

/** A save that also changed the status of stories says so, with Undo, then goes on as any other save does. */
export async function clientAction({ params, serverAction }: Route.ClientActionArgs) {
  const result = await serverAction();
  if (!result || !("notice" in result)) return result;
  publishNotice(result.notice);
  return redirect(`/series/${params.id}`);
}

export type SeriesPageData = ReturnType<typeof useLoaderData<typeof loader>>;

export default function SeriesPage() {
  const p = useLoaderData<typeof loader>();
  const acted = useActionData<typeof action>();
  const rename = acted && "rename" in acted ? acted.rename : undefined;
  const { readUpTo: upTo, next, waitingFor } = p.standing;
  const ITEM = "block w-full rounded px-2 py-1.5 text-left hover:bg-gray-100 dark:hover:bg-gray-800";
  return (
    <div>
      <PageHeader
        title={p.seriesName}
        action={(
          <div className="flex items-center gap-2">
            {p.follow ? null : (
              <Form method="post" preventScrollReset>
                <input type="hidden" name="intent" value="follow" />
                <input type="hidden" name="status" value="active" />
                <Button type="submit">Follow</Button>
              </Form>
            )}
            <RowMenu label="Series actions">
              {p.follow ? (
                <Form method="post" preventScrollReset>
                  <input type="hidden" name="intent" value="follow" />
                  <input type="hidden" name="status" value={p.follow.status === "active" ? "archived" : "active"} />
                  <button type="submit" className={ITEM}>{p.follow.status === "active" ? "Archive" : "Resume watching"}</button>
                </Form>
              ) : null}
              <Form method="post" preventScrollReset>
                <input type="hidden" name="intent" value="find_missing" />
                {p.addAuthor ? <input type="hidden" name="addAuthor" value={p.addAuthor} /> : null}
                {p.mergeQ ? <input type="hidden" name="mergeQ" value={p.mergeQ} /> : null}
                <button type="submit" className={ITEM}>Find missing books</button>
              </Form>
              <Link to="?manage=rename#series-maintenance" className={ITEM}>Rename…</Link>
              <Link to="?manage=merge#series-maintenance" className={ITEM}>Merge into another series…</Link>
              <Form
                method="post"
                onSubmit={(e) => {
                  if (!confirm(`Delete "${p.seriesName}"? Its books will stay in your library, just no longer grouped into this series.`)) {
                    e.preventDefault();
                  }
                }}
              >
                <input type="hidden" name="intent" value="delete_series" />
                <button type="submit" className={`${ITEM} text-red-600 dark:text-red-400`}>Delete series…</button>
              </Form>
            </RowMenu>
          </div>
        )}
      />
      <Card className="mb-6 space-y-1 text-sm">
        <p><strong className="font-semibold">Read up to:</strong> {upTo ?? "none"}</p>
        <p><strong className="font-semibold">Next up:</strong> {next
          ? `${next.title}${next.groupName ? ` (${next.groupName})` : ""}`
          : waitingFor ? `nothing to read yet. Waiting for ${waitingFor}` : "caught up (or nothing tracked)"}</p>
      </Card>

      <p className="mb-3 text-sm text-gray-600 dark:text-gray-300">
        {p.follow?.status === "active" ? "Following" : p.follow ? "Archived" : "Not followed"}
        {p.hardcover && (p.hardcover.status === "matched" || p.hardcover.status === "manual") ? (
          <>
            {" · Hardcover: "}
            {p.hardcover.slug ? (
              <a
                href={`https://hardcover.app/series/${p.hardcover.slug}`} target="_blank" rel="noreferrer"
                className="font-medium text-orange-600 hover:underline dark:text-orange-400"
              >
                {p.hardcover.name}
              </a>
            ) : (
              <span className="font-medium">{p.hardcover.name}</span>
            )}
            {p.hardcover.status === "manual" ? " (set manually)" : ""}
          </>
        ) : p.hardcover && !p.hardcoverAuthRejected ? " · Not matched on Hardcover · using author search" : null}
        {" · "}
        <a
          href={`https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(p.seriesName)}`} target="_blank" rel="noreferrer"
          className="font-medium text-orange-600 hover:underline dark:text-orange-400"
        >
          Wikipedia
        </a>
        {" · "}
        <a
          href={`https://www.google.com/search?q=${encodeURIComponent(`${p.seriesName} reading order`)}`} target="_blank" rel="noreferrer"
          className="font-medium text-orange-600 hover:underline dark:text-orange-400"
        >
          Reading order
        </a>
      </p>

      <SeriesTypePicker type={p.mediaType} own={p.typeOwn} automatic={p.automaticType} />

      {p.hardcover && p.hardcoverAuthRejected ? (
        <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">
          Hardcover rejected the API token — check HARDCOVER_API_TOKEN. Using author search.
        </p>
      ) : null}

      {p.hardcoverError ? <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">{p.hardcoverError}</p> : null}

      {p.pendingUndo ? (
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm text-gray-600 dark:text-gray-400">
          <p role="status">Merged "{p.pendingUndo}" into this series.</p>
          <Form method="post">
            <input type="hidden" name="intent" value="undo_merge" />
            <Button type="submit" variant="secondary" size="sm">Undo merge</Button>
          </Form>
        </div>
      ) : null}

      {p.nowWatching ? (
        <p className="mb-3 text-sm text-gray-600 dark:text-gray-400">
          Now watching {p.seriesName} for new books.
        </p>
      ) : null}

      {p.findError ? (
        <p className="mb-3 text-sm text-red-600 dark:text-red-400">
          {outageFailureNotice(p.findUnavailable)}
        </p>
      ) : p.findUnavailable.length ? (
        <p className="mb-3 text-sm text-amber-600 dark:text-amber-400">
          {outageNotice(p.findUnavailable, p.providerNames)}
        </p>
      ) : null}

      {p.compareError ? <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">{p.compareError}</p> : null}

      <SeriesHardcover page={p} />
      <SeriesBooks page={p} />
      <SeriesCandidates page={p} />
      <SeriesMaintenance page={p} rename={rename} />
    </div>
  );
}
