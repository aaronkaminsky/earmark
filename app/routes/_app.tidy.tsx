import type { ReactNode } from "react";
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.tidy";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Select } from "../components/Select";
import { PageHeader } from "../components/PageHeader";
import { ReleaseCheckControl } from "../components/ReleaseCheck";
import { ReleasesInbox } from "../components/ReleasesInbox";
import { GraphicNovelQuestions } from "../components/GraphicNovelQuestions";
import { WaitingScans } from "../components/WaitingScans";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { dismissDuplicate, findDuplicateWorkGroups } from "../lib/catalog.server";
import { handleCleanupAction } from "../lib/cleanup-actions.server";
import { suggestedFollows } from "../lib/follows.server";
import { handleReleaseAction } from "../lib/release-actions.server";
import { isSeriesKind, KIND_LABEL, SERIES_KINDS } from "../lib/series-kinds";
import { setSeriesKind } from "../lib/series.server";
import { isReading, mediaTypeLabel } from "../lib/media";
import { graphicNovelQuestions, makeGraphicNovels, settleBooks, undoSorting } from "../lib/graphic-novels.server";
import { formatReleaseDate } from "../lib/release-date";
import { waitingScans } from "../lib/scan.server";
import { isReleasePlotsRunning, maybeStartReleasePlots } from "../lib/release-plots.server";
import { inboxGroups, releaseCheckState } from "../lib/releases.server";
import { GAP_KINDS, type GapKind, ignoreGap, ignoreMissingNumbers, ignoreSameNumber, listDataGaps, markPublishedSeen } from "../lib/tidy.server";
import { getProviders, getSeriesSource } from "../providers/index.server";
import { pageTitle } from "../lib/page-title";

export const meta = () => pageTitle("Tidy up");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  maybeStartReleasePlots(db, { providers: getProviders(db), seriesSource: getSeriesSource(db) });
  return {
    duplicates: findDuplicateWorkGroups(db),
    releases: { groups: inboxGroups(db, { showAll: false }).groups, looking: isReleasePlotsRunning() },
    checkState: releaseCheckState(db),
    suggestions: suggestedFollows(db, -1),
    gaps: listDataGaps(db),
    waiting: waitingScans(db),
    comics: graphicNovelQuestions(db),
  };
}

function positiveInt(value: FormDataEntryValue | null): number | null {
  const n = Number(value);
  return typeof value === "string" && value.trim() !== "" && Number.isInteger(n) && n > 0 ? n : null;
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();

  if (form.get("intent") === "ignore_gap") {
    const kind = String(form.get("kind"));
    const workId = positiveInt(form.get("workId"));
    const seriesId = positiveInt(form.get("seriesId"));
    if (!(GAP_KINDS as readonly string[]).includes(kind)) throw new Response("bad kind", { status: 400 });
    if (workId === null) throw new Response("bad work", { status: 400 });
    if (kind === "series_position" && seriesId === null) throw new Response("bad series", { status: 400 });
    ignoreGap(db, kind as GapKind, workId, kind === "series_position" ? seriesId! : undefined);
    return redirect("/tidy");
  }

  if (form.get("intent") === "ignore_same_number") {
    const seriesId = positiveInt(form.get("seriesId"));
    const position = Number(form.get("position"));
    if (seriesId === null) throw new Response("bad series", { status: 400 });
    if (!Number.isFinite(position) || String(form.get("position") ?? "").trim() === "") throw new Response("bad position", { status: 400 });
    ignoreSameNumber(db, seriesId, position);
    return redirect("/tidy");
  }

  if (form.get("intent") === "ignore_missing_number") {
    const seriesId = positiveInt(form.get("seriesId"));
    if (seriesId === null) throw new Response("bad series", { status: 400 });
    ignoreMissingNumbers(db, seriesId);
    return redirect("/tidy");
  }

  if (form.get("intent") === "published_seen") {
    const workId = positiveInt(form.get("workId"));
    if (workId === null) throw new Response("bad work", { status: 400 });
    markPublishedSeen(db, workId);
    return redirect("/tidy");
  }

  if (form.get("intent") === "sort_books" || form.get("intent") === "undo_sort") {
    const as = form.get("as");
    const ids = String(form.get("ids") ?? "").split(",").map((p) => positiveInt(p));
    if (as !== "graphic_novel" && as !== "book") throw new Response("bad type", { status: 400 });
    if (ids.some((id) => id === null)) throw new Response("bad work", { status: 400 });
    if (form.get("intent") === "undo_sort") {
      undoSorting(db, as, ids as number[]);
      return { ok: true };
    }
    return { sorted: as, ids: (as === "graphic_novel" ? makeGraphicNovels : settleBooks)(db, ids as number[]) };
  }

  if (form.get("intent") === "not_duplicate") {
    const workId = positiveInt(form.get("workId"));
    const parts = String(form.get("otherIds") ?? "").split(",").map((p) => positiveInt(p));
    if (workId === null) throw new Response("bad work", { status: 400 });
    if (parts.length === 0 || parts.some((p) => p === null)) throw new Response("bad others", { status: 400 });
    dismissDuplicate(db, workId, parts as number[]);
    return redirect("/tidy");
  }

  if (form.get("intent") === "set_series_kind") {
    const workId = positiveInt(form.get("workId"));
    const seriesId = positiveInt(form.get("seriesId"));
    const kind = String(form.get("kind"));
    if (workId === null) throw new Response("bad work", { status: 400 });
    if (seriesId === null) throw new Response("bad series", { status: 400 });
    if (!isSeriesKind(kind)) throw new Response("bad kind", { status: 400 });
    setSeriesKind(db, seriesId, workId, kind);
    return redirect("/tidy");
  }

  const response = handleReleaseAction(db, form, "/tidy") ?? handleCleanupAction(db, form, "/tidy");
  if (!response) throw new Response("bad intent", { status: 400 });
  return response;
}

