import { useState } from "react";
import { clearAnswers } from "../lib/series-answers.server";
import { and, eq, inArray, ne } from "drizzle-orm";
import { data, Form, Link, redirect, useActionData, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.series_.$id";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { CoverThumb } from "../components/CoverThumb";
import { EditSection } from "../components/EditSection";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { RenameNotice, type RenameProblem } from "../components/RenameNotice";
import { RowMenu } from "../components/RowMenu";
import { KindForm, SeriesComparison } from "../components/SeriesComparison";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { series, work } from "../db/schema";
import { throwAsResponse } from "../lib/action-error";
import { requireAuth } from "../lib/auth.server";
import { isLibraryStatus } from "../lib/library-status";
import { GAP } from "../lib/ui";
import { SERIES_KINDS, isSeriesKind, type SeriesKind } from "../lib/series-kinds";
import {
  clearSeriesMatch, hardcoverErrorMessage, resolveSeries, setSeriesManually, unlinkSeries,
} from "../lib/hardcover-link.server";
import type { LibraryStatus } from "../lib/import.server";
import {
  CompareError, addAllMissing, addSeriesMember, applyMemberPosition, dismissSeriesMember, keepMemberPosition, keepOnlyInCollection, linkWorkToMember,
  loadComparison, markReadUpToHere, markWorkUnlistedOk, rejectWorkPairing, saveCollectionContents, setSeriesWorkStatus, setTreatAsCollection, showSeriesMember, undismissSeriesMember, unshowSeriesMember,
} from "../lib/series-compare.server";
import { storyCount, undoFields, type StatusWas } from "../lib/collection-finish.server";
import { publishNotice, type Notice } from "../lib/save-notice";
import { removeCollectionStory, saveCollectionStories } from "../lib/collection-stories.server";
import { groupLabel, readUpTo, seriesStanding, shownGroups, type GroupedComparison } from "../lib/series-standing";
import type { TrackMode } from "../lib/series-groups";
import { FOLLOW_STATUSES, getSeriesFollow, setSeriesFollowStatus, type FollowStatus } from "../lib/follows.server";
import {
  AllProvidersFailedError, addReleasesToSeries, checkSeriesNow, dismissReleases, releaseIdsForSeries,
  seriesCandidates,
} from "../lib/releases.server";
import {
  addWorksToSeries, deleteSeries, mergeSeries, pendingUndoForTarget,
  removeWorkFromSeries, seriesOtherThan, seriesProgress, setSeriesKind, setWorkPosition, undoLastMerge, worksNotInSeries,
} from "../lib/series.server";
import { isSeriesType, mediaTypeLabel } from "../lib/media";
import { seriesFamilies, setSeriesType } from "../lib/series-type.server";
import { SeriesTypePicker } from "../components/SeriesTypePicker";
import { hardcoverAuthRejected } from "../providers/hardcover.server";
import { getProviders, getSeriesSource } from "../providers/index.server";
import { encodeUnavailable, outageFailureNotice, outageNotice, parseUnavailable } from "../providers/outage";
import { pageTitle } from "../lib/page-title";

function backToSeries(seriesId: number, form: FormData, extraParams?: Record<string, string>): Response {
  const params = new URLSearchParams();
  const addAuthor = String(form.get("addAuthor") ?? "").trim();
  const mergeQ = String(form.get("mergeQ") ?? "").trim();
  if (addAuthor) params.set("addAuthor", addAuthor);
  if (mergeQ) params.set("mergeQ", mergeQ);
  if (extraParams) for (const [k, v] of Object.entries(extraParams)) params.set(k, v);
  const qs = params.toString();
  return redirect(`/series/${seriesId}${qs ? `?${qs}` : ""}`);
}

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
  const intent = String(form.get("intent"));
  if (intent === "follow") {
    const status = String(form.get("status"));
    if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) {
      throw new Response("bad status", { status: 400 });
    }
    const seriesId = Number(params.id);
    const [s] = getDb().select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    setSeriesFollowStatus(getDb(), seriesId, status as FollowStatus);
    return redirect(`/series/${seriesId}`);
  }
  if (intent === "rename") {
    const typed = String(form.get("name") ?? "");
    const name = typed.trim();
    const refuse = (rename: RenameProblem) => data({ rename }, { status: 400 });
    if (!name) return refuse({ error: "Enter a name.", name: typed });
    const seriesId = Number(params.id);
    const db = getDb();
    const [current] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!current) throw new Response("series not found", { status: 404 });
    const family = (id: number) => seriesFamilies(db).find((s) => s.id === id)?.family;
    const collision = db.select().from(series).where(and(eq(series.name, name), ne(series.id, seriesId))).all()
      .find((s) => s.mediaType === current.mediaType || family(s.id) === family(seriesId));
    if (collision) {
      return refuse({
        error: `Another series is already called "${collision.name}".`, name: typed, taken: { id: collision.id, name: collision.name },
      });
    }
    db.update(series).set({ name }).where(eq(series.id, seriesId)).run();
    return redirect(`/series/${seriesId}`);
  }
  if (intent === "set_type") {
    const type = form.get("type");
    if (type !== "" && !isSeriesType(type)) throw new Response("bad type", { status: 400 });
    const db = getDb();
    if (!db.select().from(series).where(eq(series.id, Number(params.id))).get()) throw new Response("series not found", { status: 404 });
    return setSeriesType(db, Number(params.id), type === "" ? null : type);
  }
  if (intent === "set_track_mode") {
    const mode = String(form.get("mode"));
    if (!(TRACK_MODES as readonly string[]).includes(mode)) throw new Response("bad mode", { status: 400 });
    const seriesId = Number(params.id);
    const db = getDb();
    if (!db.select().from(series).where(eq(series.id, seriesId)).get()) throw new Response("series not found", { status: 404 });
    db.update(series).set({ trackMode: mode as TrackMode }).where(eq(series.id, seriesId)).run();
    return redirect(`/series/${seriesId}`);
  }
  if (intent === "undo_merge") {
    const seriesId = Number(params.id);
    const db = getDb();
    if (!pendingUndoForTarget(db, seriesId)) throw new Response("nothing to undo", { status: 400 });
    const newSourceId = undoLastMerge(db);
    return redirect(`/series/${newSourceId}`);
  }
  if (intent === "add_works") {
    const seriesId = Number(params.id);
    const db = getDb();
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    const workIds = form.getAll("workId").map((v) => Number(v));
    if (workIds.some((n) => !Number.isInteger(n) || n <= 0)) {
      throw new Response("bad work", { status: 400 });
    }
    if (!workIds.length) return backToSeries(seriesId, form);
    const targets = db.select().from(work).where(inArray(work.id, workIds)).all();
    if (targets.length !== new Set(workIds).size) {
      throw new Response("work not found", { status: 404 });
    }
    addWorksToSeries(db, seriesId, workIds);
    return backToSeries(seriesId, form);
  }
  if (intent === "remove_work" || intent === "set_position" || intent === "set_kind") {
    const workId = Number(form.get("workId"));
    if (!Number.isInteger(workId) || workId <= 0) throw new Response("bad work", { status: 400 });
    const seriesId = Number(params.id);
    const db = getDb();
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    if (intent === "remove_work") {
      removeWorkFromSeries(db, seriesId, workId);
      clearAnswers(db, seriesId, workId);
    } else if (intent === "set_kind") {
      const rawKind = String(form.get("kind") ?? "");
      if (rawKind !== "" && !isSeriesKind(rawKind)) throw new Response("bad kind", { status: 400 });
      setSeriesKind(db, seriesId, workId, rawKind === "" ? null : (rawKind as SeriesKind));
    } else {
      const rawPosition = form.get("position");
      let position: number | null = null;
      if (rawPosition !== null && rawPosition !== "") {
        const n = Number(rawPosition);
        if (!Number.isFinite(n)) throw new Response("bad position", { status: 400 });
        position = n;
      }
      setWorkPosition(db, seriesId, workId, position);
    }
    return backToSeries(seriesId, form);
  }
  if (intent === "delete_series") {
    try {
      deleteSeries(getDb(), Number(params.id));
    } catch (e) {
      throwAsResponse(e);
    }
    return redirect("/series");
  }
  if (intent === "find_missing") {
    const seriesId = Number(params.id);
    const db = getDb();
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    const wasFollowed = !!getSeriesFollow(db, seriesId);
    try {
      const { unavailable, followCreated } = await checkSeriesNow(db, seriesId, getProviders(db), getSeriesSource(db));
      return backToSeries(seriesId, form, {
        ...(followCreated ? { nowWatching: "1" } : {}),
        ...(unavailable.length ? { findUnavailable: encodeUnavailable(unavailable) } : {}),
      });
    } catch (e) {
      console.error("find missing books failed:", e);
      const unavailable = e instanceof AllProvidersFailedError ? e.unavailable : [];
      return backToSeries(seriesId, form, {
        findError: "1",
        ...(!wasFollowed ? { nowWatching: "1" } : {}),
        ...(unavailable.length ? { findUnavailable: encodeUnavailable(unavailable) } : {}),
      });
    }
  }
  if (intent === "add_candidates" || intent === "dismiss_candidates") {
    const seriesId = Number(params.id);
    const db = getDb();
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    const releaseIds = form.getAll("releaseId").map((v) => Number(v));
    if (releaseIds.some((n) => !Number.isInteger(n) || n <= 0)) {
      throw new Response("bad release", { status: 400 });
    }
    if (!releaseIds.length) return backToSeries(seriesId, form);
    const allowed = new Set(releaseIdsForSeries(db, seriesId));
    if (releaseIds.some((id) => !allowed.has(id))) {
      throw new Response("release does not belong to this series", { status: 400 });
    }
    if (intent === "add_candidates") addReleasesToSeries(db, releaseIds);
    else dismissReleases(db, releaseIds);
    return backToSeries(seriesId, form);
  }
  if (intent === "hardcover_unlink" || intent === "hardcover_match" || intent === "hardcover_set") {
    const seriesId = Number(params.id);
    const db = getDb();
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    const source = getSeriesSource(db);
    if (!source) throw new Response("Hardcover is not configured", { status: 400 });
    const back = (error: string | null) =>
      redirect(`/series/${seriesId}${error ? `?hardcoverError=${encodeURIComponent(error)}` : ""}`);
    if (intent === "hardcover_unlink") {
      unlinkSeries(db, seriesId);
      return back(null);
    }
    if (intent === "hardcover_match") {
      clearSeriesMatch(db, seriesId);
      try {
        await resolveSeries(db, source, seriesId);
      } catch (e) {
        return back(hardcoverErrorMessage(e));
      }
      return back(null);
    }
    const { error } = await setSeriesManually(db, source, seriesId, String(form.get("ref") ?? ""));
    return back(error);
  }
  if (intent.startsWith("compare_")) {
    const seriesId = Number(params.id);
    const db = getDb();
    if (!db.select().from(series).where(eq(series.id, seriesId)).get()) throw new Response("series not found", { status: 404 });
    const source = getSeriesSource(db);
    if (!source) throw new Response("Hardcover is not configured", { status: 400 });
    const back = (error: string | null = null) =>
      redirect(`/series/${seriesId}${error ? `?compareError=${encodeURIComponent(error)}` : ""}`);
    const bookId = String(form.get("bookId") ?? "");
    const workId = Number(form.get("workId"));
    const needWork = () => {
      if (!Number.isInteger(workId) || workId <= 0) throw new Response("bad work", { status: 400 });
    };
    // Statuses of stories elsewhere that this changed too, and the text that says so.
    let also: { was: StatusWas[]; bookId: number; text: string } | null = null;
    try {
      if (intent === "compare_load") {
        await loadComparison(db, source, seriesId, { cacheOnly: false });
      } else if (intent === "compare_add") {
        const status = String(form.get("status"));
        if (!["want_to_read", "in_progress", "read"].includes(status)) throw new Response("bad status", { status: 400 });
        await addSeriesMember(db, source, seriesId, bookId, status as LibraryStatus);
      } else if (intent === "compare_dismiss") {
        await dismissSeriesMember(db, source, seriesId, bookId);
      } else if (intent === "compare_link" || intent === "compare_pair") {
        needWork();
        await linkWorkToMember(db, source, seriesId, workId, bookId);
      } else if (intent === "compare_reject") {
        needWork();
        if (!bookId) throw new Response("bad book", { status: 400 });
        await rejectWorkPairing(db, source, seriesId, workId, bookId);
      } else if (intent === "compare_keep_position") {
        needWork();
        await keepMemberPosition(db, source, seriesId, workId);
      } else if (intent === "compare_unlisted_ok") {
        needWork();
        markWorkUnlistedOk(db, seriesId, workId);
      } else if (intent === "compare_contents") {
        needWork();
        const titles = form.getAll("storyTitle").map(String);
        const positions = form.getAll("storyPosition").map((v) => String(v).trim());
        const add = titles.map((title, i) => {
          const position = (positions[i] ?? "") === "" ? null : Number(positions[i]);
          if (position !== null && !Number.isFinite(position)) throw new Response("bad position", { status: 400 });
          return { title, position };
        });
        const storyRemove = form.getAll("storyRemove").map((v) => Number(v));
        if (storyRemove.some((n) => !Number.isInteger(n) || n <= 0)) throw new Response("bad story", { status: 400 });
        const was = await saveCollectionContents(db, source, seriesId, workId, form.getAll("bookId").map(String),
          () => saveCollectionStories(db, seriesId, workId, { remove: storyRemove, add }));
        also = { was, bookId: workId, text: `${storyCount(was.length)} marked Read, as this collection is` };
      } else if (intent === "compare_collection") {
        needWork();
        const on = form.get("on");
        if (on !== "0" && on !== "1") throw new Response("bad flag", { status: 400 });
        setTreatAsCollection(db, seriesId, workId, on === "1");
      } else if (intent === "compare_show") {
        await showSeriesMember(db, source, seriesId, bookId);
      } else if (intent === "compare_unshow") {
        unshowSeriesMember(db, seriesId, bookId);
      } else if (intent === "compare_undismiss") {
        await undismissSeriesMember(db, source, seriesId, bookId);
      } else if (intent === "compare_story_remove") {
        const storyId = Number(form.get("storyId"));
        if (!Number.isInteger(storyId) || storyId <= 0) throw new Response("bad story", { status: 400 });
        removeCollectionStory(db, seriesId, storyId);
      } else if (intent === "compare_keep_in_collection") {
        needWork();
        await keepOnlyInCollection(db, source, seriesId, workId, form.get("confirmHistory") === "1");
      } else if (intent === "compare_position") {
        needWork();
        await applyMemberPosition(db, source, seriesId, workId);
      } else if (intent === "compare_status") {
        needWork();
        const status = String(form.get("status"));
        if (!isLibraryStatus(status)) throw new Response("bad status", { status: 400 });
        const was = setSeriesWorkStatus(db, seriesId, workId, status);
        also = { was, bookId: workId, text: `Marked Read, with ${storyCount(was.length - 1)} in it` };
      } else if (intent === "compare_mark_read") {
        const { marked, stories } = await markReadUpToHere(db, source, seriesId, String(form.get("group") ?? ""), bookId);
        also = { was: stories, bookId: marked[0], text: `${storyCount(stories.length)} in collections marked Read too` };
      } else if (intent === "compare_add_all") {
        const status = String(form.get("status"));
        if (!["want_to_read", "in_progress", "read"].includes(status)) throw new Response("bad status", { status: 400 });
        await addAllMissing(db, source, seriesId, String(form.get("group") ?? ""), status as LibraryStatus);
      } else {
        throw new Response("bad intent", { status: 400 });
      }
    } catch (e) {
      if (e instanceof Response) throw e;
      if (e instanceof CompareError) {
        if (e.userFacing) return back(e.message);
        throw new Response(e.message, { status: 400 });
      }
      console.error(`${intent} failed:`, e);
      return back(hardcoverErrorMessage(e));
    }
    if (also?.was.length) return data({ notice: { workId: String(also.bookId), text: also.text, undo: undoFields(also.was) } satisfies Notice });
    return back();
  }
  if (intent !== "merge") throw new Response("bad intent", { status: 400 });
  const rawTargetId = form.get("targetId");
  if (rawTargetId === null || rawTargetId === "") {
    throw new Response("bad target", { status: 400 });
  }
  const targetId = Number(rawTargetId);
  if (!Number.isInteger(targetId)) throw new Response("bad target", { status: 400 });
  try {
    mergeSeries(getDb(), targetId, Number(params.id));
  } catch (e) {
    throwAsResponse(e);
  }
  return redirect(`/series/${targetId}`);
}

