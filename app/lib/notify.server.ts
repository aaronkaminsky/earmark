import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { jobRun, work } from "../db/schema";
import type { MetadataProvider, ScreenSource, SeriesSource } from "../providers/types";
import { fillDailyDetails } from "./book-details.server";
import { isWatching } from "./media";
import { sendPush, waitForServer, type NtfyConfig, type Push } from "./ntfy.server";
import { formatReleaseDate, parseReleaseDate } from "./release-date";
import { ENGLISH_OR_UNKNOWN, hasStaleFollows, isReleaseCheckRunning, runReleaseCheck } from "./releases.server";
import { checkUnpublished } from "./unpublished.server";

/** What a handled weekly summary leaves behind: when, and the newest release it covered. */
export type WeeklyMark = { at: string; lastReleaseId: number };

const MAX_LISTED = 10;
/** Keeps a full summary well under ntfy's 4,096-byte message limit. */
const MAX_TITLE = 80;
const ALERT_WINDOW_DAYS = 14;
/** On a summary day, anything not checked within a day is checked first, so the summary is current. */
const SUMMARY_DAY_STALE_MS = 24 * 60 * 60 * 1000;

/** The local calendar day, as YYYY-MM-DD: a phone's "today" is where its owner is. */
const localDay = (d: Date) => d.toLocaleDateString("en-CA");

function short(title: string): string {
  const chars = [...title];
  return chars.length > MAX_TITLE ? `${chars.slice(0, MAX_TITLE - 1).join("")}…` : title;
}

export function lastWeeklyMark(db: Db): WeeklyMark | null {
  const row = db.$client.prepare(
    `SELECT json_extract(summary, '$.weekly') weekly FROM job_run
     WHERE type = 'notify' AND json_valid(summary) AND json_extract(summary, '$.weekly') IS NOT NULL
     ORDER BY id DESC LIMIT 1`,
  ).get() as { weekly: string } | undefined;
  return row ? JSON.parse(row.weekly) as WeeklyMark : null;
}

/** True when no summary has been handled since the most recent Sunday began, local time. */
export function weeklyDue(mark: WeeklyMark | null, now: Date): boolean {
  if (!mark) return true;
  const sunday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay());
  return new Date(mark.at) < sunday;
}

function newestReleaseId(db: Db): number {
  return (db.$client.prepare("SELECT COALESCE(max(id), 0) id FROM release").get() as { id: number }).id;
}

/** What the finds are, with a space after it; nothing when books come with films or seasons. */
function nounOf(types: string[]): string {
  const s = types.length === 1 ? "" : "s";
  if (!types.some(isWatching)) return `book${s} `;
  if (!types.every(isWatching)) return "";
  return types.every((t) => t === "tv") ? `season${s} ` : types.every((t) => t === "movie") ? `film${s} ` : "seasons and films ";
}

/** New finds after the last summary, up to `upTo`, plus the year's reminder of undated books. Null when there are neither. */
export function weeklySummary(db: Db, mark: WeeklyMark | null, now: Date, upTo = newestReleaseId(db)): Push | null {
  const since = mark?.lastReleaseId ?? 0;
  // Grouped by match_key: the same book found through a series and its author is one book. One follow can find it weeks
  // after another, so a book an earlier summary covered, or the user dismissed, is not new again either.
  const finds = db.$client.prepare(
    `SELECT min(r.id) id, r.title title, r.publication_date date, COALESCE(s.name, c.name) source,
       COALESCE(json_extract(r.raw_data, '$.mediaType'), 'book') mediaType FROM release r
     JOIN follow f ON f.id = r.follow_id
     LEFT JOIN series s ON f.target_type = 'series' AND s.id = f.target_id
     LEFT JOIN creator c ON f.target_type = 'creator' AND c.id = f.target_id
     WHERE r.state = 'new' AND r.origin = 'sweep' AND ${ENGLISH_OR_UNKNOWN} AND r.id > ? AND r.id <= ?
       AND NOT EXISTS (SELECT 1 FROM release p WHERE p.match_key = r.match_key AND p.match_key <> '' AND p.id <> r.id
         AND (p.state = 'dismissed' OR (p.id <= ? AND p.origin = 'sweep' AND (p.language IS NULL OR p.language = 'en'))))
     GROUP BY r.match_key ORDER BY id`,
  ).all(since, upTo, since) as { title: string; date: string | null; source: string | null; mediaType: string }[];
  const lines = finds.slice(0, MAX_LISTED).map((r) => {
    const full = parseReleaseDate(r.date);
    const date = full ? formatReleaseDate(full) : r.date;
    return `${short(r.title)}${r.source ? ` · ${short(r.source)}` : ""}${date ? ` (${date})` : ""}`;
  });
  if (finds.length > MAX_LISTED) lines.push(`and ${finds.length - MAX_LISTED} more in Releases`);

  let onlyBooks = true;
  const year = now.getFullYear();
  if (!mark || new Date(mark.at).getFullYear() !== year) {
    const undated = db.$client.prepare(
      `SELECT w.title title, w.media_type mediaType FROM work w JOIN library_entry le ON le.work_id = w.id AND le.status = 'want_to_read'
       WHERE w.unpublished = 1 AND w.release_date IS NULL AND w.first_publication_year = ? ORDER BY w.title COLLATE NOCASE`,
    ).all(year) as { title: string; mediaType: string }[];
    if (undated.length) {
      onlyBooks = undated.every((w) => !isWatching(w.mediaType));
      const more = undated.length > MAX_LISTED ? ` and ${undated.length - MAX_LISTED} more` : "";
      lines.push(`Expected in ${year}, no release date yet: ${undated.slice(0, MAX_LISTED).map((w) => short(w.title)).join(", ")}${more}`);
    }
  }
  if (!lines.length) return null;
  const title = finds.length ? `${finds.length} new ${nounOf(finds.map((r) => r.mediaType))}in what you follow` : onlyBooks ? "Books expected this year" : "Expected this year";
  return { title, message: lines.join("\n") };
}

