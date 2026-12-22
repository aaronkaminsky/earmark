import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { externalId, seriesWork } from "../db/schema";
import type { SeriesSource } from "../providers/types";
import { matchedSeries, ungrouped } from "./series-compare.server";
import { shownBookIds } from "./series-shown.server";
import { visibleMembers } from "./series-groups";

/**
 * Whether Hardcover's cached lists flag this work as a collection: one of its Hardcover links is a
 * visible member outside the main group that is a compilation or anthology. Cache only, never the network.
 */
export async function hardcoverSaysCollection(db: Db, source: SeriesSource | null, workId: number): Promise<boolean> {
  if (!source) return false;
  const links = new Set(db.select({ value: externalId.value }).from(externalId)
    .where(and(eq(externalId.entityType, "work"), eq(externalId.provider, "hardcover"), eq(externalId.entityId, workId))).all()
    .map((r) => r.value));
  if (!links.size) return false;
  const seriesIds = db.select({ id: seriesWork.seriesId }).from(seriesWork).where(eq(seriesWork.workId, workId)).all();
  for (const { id } of seriesIds) {
    const s = matchedSeries(db, id);
    if (!s) continue;
    const opts = { cacheOnly: true, mode: s.trackMode, shown: shownBookIds(db, s.id) };
    const hcId = String(s.hardcoverSeriesId);
    const grouping = source.listGrouping ? await source.listGrouping(hcId, opts) : ungrouped(await source.listMembers(hcId, opts));
    if (!grouping) continue;
    if (visibleMembers(grouping).some((m) => links.has(m.externalId) && m.group !== "main" && (m.compilation || m.anthology))) return true;
  }
  return false;
}