/** A save that also changed the status of stories says so, with Undo, then goes on as any other save does. */
export async function clientAction({ params, serverAction }: Route.ClientActionArgs) {
  const result = await serverAction();
  if (!result || !("notice" in result)) return result;
  publishNotice(result.notice);
  return redirect(`/series/${params.id}`);
}

const TRACK_MODES = ["volumes", "issues"] as const satisfies readonly TrackMode[];

function ComparisonSummary({ compare }: { compare: GroupedComparison }) {
  const groups = shownGroups(compare);
  return (
    <div className="mb-3 space-y-1 text-sm">
      {groups.length ? (
        <p>Progress: {groups.map((g) => `${groupLabel(g)} ${g.read}/${g.total}`).join(" · ")}</p>
      ) : null}
    </div>
  );
}

function HardcoverSetForm() {
  return (
    <Form method="post" preventScrollReset className="flex items-center gap-2">
      <input type="hidden" name="intent" value="hardcover_set" />
      <Input name="ref" placeholder="Hardcover series URL or id" aria-label="Hardcover series URL or id" />
      <Button type="submit" variant="secondary" size="sm">Use this Hardcover series</Button>
    </Form>
  );
}

type KindedWork = { kind: SeriesKind | null };

/**
 * An unmatched series' books in kind groups (Main series first). A series with no non-main book
 * has one unlabelled group, so a plain series renders as it always has.
 */