const LINK = "hover:text-orange-600 dark:hover:text-orange-400";

function Section({ title, count, aside, after, children }: {
  title: string; count: number; aside?: ReactNode; after?: ReactNode; children: ReactNode;
}) {
  return (
    <details open className="mb-4 rounded-xl bg-white p-4 shadow-card dark:bg-gray-900 dark:shadow-card-dark">
      <summary className="flex cursor-pointer flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          {title} <Badge tone={count > 0 ? "accent" : "neutral"}>{count}</Badge>
        </h2>
      </summary>
      <div className="mt-3">
        {aside}
        {count === 0 ? <Nothing /> : children}
        {after}
      </div>
    </details>
  );
}

function Nothing() {
  return <p className="text-sm text-gray-500 dark:text-gray-400">Nothing here.</p>;
}

function IgnoreForm({ kind, workId, seriesId }: { kind: GapKind; workId: number; seriesId?: number }) {
  return (
    <Form method="post" preventScrollReset>
      <input type="hidden" name="intent" value="ignore_gap" />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="workId" value={workId} />
      {seriesId !== undefined ? <input type="hidden" name="seriesId" value={seriesId} /> : null}
      <Button type="submit" variant="secondary" size="sm">Ignore</Button>
    </Form>
  );
}

function GapList({ title, count, tone = "accent", children }: { title: string; count: number; tone?: "accent" | "neutral"; children: ReactNode }) {
  return (
    <details className="rounded-lg border border-gray-100 px-3 py-2 dark:border-gray-800">
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium text-gray-800 dark:text-gray-200">
        {title} <Badge tone={count > 0 ? tone : "neutral"}>{count}</Badge>
      </summary>
      <div className="mt-2">{count === 0 ? <Nothing /> : children}</div>
    </details>
  );
}

