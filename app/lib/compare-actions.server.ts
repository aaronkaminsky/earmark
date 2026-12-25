import { eq } from "drizzle-orm";
import { data, redirect } from "react-router";
import type { Db } from "../db/client.server";
import { series } from "../db/schema";
import { getSeriesSource } from "../providers/index.server";
import { storyCount, undoFields, type StatusWas } from "./collection-finish.server";
import { removeCollectionStory, saveCollectionStories } from "./collection-stories.server";
import { hardcoverErrorMessage } from "./hardcover-link.server";
import type { LibraryStatus } from "./import.server";
import { isLibraryStatus } from "./library-status";
import type { Notice } from "./save-notice";
import {
  CompareError, addAllMissing, addSeriesMember, applyMemberPosition, dismissSeriesMember, keepMemberPosition, keepOnlyInCollection, linkWorkToMember,
  loadComparison, markReadUpToHere, markWorkUnlistedOk, rejectWorkPairing, saveCollectionContents, setSeriesWorkStatus, setTreatAsCollection, showSeriesMember, undismissSeriesMember, unshowSeriesMember,
} from "./series-compare.server";

/** The series page's compare_* saves: everything done from its Hardcover comparison. */
export async function handleCompareAction(db: Db, seriesId: number, form: FormData, intent: string) {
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