function kindGroups<T extends KindedWork>(works: T[]): { kind: SeriesKind; heading: string | null; works: T[] }[] {
  const grouped = works.some((w) => w.kind !== null && w.kind !== "main");
  const out = SERIES_KINDS.map((kind) => ({
    kind,
    heading: grouped ? groupLabel({ kind, name: null }) : null,
    works: works.filter((w) => (w.kind ?? "main") === kind),
  }));
  return grouped ? out.filter((g) => g.works.length) : [{ ...out[0], works }];
}

export default function SeriesPage() {
  const p = useLoaderData<typeof loader>();
  const acted = useActionData<typeof action>();
  const rename = acted && "rename" in acted ? acted.rename : undefined;
  const { readUpTo: upTo, next, waitingFor } = p.standing;
  const [selectedRaw, setSelected] = useState<ReadonlySet<number>>(new Set());
  const visibleIds = p.addableWorks.map((w) => w.id);
  const selected = new Set([...selectedRaw].filter((id) => visibleIds.includes(id)));
  if (selected.size !== selectedRaw.size) setSelected(selected);
  const checkedCount = visibleIds.filter((id) => selected.has(id)).length;
  const allChecked = visibleIds.length > 0 && checkedCount === visibleIds.length;
  const toggle = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const [candSelectedRaw, setCandSelected] = useState<ReadonlySet<number>>(new Set());
  const candIds = p.candidates.map((c) => c.id);
  const candSelected = new Set([...candSelectedRaw].filter((id) => candIds.includes(id)));
  if (candSelected.size !== candSelectedRaw.size) setCandSelected(candSelected);
  const candChecked = candIds.filter((id) => candSelected.has(id)).length;
  const candAllChecked = candIds.length > 0 && candChecked === candIds.length;
  const candToggle = (id: number) => setCandSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const trackMode = p.compare?.trackMode;
  const [sp] = useSearchParams();
  const manage = sp.get("manage");
  const maintenanceOpen = manage === "rename" || manage === "merge" ? manage : null;
  const showMaintenance = maintenanceOpen !== null || !!rename || p.mergeQ !== "";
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

      {p.hardcover && !p.hardcoverAuthRejected ? (
        <EditSection
          id="hardcover" heading="Hardcover" defaultOpen={!!p.hardcoverError}
          summary={p.compareLoadable ? (
            <Form method="post" preventScrollReset>
              <input type="hidden" name="intent" value="compare_load" />
              <Button type="submit" variant="secondary" size="sm">Load Hardcover comparison</Button>
            </Form>
          ) : (
            <p className="text-gray-500 dark:text-gray-400">
              {p.compare ? "Comparing against Hardcover's list." : "Match this series to compare it with Hardcover's list."}
            </p>
          )}
        >
          <div className="flex flex-wrap items-center gap-2 text-gray-600 dark:text-gray-300">
            {p.hardcover.status === "matched" || p.hardcover.status === "manual" ? (
              <>
                <Form method="post" preventScrollReset>
                  <input type="hidden" name="intent" value="hardcover_unlink" />
                  <Button type="submit" variant="secondary" size="sm">Unlink</Button>
                </Form>
                <details>
                  <summary className="cursor-pointer text-xs">Use a different series…</summary>
                  <HardcoverSetForm />
                </details>
              </>
            ) : (
              <>
                <Form method="post" preventScrollReset>
                  <input type="hidden" name="intent" value="hardcover_match" />
                  <Button type="submit" variant="secondary" size="sm">Match now</Button>
                </Form>
                <HardcoverSetForm />
              </>
            )}
          </div>
          {trackMode ? (
            <Form method="post" preventScrollReset className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
              <input type="hidden" name="intent" value="set_track_mode" />
              <span>Track:</span>
              {TRACK_MODES.map((mode) => (
                <Button
                  key={mode} type="submit" name="mode" value={mode} size="sm"
                  variant={trackMode === mode ? "primary" : "secondary"} aria-pressed={trackMode === mode}
                >
                  {mode === "volumes" ? "Volumes" : "Issues"}
                </Button>
              ))}
            </Form>
          ) : null}
        </EditSection>
      ) : null}

      <EditSection
        id="books" heading="Books" defaultOpen={p.addAuthor !== ""}
        summary={p.compare ? (
          <>
            <ComparisonSummary compare={p.compare} />
            <SeriesComparison compare={p.compare} followed={p.follow?.status === "active"} />
          </>
        ) : (
          <div className="space-y-3">
            {kindGroups(p.works).map((g) => (
              <div key={g.kind}>
                {g.heading ? <h3 className="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">{g.heading}</h3> : null}
                <ol className="space-y-2">
                  {g.works.map((w) => (
                    <li key={w.workId} value={w.position ?? undefined} className="flex items-center gap-3">
                      <CoverThumb coverUrl={w.coverUrl} mediaType={w.mediaType} />
                      <div>
                        <Link to={`/works/${w.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link>
                        {w.position !== null ? <span className="text-gray-500 dark:text-gray-400">{` #${w.position}`}</span> : null}
                        {" — "}
                        {w.status ? <Badge tone={w.status}>{w.status}</Badge> : <span className="text-gray-500 dark:text-gray-400">not in library</span>}
                        {w.position === null && (w.kind === null || w.kind === "main") ? <>{" "}<span className={GAP}>#? set position</span></> : null}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </div>
        )}
      >
        {p.compare ? null : (
          <>
            <div className="space-y-3">
              {kindGroups(p.works).map((g) => (
                <div key={g.kind}>
                  {g.heading ? <h3 className="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">{g.heading}</h3> : null}
                  <ul className="space-y-2">
                    {g.works.map((w) => (
                      <li key={w.workId} className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">{w.title}</span>
                        <div className="flex items-center gap-2">
                          <Form method="post" preventScrollReset className="flex items-center gap-1">
                            <input type="hidden" name="intent" value="set_position" />
                            <input type="hidden" name="workId" value={w.workId} />
                            <Input
                              name="position" type="number" step="any" defaultValue={w.position ?? ""}
                              placeholder="#" className="w-16" aria-label={`Position of ${w.title}`}
                            />
                            <Button type="submit" variant="secondary" size="sm">Set</Button>
                          </Form>
                          <KindForm work={w} />
                          <Form method="post" preventScrollReset>
                            <input type="hidden" name="intent" value="remove_work" />
                            <input type="hidden" name="workId" value={w.workId} />
                            <Button type="submit" variant="secondary" size="sm">Remove</Button>
                          </Form>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Position sets reading order (decimals like 1.5 are fine, to slot a book between two others). Books without a
              position fall back to sorting by first-publication year, then title.
            </p>
          </>
        )}
        <div>
          <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">Add a book to this series</h3>
          <Form method="get" preventScrollReset className="mb-3 flex flex-wrap items-center gap-2">
            {p.mergeQ ? <input type="hidden" name="mergeQ" value={p.mergeQ} /> : null}
            <Input
              name="addAuthor" defaultValue={p.addAuthor} placeholder="Search your library by author or title"
              className="min-w-56 flex-1" aria-label="Search works by author or title"
            />
            <Button type="submit" variant="secondary">Find books</Button>
          </Form>
          {p.addableWorks.length ? (
            <Form method="post" preventScrollReset>
              <input type="hidden" name="intent" value="add_works" />
              {p.addAuthor ? <input type="hidden" name="addAuthor" value={p.addAuthor} /> : null}
              {p.mergeQ ? <input type="hidden" name="mergeQ" value={p.mergeQ} /> : null}
              <label className="mb-2 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-orange-600"
                  ref={(el) => { if (el) el.indeterminate = checkedCount > 0 && !allChecked; }}
                  checked={allChecked}
                  onChange={() => setSelected(allChecked ? new Set() : new Set(visibleIds))}
                />
                Select all
              </label>
              <ul className="space-y-2 text-sm">
                {p.addableWorks.map((w) => (
                  <li key={w.id}>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox" name="workId" value={w.id}
                        className="h-4 w-4 accent-orange-600"
                        checked={selected.has(w.id)}
                        onChange={() => toggle(w.id)}
                        aria-label={`Select ${w.title}`}
                      />
                      <span>
                        {w.title}{w.authorName ? ` — ${w.authorName}` : ""}
                        {w.firstPublicationYear ? ` (${w.firstPublicationYear})` : ""}
                        {w.mediaType !== "book" ? <span className="text-gray-500 dark:text-gray-400"> · {mediaTypeLabel(w.mediaType)}</span> : null}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <Button type="submit" variant="secondary" size="sm" className="mt-3">
                {checkedCount ? `Add ${checkedCount} selected` : "Add selected"}
              </Button>
            </Form>
          ) : (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {p.addAuthor
                ? `Nothing matching "${p.addAuthor}" that isn't already in this series.`
                : "Search by author or title to find books in your library to add."}
            </p>
          )}
        </div>
      </EditSection>

      {p.candidates.length ? (
        <section className="mb-6">
          <h2 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
            Possible missing books
          </h2>
          <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
            Found by searching this series' authors. Books by the same author often aren't part of
            the series — tick only the ones that belong, and dismiss the rest so they stop coming back.
          </p>
          <Form method="post">
            {p.addAuthor ? <input type="hidden" name="addAuthor" value={p.addAuthor} /> : null}
            {p.mergeQ ? <input type="hidden" name="mergeQ" value={p.mergeQ} /> : null}
            <label className="mb-2 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
              <input
                type="checkbox"
                className="h-4 w-4 accent-orange-600"
                ref={(el) => { if (el) el.indeterminate = candChecked > 0 && !candAllChecked; }}
                checked={candAllChecked}
                onChange={() => setCandSelected(candAllChecked ? new Set() : new Set(candIds))}
              />
              Select all candidates
            </label>
            <ul className="space-y-2 text-sm">
              {p.candidates.map((c) => (
                <li key={c.id}>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox" name="releaseId" value={c.id}
                      className="h-4 w-4 accent-orange-600"
                      checked={candSelected.has(c.id)}
                      onChange={() => candToggle(c.id)}
                      aria-label={`Select ${c.title}`}
                    />
                    <span>
                      {c.publicationDate ? `${c.publicationDate} · ` : ""}{c.title}{" "}
                      <span className="text-gray-500 dark:text-gray-400">[{c.provider}]</span>
                      {c.language && c.language !== "en" ? (
                        <Badge tone="dismissed">{c.language}</Badge>
                      ) : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="submit" name="intent" value="add_candidates" variant="secondary" size="sm">
                {candChecked ? `Add ${candChecked} selected to this series` : "Add selected to this series"}
              </Button>
              <Button type="submit" name="intent" value="dismiss_candidates" variant="secondary" size="sm">
                {candChecked ? `Dismiss ${candChecked} selected` : "Dismiss selected"}
              </Button>
            </div>
          </Form>
        </section>
      ) : null}

      {showMaintenance ? (
        <Card className="mt-6">
          <section id="series-maintenance" aria-label="Series maintenance" className="scroll-mt-4 space-y-4">
            <details open={maintenanceOpen === "rename" || rename ? true : undefined}>
              <summary className="cursor-pointer text-sm font-medium">Rename…</summary>
              <Form method="post" preventScrollReset className="mt-3 flex items-center gap-2">
                <input type="hidden" name="intent" value="rename" />
                <Input name="name" defaultValue={rename?.name ?? p.seriesName} aria-label="Series name" />
                <Button type="submit" variant="secondary">Rename</Button>
              </Form>
              {rename ? (
                <div className="mt-2">
                  <RenameNotice problem={rename} takenHref={rename.taken && `/series/${rename.taken.id}`}>
                    <Form method="post">
                      <input type="hidden" name="intent" value="merge" />
                      <input type="hidden" name="targetId" value={rename.taken?.id} />
                      <Button type="submit" variant="secondary" size="sm">Merge this series into it</Button>
                    </Form>
                  </RenameNotice>
                </div>
              ) : null}
            </details>
            <details open={maintenanceOpen === "merge" || p.mergeQ !== "" ? true : undefined}>
              <summary className="cursor-pointer text-sm font-medium">Merge into another series…</summary>
              <div className="mt-3">
                <Form method="get" preventScrollReset className="mb-3 flex flex-wrap items-center gap-2">
                  <input type="hidden" name="manage" value="merge" />
                  {p.addAuthor ? <input type="hidden" name="addAuthor" value={p.addAuthor} /> : null}
                  <Input
                    name="mergeQ" defaultValue={p.mergeQ} placeholder="Filter series by name"
                    className="min-w-56 flex-1" aria-label="Filter merge targets by name"
                  />
                  <Button type="submit" variant="secondary">Filter</Button>
                </Form>
                {p.otherSeries.length ? (
                  <Form method="post" className="flex flex-wrap items-center gap-2">
                    <input type="hidden" name="intent" value="merge" />
                    <Select name="targetId">
                      {p.otherSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </Select>
                    <Button type="submit" variant="secondary">Merge this series into selected</Button>
                  </Form>
                ) : (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {p.mergeQ ? `No other series matching "${p.mergeQ}".` : "No other series to merge into."}
                  </p>
                )}
              </div>
            </details>
          </section>
        </Card>
      ) : null}
    </div>
  );
}
