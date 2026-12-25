import { eq, inArray } from "drizzle-orm";
import { redirect } from "react-router";
import { notFound, throwAsResponse } from "./action-error";
import type { Db } from "../db/client.server";
import { series, work } from "../db/schema";
import { mergeWorks, notDuplicatesOf } from "./catalog.server";
import { setSeriesFollowStatus, suppressSeriesSuggestion } from "./follows.server";
import { mergedBooks, recordUndo } from "./undo.server";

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
  if (intent === "follow") setSeriesFollowStatus(db, seriesId, "active");
  else suppressSeriesSuggestion(db, seriesId);
  return redirect(redirectTarget);
}
