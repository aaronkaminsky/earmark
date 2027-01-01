import { and, eq, inArray, ne } from "drizzle-orm";
import { data, redirect } from "react-router";
import type { RenameProblem } from "../components/RenameNotice";
import type { Db } from "../db/client.server";
import { series, seriesWork, work } from "../db/schema";
import { getProviders, getSeriesSource } from "../providers/index.server";
import { encodeUnavailable } from "../providers/outage";
import { mergeWorks } from "./catalog.server";
import { handleCompareAction } from "./compare-actions.server";
import { FOLLOW_STATUSES, getSeriesFollow, setSeriesFollowStatus, type FollowStatus } from "./follows.server";
import { clearSeriesMatch, hardcoverErrorMessage, resolveSeries, setSeriesManually, unlinkSeries } from "./hardcover-link.server";
import { isSeriesType } from "./media";
import { AllProvidersFailedError, addReleasesToSeries, checkSeriesNow, dismissReleases, releaseIdsForSeries } from "./releases.server";
import { clearAnswers } from "./series-answers.server";
import { TRACK_MODES, type TrackMode } from "./series-groups";
import { isSeriesKind, type SeriesKind } from "./series-kinds";
import { seriesFamilies, setSeriesType } from "./series-type.server";
import {
  addWorksToSeries, deleteSeries, mergeSeries, removeWorkFromSeries, setSeriesKind, setWorkPosition,
} from "./series.server";
import { deleteWorks, onlyListedIn } from "./screen.server";
import { deleted, merged, mergedBooks, recordUndo } from "./undo.server";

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

/** Everything the series page saves, by `intent`. The caller has checked the login. */
export async function handleSeriesAction(db: Db, seriesId: number, form: FormData) {
  const intent = String(form.get("intent"));
  if (intent === "follow") {
    const status = String(form.get("status"));
    if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) {
      throw new Response("bad status", { status: 400 });
    }
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    setSeriesFollowStatus(db, seriesId, status as FollowStatus);
    return redirect(`/series/${seriesId}`);
  }
  if (intent === "rename") {
    const typed = String(form.get("name") ?? "");
    const name = typed.trim();
    const refuse = (rename: RenameProblem) => data({ rename }, { status: 400 });
    if (!name) return refuse({ error: "Enter a name.", name: typed });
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
    if (!db.select().from(series).where(eq(series.id, seriesId)).get()) throw new Response("series not found", { status: 404 });
    return setSeriesType(db, seriesId, type === "" ? null : type);
  }
  if (intent === "set_track_mode") {
    const mode = String(form.get("mode"));
    if (!(TRACK_MODES as readonly string[]).includes(mode)) throw new Response("bad mode", { status: 400 });
    if (!db.select().from(series).where(eq(series.id, seriesId)).get()) throw new Response("series not found", { status: 404 });
    db.update(series).set({ trackMode: mode as TrackMode }).where(eq(series.id, seriesId)).run();
    return redirect(`/series/${seriesId}`);
  }
  if (intent === "add_works") {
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
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    if (intent === "remove_work") {
      const unlisted = onlyListedIn(db, seriesId).filter((id) => id === workId);
      removeWorkFromSeries(db, seriesId, workId);
      clearAnswers(db, seriesId, workId);
      deleteWorks(db, unlisted);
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
  if (intent === "merge_copies") {
    const [keepId, otherId] = ["keepId", "otherId"].map((name) => Number(form.get(name)));
    const books = db.select({ id: work.id, title: work.title }).from(seriesWork).innerJoin(work, eq(work.id, seriesWork.workId))
      .where(eq(seriesWork.seriesId, seriesId)).all();
    const [kept, other] = [keepId, otherId].map((id) => books.find((b) => b.id === id));
    if (!kept || !other || kept.id === other.id) throw new Response("bad work", { status: 400 });
    recordUndo(db, { ...mergedBooks([other], kept), path: `/series/${seriesId}` }, () => mergeWorks(db, kept.id, other.id));
    return backToSeries(seriesId, form);
  }
  if (intent === "delete_series") {
    const s = db.select().from(series).where(eq(series.id, seriesId)).get();
    if (!s) throw new Response("series not found", { status: 404 });
    recordUndo(db, deleted("series", s), () => {
      const unlisted = onlyListedIn(db, seriesId);
      deleteSeries(db, seriesId);
      deleteWorks(db, unlisted);
    });
    return redirect("/series");
  }
  if (intent === "find_missing") {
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
  if (intent.startsWith("compare_")) return handleCompareAction(db, seriesId, form, intent);
  if (intent !== "merge") throw new Response("bad intent", { status: 400 });
  const rawTargetId = form.get("targetId");
  if (rawTargetId === null || rawTargetId === "") {
    throw new Response("bad target", { status: 400 });
  }
  const targetId = Number(rawTargetId);
  if (!Number.isInteger(targetId)) throw new Response("bad target", { status: 400 });
  const [target, source] = [targetId, seriesId].map((id) => db.select().from(series).where(eq(series.id, id)).get());
  if (!target || !source) throw new Response("series not found", { status: 404 });
  recordUndo(db, merged("series", source, target), () => mergeSeries(db, targetId, seriesId));
  return redirect(`/series/${targetId}`);
}