/**
 * Want-to-read books that came out within the last 14 days and have not been announced. Read from stored
 * state, not from checkUnpublished's answer, because opening the app may have run that check first.
 */
export function dueAlerts(db: Db, now: Date): { workId: number; push: Push }[] {
  const today = localDay(now);
  const floor = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - ALERT_WINDOW_DAYS));
  const rows = db.$client.prepare(
    `SELECT w.id workId, w.title title, w.release_date date,
       (SELECT c.name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id WHERE wc.work_id = w.id ORDER BY c.id LIMIT 1) author
     FROM work w JOIN library_entry le ON le.work_id = w.id AND le.status = 'want_to_read'
     WHERE w.unpublished = 0 AND w.published_notice_at IS NOT NULL AND w.release_alerted_at IS NULL
       AND w.release_date BETWEEN ? AND ?
     ORDER BY w.release_date, w.id`,
  ).all(floor, today) as { workId: number; title: string; date: string; author: string | null }[];
  return rows.map((r) => ({
    workId: r.workId,
    push: { title: r.date === today ? "Out today" : "Out now", message: r.author ? `${short(r.title)} · ${short(r.author)}` : short(r.title) },
  }));
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The daily job: check follows, then send what is due. Each step stands alone, so a failed check does not
 * hold back an alert, and nothing is marked as sent until it was. The job_run row is written only at the
 * end, as for backups: a run that dies shows up on Now as a missing one. Never throws.
 */
export async function runNotify(o: {
  db: Db; providers: MetadataProvider[]; seriesSource: SeriesSource | null; screenSource?: ScreenSource | null; config: NtfyConfig | null; now: Date;
  send?: typeof sendPush; wait?: typeof waitForServer;
}): Promise<{ ok: boolean; line: string }> {
  const { db, config, now, send = sendPush, wait = waitForServer } = o;
  const errors: string[] = [];
  const stats = { checked: 0, found: 0, alerts: 0, weekly: null as WeeklyMark | null };
  let weekly: "sent" | "empty" | "no" = "no";
  let details = "0";
  const attempt = async (step: () => void | Promise<void>) => {
    try { await step(); } catch (e) { errors.push(messageOf(e)); }
  };

  if (config && !(await wait(config))) {
    errors.push("No network");
  } else {
    await attempt(async () => {
      const mark = lastWeeklyMark(db);
      const due = weeklyDue(mark, now);
      await attempt(async () => {
        const staleAfterMs = due ? SUMMARY_DAY_STALE_MS : undefined;
        // An empty check would replace the last real one's failures on Now, so only its other half runs.
        if (isReleaseCheckRunning(db) || !hasStaleFollows(db, staleAfterMs)) {
          await checkUnpublished(db, o.seriesSource);
          return;
        }
        const r = await runReleaseCheck(db, o.providers, { onlyStale: true, staleAfterMs, seriesSource: o.seriesSource, screenSource: o.screenSource });
        stats.checked = r.checked;
        stats.found = r.found;
      });
      if (!config) return;
      for (const alert of dueAlerts(db, now)) {
        await attempt(async () => {
          await send(config, alert.push);
          db.update(work).set({ releaseAlertedAt: now.toISOString() }).where(eq(work.id, alert.workId)).run();
          stats.alerts++;
        });
      }
      if (!due) return;
      // Fixed before the query, so a release the app adds meanwhile waits for next week instead of being skipped.
      const lastReleaseId = newestReleaseId(db);
      const push = weeklySummary(db, mark, now, lastReleaseId);
      if (push) await send(config, push);
      weekly = push ? "sent" : "empty";
      stats.weekly = { at: now.toISOString(), lastReleaseId };
    });
    // Last, and never a failure of the run: Now would warn that notifications are broken.
    details = await fillDailyDetails(db, { providers: o.providers, seriesSource: o.seriesSource }, now);
  }

  const at = now.toISOString();
  const outcome = () => errors.length
    ? `${at} notify FAILED ${errors.join("; ")}`
    : `${at} notify ok checked=${stats.checked} found=${stats.found} alerts=${stats.alerts} weekly=${weekly} details=${details}`;
  await attempt(() => {
    db.insert(jobRun).values({
      type: "notify", status: errors.length ? "failed" : "done", startedAt: at, finishedAt: new Date().toISOString(),
      summary: JSON.stringify({ ...stats, ...(errors.length ? { error: errors.join("; ") } : {}) }),
    }).run();
  });
  return { ok: errors.length === 0, line: outcome() };
}
