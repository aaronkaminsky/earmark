import { eq } from "drizzle-orm";
import { redirect } from "react-router";
import { throwAsResponse } from "./action-error";
import type { Db } from "../db/client.server";
import { series } from "../db/schema";
import { mergeWorks, notDuplicatesOf } from "./catalog.server";
import { setSeriesFollowStatus, suppressSeriesSuggestion } from "./follows.server";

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
      db.transaction(() => {
        for (const sourceId of sourceIds) if (!notDuplicates.has(sourceId)) mergeWorks(db, targetId, sourceId);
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
