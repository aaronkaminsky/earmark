import { inArray } from "drizzle-orm";
import { redirect } from "react-router";
import { throwAsResponse } from "./action-error";
import { settleAsOwned } from "./already-have.server";
import type { Db } from "../db/client.server";
import { release } from "../db/schema";
import { getProviders, getScreenSource, getSeriesSource } from "../providers/index.server";
import type { LibraryStatus } from "./import.server";
import { addReleaseToLibrary, dismissReleases, startReleaseCheck } from "./releases.server";
import { dismissedLabel } from "./settled";
import { recordUndo } from "./undo.server";

// Narrower than addReleaseToLibrary accepts: a candidate that just arrived cannot sensibly be
// "abandoned" or "excluded". The creator backlist offers the full vocabulary, because a backlist
// is retrospective -- the same way SCAN_STATUSES narrows this vocabulary for a different context.
const ADD_STATUSES = ["want_to_read", "in_progress", "read"] as const;

export function handleReleaseAction(db: Db, form: FormData, redirectTarget: string): Response | null {
  const intent = String(form.get("intent"));

  if (intent === "check") {
    // Runs in the background; the page shows its progress. Refused quietly if one is running.
    startReleaseCheck(db, getProviders(db), { seriesSource: getSeriesSource(db), screenSource: getScreenSource(db) });
    return redirect(redirectTarget);
  }

  if (intent === "dismiss_selected") {
    const ids = form.getAll("releaseId").map((v) => Number(v));
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new Response("bad release", { status: 400 });
    if (ids.length) {
      const titles = db.select({ title: release.title }).from(release).where(inArray(release.id, ids)).all().map((r) => r.title);
      recordUndo(db, { label: dismissedLabel(titles), path: "/releases" }, () => dismissReleases(db, ids));
    }
    return redirect(redirectTarget);
  }

  if (intent === "already_have") {
    const [releaseId, workId] = ["releaseId", "workId"].map((k) => Number(form.get(k)));
    if (!Number.isInteger(releaseId) || releaseId <= 0) throw new Response("bad release", { status: 400 });
    if (!Number.isInteger(workId) || workId <= 0) throw new Response("bad work", { status: 400 });
    try {
      settleAsOwned(db, releaseId, workId);
    } catch (e) {
      throwAsResponse(e);
    }
    return redirect(redirectTarget);
  }

  if (intent !== "add" && intent !== "add_library" && intent !== "add_elsewhere") return null;

  const releaseId = Number(form.get("releaseId"));
  if (!Number.isInteger(releaseId) || releaseId <= 0) throw new Response("bad release", { status: 400 });

  const status = String(form.get("status"));
  if (!(ADD_STATUSES as readonly string[]).includes(status)) {
    throw new Response("bad status", { status: 400 });
  }
  // Only `add` links the surfacing series; `add_library` and `add_elsewhere` do not.
  const linkSeries = intent === "add";
  let workId: number;
  try {
    workId = addReleaseToLibrary(db, releaseId, { status: status as LibraryStatus, linkSeries });
  } catch (e) {
    throwAsResponse(e);
  }
  return redirect(intent === "add_elsewhere" ? `/works/${workId}` : redirectTarget);
}
