import { eq, inArray } from "drizzle-orm";
import { redirect } from "react-router";
import { notFound, throwAsResponse } from "./action-error";
import type { Db } from "../db/client.server";
import { series, work } from "../db/schema";
import { mergeWorks, notDuplicatesOf } from "./catalog.server";
import { type FollowStatus, getSeriesFollow, setSeriesFollowStatus, suppressSeriesSuggestion } from "./follows.server";
import { isWatchingSeries } from "./series-type.server";
import { followLabel, suggestionLabel } from "./settled";
import { mergedBooks, recordUndo } from "./undo.server";

/**
 * Follows, archives or resumes a series. A first follow can't be undone: the next check writes on it, and Undo leaves
 * alone what has changed since. Archive it instead.
 */
export function followOrUndo(db: Db, s: { id: number; name: string }, status: FollowStatus): void {
  const set = () => setSeriesFollowStatus(db, s.id, status);
  if (getSeriesFollow(db, s.id)) recordUndo(db, { label: followLabel(s.name, status, isWatchingSeries(db, s.id)), path: "/series" }, set);
  else set();
}

export function handleCleanupAction(db: Db, form: FormData, redirectTarget: string): Response | null {
  const intent = String(form.get("intent"));

  if (intent === "merge_duplicate_work") {
    const targetId = Number(form.get("targetId"));
    const sourceIds = String(form.get("sourceIds") ?? "").split(",").map(Number);
    if (!Number.isInteger(targetId) || !sourceIds.length || sourceIds.some((n) => !Number.isInteger(n))) {
      throw new Response("bad work", { status: 400 });
    }
    // A book already answered "not a duplicate" of the kept one is never merged into it, even when
    // a later arrival puts both back in one group.
    const notDuplicates = notDuplicatesOf(db, targetId);
    try {
      const merging = sourceIds.filter((id) => !notDuplicates.has(id));
      const kept = db.select().from(work).where(eq(work.id, targetId)).get();
      if (!kept) throw notFound("work");
      const dropped = db.select().from(work).where(inArray(work.id, merging)).all();
      recordUndo(db, mergedBooks(dropped, kept), () => {
        for (const sourceId of merging) mergeWorks(db, targetId, sourceId);
      });
    } catch (e) {
      throwAsResponse(e);
    }
    return redirect(redirectTarget);
  }

  if (intent !== "follow" && intent !== "dismiss") return null;

  const seriesId = Number(form.get("seriesId"));
  if (!Number.isInteger(seriesId)) throw new Response("bad series", { status: 400 });
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  if (!s) throw new Response("series not found", { status: 404 });
  if (intent === "follow") followOrUndo(db, s, "active");
  else recordUndo(db, { label: suggestionLabel(s.name), path: redirectTarget }, () => suppressSeriesSuggestion(db, seriesId));
  return redirect(redirectTarget);
}
