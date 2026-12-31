import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { release } from "../db/schema";
import { patient } from "../providers/http.server";
import type { SourceDetails, WorkCandidate } from "../providers/types";
import type { DetailSources } from "./book-details.server";
import { cleanPlot, cleanTags } from "./book-text";

const RETRY_MS = 30 * 24 * 60 * 60 * 1000;
const REST_AFTER_FAILURE_MS = 10 * 60 * 1000;
/** Rows per run. A page that is waiting starts the next run when it checks back. */
const RUN_LIMIT = 50;
/** A work can list dozens of editions; a few are enough to find its book. */
const MAX_ISBNS = 5;

export type DueRelease = { id: number; candidate: WorkCandidate };

/**
 * Rows to look up: those never looked up, then those still without a plot after 30 days. Only what Releases and a
 * creator's backlist show: undecided rows of books, and not a series' own backlist, which has no such list.
 */
export function dueReleases(db: Db, now: Date): DueRelease[] {
  const rows = db.$client.prepare(
    `SELECT r.id, r.raw_data rawData FROM release r JOIN follow f ON f.id = r.follow_id
     WHERE r.state IN ('new', 'seen') AND r.raw_data IS NOT NULL AND r.provider NOT IN ('tmdb_movie', 'tmdb_season') AND (f.target_type = 'creator' OR r.origin = 'sweep')
       AND (r.plot_checked_at IS NULL OR (r.plot IS NULL AND r.plot_checked_at < ?))
     ORDER BY r.plot_checked_at IS NOT NULL, r.plot_checked_at, r.id LIMIT ?`,
  ).all(new Date(now.getTime() - RETRY_MS).toISOString(), RUN_LIMIT) as { id: number; rawData: string }[];
  return rows.map((r) => ({ id: r.id, candidate: JSON.parse(r.rawData) as WorkCandidate }));
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** 13-digit ISBNs first: the sort is stable, so the source's order is otherwise kept. */
const isbnsOf = (c: WorkCandidate) => [...(c.isbns ?? [])].sort((a, b) => b.length - a.length).slice(0, MAX_ISBNS);

async function askHardcover(source: DetailSources["seriesSource"], rows: DueRelease[]): Promise<Map<number, SourceDetails>> {
  const out = new Map<number, SourceDetails>();
  if (!source?.detailsById || !source.detailsByIsbn) return out;
  const isHardcover = (r: DueRelease) => r.candidate.provider === "hardcover";
  const byId = await source.detailsById(rows.filter(isHardcover).map((r) => r.candidate.externalId));
  const byIsbn = await source.detailsByIsbn(rows.filter((r) => !isHardcover(r)).flatMap((r) => isbnsOf(r.candidate)));
  for (const r of rows) {
    const hits = isHardcover(r) ? [byId.get(r.candidate.externalId)] : isbnsOf(r.candidate).map((i) => byIsbn.get(i));
    const hit = hits.find((h) => cleanPlot(h?.description)) ?? hits.find((h) => h);
    if (hit) out.set(r.id, hit);
  }
  return out;
}

/**
 * Looks the rows up: Hardcover, then Open Library, then the description Google Books sent with the row. When a source
 * is down the run stops, and the rows it had no answer for stay due.
 */
export const fillReleasePlots = patient(async function fillReleasePlots(
  db: Db, sources: DetailSources, rows: DueRelease[], now: Date,
): Promise<{ looked: number; plots: number; failed: string | null }> {
  const result = { looked: 0, plots: 0, failed: null as string | null };
  const openLibrary = sources.providers.find((p) => p.name === "openlibrary");
  try {
    const found = await askHardcover(sources.seriesSource, rows);
    for (const { id, candidate } of rows) {
      const hc = found.get(id);
      let plot = cleanPlot(hc?.description);
      let plotSource: "hardcover" | "openlibrary" | "googlebooks" = "hardcover";
      let tags = cleanTags(hc?.tags ?? []);
      if ((!plot || !tags.length) && candidate.provider === "openlibrary" && openLibrary?.detailsById) {
        const ol = await openLibrary.detailsById(candidate.externalId);
        if (!plot && (plot = cleanPlot(ol?.description))) plotSource = "openlibrary";
        if (!tags.length) tags = cleanTags(ol?.subjects ?? []);
      }
      if (!plot && candidate.provider === "googlebooks" && (plot = cleanPlot(candidate.description))) plotSource = "googlebooks";
      db.update(release).set({
        plotCheckedAt: now.toISOString(),
        ...(plot ? { plot, plotSource } : {}), ...(tags.length ? { plotTags: JSON.stringify(tags) } : {}),
      }).where(eq(release.id, id)).run();
      result.looked++;
      if (plot) result.plots++;
    }
  } catch (e) {
    result.failed = messageOf(e);
  }
  return result;
});

let running = false;
let restUntil = 0;

export const isReleasePlotsRunning = () => running;

/** Looks up waiting rows in the background, one run at a time. True when it started one. */
export function maybeStartReleasePlots(db: Db, sources: DetailSources): boolean {
  if (running || Date.now() < restUntil) return false;
  const now = new Date();
  const rows = dueReleases(db, now);
  if (!rows.length) return false;
  running = true;
  void fillReleasePlots(db, sources, rows, now)
    .then((r) => { if (r.failed) throw new Error(r.failed); })
    .catch((e) => {
      restUntil = Date.now() + REST_AFTER_FAILURE_MS;
      console.error("looking up plots for releases failed:", e);
    })
    .finally(() => { running = false; });
  return true;
}