export default function Tidy() {
  const { duplicates, releases, checkState, suggestions, gaps, waiting, comics } = useLoaderData<typeof loader>();
  const releaseCount = releases.groups.reduce((n, g) => n + g.rows.length, 0);
  const gapCount = gaps.seriesPosition.length + gaps.noCreators.length + gaps.noYear.length + gaps.newlyPublished.length
    + gaps.sameNumber.length + gaps.missingNumber.length;
  return (
    <div>
      <PageHeader title="Tidy up" />

      <Section title="Scans waiting for review" count={waiting.length}>
        <WaitingScans scans={waiting} />
      </Section>

      <Section title="Are these graphic novels?" count={comics.length} after={<GraphicNovelQuestions questions={comics} />}>
        {null}
      </Section>

      <Section title="Possible duplicates" count={duplicates.length}>
        <ul className="space-y-3 text-sm">
          {duplicates.map((g) => (
            <li key={g.key} className="space-y-1.5">
              {g.works.map((w) => (
                <div key={w.id} className="flex items-center justify-between gap-2">
                  <Link to={`/works/${w.id}`} className={LINK}>{w.title}</Link>
                  <div className="flex gap-1.5">
                    <Form method="post" preventScrollReset>
                      <input type="hidden" name="intent" value="not_duplicate" />
                      <input type="hidden" name="workId" value={w.id} />
                      <input
                        type="hidden" name="otherIds"
                        value={g.works.filter((o) => o.id !== w.id).map((o) => o.id).join(",")}
                      />
                      <button
                        type="submit"
                        className="rounded px-1 py-1 text-xs text-gray-600 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-600 dark:text-gray-300 dark:focus-visible:outline-gray-300"
                      >
                        Not a duplicate
                      </button>
                    </Form>
                    <Form method="post" preventScrollReset>
                      <input type="hidden" name="intent" value="merge_duplicate_work" />
                      <input type="hidden" name="targetId" value={w.id} />
                      <input
                        type="hidden" name="sourceIds"
                        value={g.works.filter((o) => o.id !== w.id).map((o) => o.id).join(",")}
                      />
                      <Button type="submit" variant="secondary" size="sm">Keep this one</Button>
                    </Form>
                  </div>
                </div>
              ))}
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="New releases"
        count={releaseCount}
        aside={
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <ReleaseCheckControl state={checkState} />
            <Link to="/releases" className="text-xs font-medium text-orange-600 hover:underline dark:text-orange-400">Full view</Link>
          </div>
        }
      >
        <ReleasesInbox groups={releases.groups} looking={releases.looking} />
      </Section>

      <Section title="Suggested follows" count={suggestions.length}>
        <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
          {suggestions.map((s) => (
            <li key={s.seriesId} className="flex items-center justify-between gap-2 py-2">
              <div>
                <Link to={`/series/${s.seriesId}`} className={`font-medium ${LINK}`}>{s.name}</Link>
                {" "}<span className="text-gray-500 dark:text-gray-400">({s.readCount} read)</span>
              </div>
              <Form method="post" preventScrollReset className="flex gap-1">
                <input type="hidden" name="seriesId" value={s.seriesId} />
                <Button name="intent" value="follow" type="submit" variant="secondary" size="sm">Follow</Button>
                <Button name="intent" value="dismiss" type="submit" variant="secondary" size="sm">Dismiss</Button>
              </Form>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Data gaps" count={gapCount}
        // Not a gap, so it shows even when there are none: the one place an undated Unpublished book stays findable.
        after={gaps.waiting.length ? (
          <div className="mt-2">
            <GapList title="Waiting to be published" count={gaps.waiting.length} tone="neutral">
              <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
                {gaps.waiting.map((g) => (
                  <li key={g.workId} className="flex flex-wrap items-center gap-2 py-2">
                    <Link to={`/works/${g.workId}?edit=1#field-published`} className={`font-medium ${LINK}`}>{g.title}</Link>
                    {g.releaseDate || g.year != null ? (
                      <span className="text-gray-500 dark:text-gray-400">expected {g.releaseDate ? formatReleaseDate(g.releaseDate) : g.year}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </GapList>
          </div>
        ) : null}
      >
        <div className="space-y-2">
          <GapList title="Series links with no position" count={gaps.seriesPosition.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {gaps.seriesPosition.map((g) => (
                <li key={`${g.seriesId}-${g.workId}`} className="flex items-center justify-between gap-2 py-2">
                  <span>
                    <Link to={`/works/${g.workId}?edit=1#field-series-${g.seriesId}`} className={`font-medium ${LINK}`}>{g.title}</Link>
                    {" in "}
                    <Link to={`/series/${g.seriesId}`} className={LINK}>{g.seriesName}</Link>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Form method="post" preventScrollReset className="flex items-center gap-1">
                      <input type="hidden" name="intent" value="set_series_kind" />
                      <input type="hidden" name="seriesId" value={g.seriesId} />
                      <input type="hidden" name="workId" value={g.workId} />
                      <Select name="kind" defaultValue="main" aria-label={`Kind of ${g.title} in ${g.seriesName}`}>
                        {SERIES_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                      </Select>
                      <Button type="submit" variant="secondary" size="sm">Set</Button>
                    </Form>
                    <IgnoreForm kind="series_position" workId={g.workId} seriesId={g.seriesId} />
                  </div>
                </li>
              ))}
            </ul>
          </GapList>
          <GapList title="Same number twice" count={gaps.sameNumber.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {gaps.sameNumber.map((g) => (
                <li key={`${g.seriesId}-${g.position}-${g.books[0].workId}`} className="flex items-center justify-between gap-2 py-2">
                  <span>
                    <Link to={`/series/${g.seriesId}`} className={`font-medium ${LINK}`}>{g.seriesName} #{g.position}</Link>
                    {": "}
                    {g.books.map((b, i) => (
                      <span key={b.workId}>
                        {i > 0 ? " · " : null}
                        <Link to={`/works/${b.workId}?edit=1#field-series-${g.seriesId}`} className={LINK}>{b.title}</Link>
                      </span>
                    ))}
                  </span>
                  <Form method="post" preventScrollReset>
                    <input type="hidden" name="intent" value="ignore_same_number" />
                    <input type="hidden" name="seriesId" value={g.seriesId} />
                    <input type="hidden" name="position" value={g.position} />
                    <Button type="submit" variant="secondary" size="sm">Ignore</Button>
                  </Form>
                </li>
              ))}
            </ul>
          </GapList>
          <GapList title="Missing number" count={gaps.missingNumber.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {gaps.missingNumber.map((g) => (
                <li key={g.seriesId} className="flex items-center justify-between gap-2 py-2">
                  <span>
                    <Link to={`/series/${g.seriesId}`} className={`font-medium ${LINK}`}>{g.seriesName}</Link>
                    {" missing #"}{g.numbers.join(", ")}
                  </span>
                  <Form method="post" preventScrollReset>
                    <input type="hidden" name="intent" value="ignore_missing_number" />
                    <input type="hidden" name="seriesId" value={g.seriesId} />
                    <Button type="submit" variant="secondary" size="sm">Ignore</Button>
                  </Form>
                </li>
              ))}
            </ul>
          </GapList>
          <GapList title="Books with no creators" count={gaps.noCreators.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {gaps.noCreators.map((g) => (
                <li key={g.workId} className="flex items-center justify-between gap-2 py-2">
                  <Link to={`/works/${g.workId}?edit=1#field-creators`} className={`font-medium ${LINK}`}>{g.title}</Link>
                  <IgnoreForm kind="no_creators" workId={g.workId} />
                </li>
              ))}
            </ul>
          </GapList>
          <GapList title="Newly published" count={gaps.newlyPublished.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {gaps.newlyPublished.map((g) => (
                <li key={g.workId} className="flex items-center justify-between gap-2 py-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <Link to={`/works/${g.workId}?edit=1#field-published`} className={`font-medium ${LINK}`}>{g.title}</Link>
                    {g.year != null ? <span className="text-gray-500 dark:text-gray-400">{g.year}</span> : null}
                  </span>
                  <Form method="post" preventScrollReset>
                    <input type="hidden" name="intent" value="published_seen" />
                    <input type="hidden" name="workId" value={g.workId} />
                    <Button type="submit" variant="secondary" size="sm" aria-label={`Seen ${g.title}`}>Seen</Button>
                  </Form>
                </li>
              ))}
            </ul>
          </GapList>
          <GapList title="No year" count={gaps.noYear.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {gaps.noYear.map((g) => (
                <li key={g.workId} className="flex items-center justify-between gap-2 py-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <Link to={`/works/${g.workId}?edit=1#field-published`} className={`font-medium ${LINK}`}>{g.title}</Link>
                    {!isReading(g.mediaType) ? (
                      <span className="rounded bg-gray-100 px-1.5 py-px text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">{mediaTypeLabel(g.mediaType)}</span>
                    ) : null}
                  </span>
                  <IgnoreForm kind="no_year" workId={g.workId} />
                </li>
              ))}
            </ul>
          </GapList>
        </div>
      </Section>
    </div>
  );
}
