import { and, eq, isNull } from "drizzle-orm";
import { notFound } from "./action-error";
import type { Db } from "../db/client.server";
import { creator, externalId, follow, jobRun, libraryEntry, release, series, work } from "../db/schema";
import type { PlotFields } from "./backlist";
import { checkUnpublished, noteFutureRelease } from "./unpublished.server";
import { UnavailableProviders, patient } from "../providers/http.server";
import type { UnavailableProvider } from "../providers/outage";
import type { MetadataProvider, ScreenSource, SeriesMember, SeriesSource, WorkCandidate } from "../providers/types";
import { findByExternalId, findWorkByMatchKey, ingestCandidate, recordManualRead, upsertLibraryEntry } from "./catalog.server";
import { getCreatorFollow, getSeriesFollow, setCreatorFollowStatus, setSeriesFollowStatus } from "./follows.server";
import { containedBookIds } from "./collection-contents.server";
import { hardcoverBookIdsInLibrary, linkSeriesWorks, resolveSeries, UNMATCHED_RETRY_MS } from "./hardcover-link.server";
import type { LibraryStatus } from "./import.server";
import { sortNewBook } from "./graphic-novels.server";
import { isNonEnglish, resolveCandidateLanguage } from "./language";
import type { FollowFailure, ReleaseCheckState } from "./release-check";
import { isWatching, type MediaType } from "./media";
import { matchKey, normalizeSeriesName, stripParentheticals } from "./normalize";
import { recencyFloor } from "./recency";
import { parseReleaseDate } from "./release-date";
import { addFound, checkScreenFollow } from "./screen-releases.server";
import { numberLinePosition } from "./series-groups";
import { addWorkToSeries } from "./series.server";
import { familyOf, seriesFamilies } from "./series-type.server";
import { shownBookIds } from "./series-shown.server";

export type ReleaseCheckStats = {
  checked: number; found: number; failures: number; degraded: number;
};

export type CheckResult = { found: number; unavailable: UnavailableProvider[] };

/** Every provider search failed. Carries the ones that failed because they were unavailable. */
export class AllProvidersFailedError extends Error {
  constructor(readonly unavailable: UnavailableProvider[]) {
    super("all provider searches failed");
    this.name = "AllProvidersFailedError";
  }
}

const collectionRe = /\b(omnibus|collection|complete|anthology|box(ed)? set)\b/i;
const excerptRe = /\b(sneak peek|excerpt|preview)\b/i;

/**
 * SQL form of isNonEnglish()'s negation: unknown counts as English, so a release with
 * no resolved language still surfaces. Kept as one fragment so the dashboard count and
 * the dashboard list cannot drift apart.
 */
export const ENGLISH_OR_UNKNOWN = `(r.language IS NULL OR r.language = 'en')`;

function seriesWorkTitles(db: Db, seriesId: number): string[] {
  return (db.$client.prepare(
    `SELECT w.title FROM series_work sw JOIN work w ON w.id = sw.work_id WHERE sw.series_id = ?`,
  ).all(seriesId) as { title: string }[]).map((r) => r.title);
}

function seriesAuthors(db: Db, seriesId: number): string[] {
  return (db.$client.prepare(
    `SELECT c.name, count(DISTINCT sw.work_id) n FROM series_work sw
     JOIN work_creator wc ON wc.work_id = sw.work_id
     JOIN creator c ON c.id = wc.creator_id
     WHERE sw.series_id = ? GROUP BY c.name ORDER BY n DESC, c.name LIMIT 3`,
  ).all(seriesId) as { name: string }[]).map((r) => r.name);
}

function isSeriesEntry(
  c: WorkCandidate,
  s: { name: string; family: string },
  authors: string[],
  knownTitles: string[],
): boolean {
  if (familyOf(c.mediaType ?? "book") !== s.family) return false;
  const wanted = new Set(authors.map((a) => normalizeSeriesName(a)));
  if (!c.authors.some((a) => wanted.has(normalizeSeriesName(a)))) return false;
  const sname = normalizeSeriesName(s.name);
  if (collectionRe.test(c.title)) return false;
  if (excerptRe.test(c.title)) return false;
  // Heuristic for multi-contributor anthologies/magazines, not a hard author-count rule —
  // a genuine new release credited to 3+ contributors (translator, illustrator, co-author) would
  // also be dropped here; accepted since anthology noise was more common in practice.
  if (c.authors.length > 2) return false;
  const nt = normalizeSeriesName(stripParentheticals(c.title));
  if (nt === sname) return false;
  if (nt.startsWith(sname) && /^\d+$/.test(nt.slice(sname.length).trim())) return false;
  const contained = knownTitles.filter((t) => {
    const k = normalizeSeriesName(t);
    return k.length >= 4 && nt.includes(k);
  });
  if (contained.length >= 2) return false;
  return true;
}

/** Positions in the series held by a work with no Hardcover link — the only works allowed to
 *  claim a position by position alone. A linked work is identified by its link instead, so a
 *  mis-positioned linked book cannot make a missing book look owned. */
function unlinkedPositions(db: Db, seriesId: number): Set<number> {
  return new Set((db.$client.prepare(
    `SELECT sw.position p FROM series_work sw
     WHERE sw.series_id = ? AND sw.position IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM external_id x
         WHERE x.entity_type = 'work' AND x.entity_id = sw.work_id AND x.provider = 'hardcover')`,
  ).all(seriesId) as { p: number }[]).map((r) => r.p));
}

/**
 * The series-source path for a series follow. Returns how many releases it inserted, or null
 * when the series is not matched (the caller then uses author search). Throws on source errors;
 * the caller records them and falls back.
 */
async function checkViaSeriesSource(
  db: Db, f: { id: number }, seriesId: number, source: SeriesSource,
  opts: { backlist?: boolean; initialState?: "new" | "seen" },
): Promise<number | null> {
  const read = () => db.select().from(series).where(eq(series.id, seriesId)).get()!;
  const before = read();
  const retryUnmatched = before.hardcoverStatus === "unmatched" &&
    (!before.hardcoverCheckedAt || Date.now() - Date.parse(before.hardcoverCheckedAt) > UNMATCHED_RETRY_MS);
  if (before.hardcoverStatus == null || retryUnmatched) await resolveSeries(db, source, seriesId);
  else if (before.hardcoverStatus === "matched" || before.hardcoverStatus === "manual") await linkSeriesWorks(db, source, seriesId);
  const s = read();
  if ((s.hardcoverStatus !== "matched" && s.hardcoverStatus !== "manual") || s.hardcoverSeriesId == null) return null;

  const members: SeriesMember[] | null | undefined = await source.listMembers(String(s.hardcoverSeriesId), { mode: s.trackMode, shown: shownBookIds(db, s.id) });
  if (members == null) {
    // Hardcover no longer has this series (deleted or merged): drop the match so this follow
    // uses author search now, and re-resolves after the unmatched retry window.
    db.update(series).set({ hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null,
      hardcoverStatus: "unmatched", hardcoverCheckedAt: new Date().toISOString() })
      .where(eq(series.id, seriesId)).run();
    return null;
  }
  const linkedBooks = hardcoverBookIdsInLibrary(db);
  const containedBooks = containedBookIds(db);
  const claimedPositions = unlinkedPositions(db, seriesId);
  let found = 0;
  for (const m of members) {
    if (containedBooks.has(m.externalId)) continue;
    // Owned, in order: identity, title, position (unlinked works only); an existing release row
    // for this follow (including a dismissed one) is the onConflictDoNothing below.
    if (linkedBooks.has(m.externalId)) {
      const owned = db.select({ id: externalId.entityId }).from(externalId).where(and(
        eq(externalId.entityType, "work"), eq(externalId.provider, "hardcover"), eq(externalId.value, m.externalId))).get();
      if (owned) noteFutureRelease(db, owned.id, m.releaseDate);
      continue;
    }
    const author = m.authors[0];
    if (findWorkByMatchKey(db, matchKey(m.title, author))) continue;
    const stripped = stripParentheticals(m.title);
    if (stripped !== m.title && findWorkByMatchKey(db, matchKey(stripped, author))) continue;
    const no = numberLinePosition(m);
    if (no != null && claimedPositions.has(no)) continue;
    const candidate: WorkCandidate = {
      provider: "hardcover", externalId: m.externalId, title: m.title, authors: m.authors, isbns: [],
      firstPublicationYear: m.releaseYear ?? undefined, seriesName: s.name, seriesPosition: m.position ?? undefined,
    };
    // No recency floor: with real membership, every missing book is worth surfacing once.
    const res = db.insert(release).values({
      followId: f.id, title: m.title, provider: "hardcover", providerRef: m.externalId,
      matchKey: matchKey(m.title, author), origin: opts.backlist ? "backlist" : "sweep",
      publicationDate: m.releaseDate ?? (m.releaseYear ? String(m.releaseYear) : null),
      language: resolveCandidateLanguage(candidate), rawData: JSON.stringify(candidate),
      state: opts.initialState ?? "new",
    }).onConflictDoNothing().run();
    if (res.changes > 0) found++;
  }
  return found;
}

async function checkFollow(
  db: Db,
  f: { id: number; targetType: string; targetId: number },
  providers: MetadataProvider[],
  opts: { backlist?: boolean; initialState?: "new" | "seen" } = {},
  seriesSource: SeriesSource | null = null,
  screenSource: ScreenSource | null = null,
): Promise<CheckResult> {
  const unavailable = new UnavailableProviders();
  // A series follow asks "anything new in this series?" and filters candidates through
  // isSeriesEntry, which guesses at membership because no provider exposes it. A creator
  // follow asks "anything new by this person?", which needs no guessing -- so it accepts
  // everything the shared loop below does not reject for recency or for already being owned.
  let authors: string[];
  let knownTitles: string[];
  let accept: (c: WorkCandidate) => boolean;
  if (f.targetType === "creator") {
    const [c] = db.select().from(creator).where(eq(creator.id, f.targetId)).all();
    if (!c) return { found: 0, unavailable: [] };
    authors = [c.name];
    knownTitles = [];
    accept = () => true;
  } else {
    const [s] = db.select().from(series).where(eq(series.id, f.targetId)).all();
    if (!s) return { found: 0, unavailable: [] };
    const { family } = seriesFamilies(db).find((x) => x.id === s.id)!;
    // Book sources know nothing of films and shows, and an author search would only fail.
    if (family === "watching") {
      let found = 0;
      try {
        if (screenSource) found = await checkScreenFollow(db, f.id, s.id, screenSource);
      } catch (e) {
        if (unavailable.record(e)) throw new AllProvidersFailedError(unavailable.list);
        throw e;
      }
      db.update(follow).set({ lastCheckedAt: new Date().toISOString() }).where(eq(follow.id, f.id)).run();
      return { found, unavailable: [] };
    }
    if (seriesSource && s.hardcoverStatus !== "unlinked") {
      try {
        const found = await checkViaSeriesSource(db, f, s.id, seriesSource, opts);
        if (found !== null) {
          db.update(follow).set({ lastCheckedAt: new Date().toISOString() }).where(eq(follow.id, f.id)).run();
          return { found, unavailable: [] };
        }
      } catch (e) {
        // Any source failure falls back to author search for this follow, reported as an outage
        // when it is one.
        if (!unavailable.record(e)) console.error("series source failed, using author search:", e);
      }
    }
    authors = seriesAuthors(db, s.id);
    knownTitles = seriesWorkTitles(db, s.id);
    accept = (c) => isSeriesEntry(c, { name: s.name, family }, authors, knownTitles);
  }
  const candidates: WorkCandidate[] = [];
  let attempts = 0;
  let failures = 0;
  for (const p of providers) {
    for (const author of authors) {
      attempts++;
      try {
        candidates.push(...(await p.searchWorks({ author, backlist: opts.backlist })));
      } catch (e) {
        failures++;
        unavailable.record(e);
      }
    }
  }
  if (attempts > 0 && failures === attempts) throw new AllProvidersFailedError(unavailable.list);
  let found = 0;
  const seen = new Set<string>();
  // A book merged into another leaves its id there, under a title of its own. Its titles start as seen, so a second
  // source's copy of the same one is skipped as well.
  const seenTitles = new Set(candidates.filter((c) => findByExternalId(db, c.provider, c.externalId) !== null)
    .map((c) => normalizeSeriesName(stripParentheticals(c.title))));
  for (const c of candidates) {
    const ref = `${c.provider}|${c.externalId}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    if (!accept(c)) continue;
    // The routine sweep asks "did anything NEW come out?", so a book first published
    // before the floor is not enqueued. A backlist pass is a deliberate request for old
    // books and bypasses this. An unknown year fails open, matching ENGLISH_OR_UNKNOWN.
    //
    // This MUST run before the seenTitles claim below. Providers are swept in a fixed
    // order and every candidate from the first is evaluated before any from the second,
    // so if one provider under-dates a title the other dates correctly, checking recency
    // later would let the stale copy burn the title slot and silently drop the genuinely
    // new edition -- the exact loss this guard exists to prevent.
    if (!opts.backlist) {
      const year = c.firstPublicationYear;
      if (year !== undefined && year !== null && year < recencyFloor()) continue;
    }
    const titleKey = normalizeSeriesName(stripParentheticals(c.title));
    if (seenTitles.has(titleKey)) continue;
    seenTitles.add(titleKey);
    if (findWorkByMatchKey(db, matchKey(c.title, c.authors[0]))) continue;
    const stripped = stripParentheticals(c.title);
    if (stripped !== c.title && findWorkByMatchKey(db, matchKey(stripped, c.authors[0]))) continue;
    const res = db.insert(release).values({
      followId: f.id,
      title: c.title,
      provider: c.provider,
      providerRef: c.externalId,
      matchKey: matchKey(c.title, c.authors[0]),
      origin: opts.backlist ? "backlist" : "sweep",
      publicationDate: c.firstPublicationYear ? String(c.firstPublicationYear) : null,
      language: resolveCandidateLanguage(c),
      rawData: JSON.stringify(c),
      state: opts.initialState ?? "new",
    }).onConflictDoNothing().run();
    if (res.changes > 0) found++;
  }
  db.update(follow).set({ lastCheckedAt: new Date().toISOString() }).where(eq(follow.id, f.id)).run();
  return { found, unavailable: unavailable.list };
}

/** Failure details kept per run; the count beyond this is still exact. */
const MAX_FAILURE_DETAILS = 50;
const MAX_ERROR_LENGTH = 300;

export function failureDetail(followName: string, e: unknown): FollowFailure {
  const message = e instanceof Error ? e.message : String(e);
  return {
    follow: followName,
    error: message.slice(0, MAX_ERROR_LENGTH),
    unavailable: e instanceof AllProvidersFailedError ? e.unavailable.map((u) => u.provider) : [],
  };
}

function followLabel(db: Db, f: { id: number; targetType: string; targetId: number }): string {
  const row = f.targetType === "creator"
    ? db.select({ name: creator.name }).from(creator).where(eq(creator.id, f.targetId)).all()[0]
    : db.select({ name: series.name }).from(series).where(eq(series.id, f.targetId)).all()[0];
  return row?.name ?? `follow #${f.id}`;
}

export const runReleaseCheck = patient(async function runReleaseCheck(
  db: Db,
  providers: MetadataProvider[],
  opts: { onlyStale?: boolean; staleAfterMs?: number; seriesSource?: SeriesSource | null; screenSource?: ScreenSource | null } = {},
): Promise<ReleaseCheckStats> {
  const [run] = db.insert(jobRun).values({ type: "release_check" }).returning().all();
  const stats: ReleaseCheckStats = { checked: 0, found: 0, failures: 0, degraded: 0 };
  const failed: FollowFailure[] = [];
  const done = new Set<number>();
  // Re-read after every follow, so one followed while this run is going still gets checked by
  // it -- otherwise a Check click refused because this run was busy would silently skip it.
  const pending = () => (opts.onlyStale ? staleActiveFollows(db, opts.staleAfterMs) : activeFollows(db)).filter((f) => !done.has(f.id));
  // The heartbeat is what isReleaseCheckRunning trusts, so a long run stays "running" and a
  // crashed one stops looking active ten minutes after its last progress.
  const progress = (remaining: number) => db.update(jobRun).set({
    summary: JSON.stringify({ done: done.size, total: done.size + remaining, heartbeatAt: new Date().toISOString() }),
  }).where(eq(jobRun.id, run.id)).run();
  try {
    let next = pending();
    progress(next.length);
    while (next.length) {
      const f = next[0];
      try {
        const result = await checkFollow(db, f, providers, {}, opts.seriesSource ?? null, opts.screenSource ?? null);
        stats.found += result.found;
        stats.checked++;
        if (result.unavailable.length) stats.degraded++;
      } catch (e) {
        stats.failures++;
        if (e instanceof AllProvidersFailedError && e.unavailable.length) stats.degraded++;
        if (failed.length < MAX_FAILURE_DETAILS) failed.push(failureDetail(followLabel(db, f), e));
      }
      done.add(f.id);
      next = pending();
      progress(next.length);
    }
    // Books waiting to be published ride along on every run; this step never fails the run.
    try { await checkUnpublished(db, opts.seriesSource ?? null); } catch (e) { console.error("unpublished check failed:", e); }
  } catch (e) {
    db.update(jobRun).set({ status: "failed", summary: String(e), finishedAt: new Date().toISOString() })
      .where(eq(jobRun.id, run.id)).run();
    throw e;
  }
  db.update(jobRun).set({
    status: "done",
    summary: JSON.stringify({ ...stats, total: done.size, failed }),
    finishedAt: new Date().toISOString(),
  }).where(eq(jobRun.id, run.id)).run();
  return stats;
});

/** Starts a check in the background unless one is already running. True when it started. */
export function startReleaseCheck(
  db: Db,
  providers: MetadataProvider[],
  opts: { onlyStale?: boolean; seriesSource?: SeriesSource | null; screenSource?: ScreenSource | null } = {},
): boolean {
  if (isReleaseCheckRunning(db)) return false;
  // runReleaseCheck inserts its running job_run row before its first await, so a second call in
  // the same tick already sees it.
  void runReleaseCheck(db, providers, opts).catch((e) => console.error("release check failed:", e));
  return true;
}

export function releaseCheckState(db: Db): ReleaseCheckState {
  const running = runningCheck(db);
  if (running) {
    const p = parseSummary(running.summary);
    return { kind: "running", done: Number(p?.done ?? 0), total: Number(p?.total ?? 0), startedAt: running.started_at };
  }
  const [last] = db.$client.prepare(
    `SELECT status, summary FROM job_run
     WHERE type = 'release_check' AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`,
  ).all() as { status: string; summary: string | null }[];
  let lastRun: Extract<ReleaseCheckState, { kind: "idle" }>["lastRun"] = null;
  if (last?.status === "failed") {
    lastRun = { status: "failed", error: last.summary ?? "unknown error" };
  } else if (last) {
    const s = parseSummary(last.summary) ?? {};
    const failureCount = Number(s.failures ?? 0);
    lastRun = {
      status: "done",
      // Runs recorded before progress tracking carry no total; checked + failures is the same number.
      total: Number(s.total ?? Number(s.checked ?? 0) + failureCount),
      failureCount,
      failed: Array.isArray(s.failed) ? (s.failed as FollowFailure[]) : [],
    };
  }
  return { kind: "idle", lastCheckedAt: lastReleaseCheckAt(db), lastRun };
}

function parseSummary(summary: string | null): Record<string, unknown> | null {
  if (!summary) return null;
  try {
    const v = JSON.parse(summary);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function lastReleaseCheckAt(db: Db): string | null {
  const [row] = db.$client.prepare(
    `SELECT finished_at f FROM job_run WHERE type = 'release_check' AND status = 'done'
     ORDER BY finished_at DESC LIMIT 1`,
  ).all() as { f: string }[];
  return row?.f ?? null;
}

const CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

function activeFollows(db: Db) {
  return db.select().from(follow).where(eq(follow.status, "active")).all();
}

function staleActiveFollows(db: Db, staleAfterMs = CHECK_INTERVAL_MS) {
  const cutoff = new Date(Date.now() - staleAfterMs).toISOString();
  return activeFollows(db)
    .filter((f) => !f.lastCheckedAt || f.lastCheckedAt < cutoff);
}

export function hasStaleFollows(db: Db, staleAfterMs?: number): boolean {
  return staleActiveFollows(db, staleAfterMs).length > 0;
}

export function isReleaseCheckStale(db: Db): boolean {
  return hasStaleFollows(db);
}

/**
 * The newest release_check still marked running whose last progress update (or, for a row with
 * no heartbeat, its start) is under ten minutes old. A process that died mid-run leaves its row
 * "running" for ever; the window is what lets a later check start.
 */
function runningCheck(db: Db): { summary: string | null; started_at: string } | null {
  const [row] = db.$client.prepare(
    `SELECT summary, started_at FROM job_run WHERE type = 'release_check' AND status = 'running'
     AND datetime(COALESCE(CASE WHEN json_valid(summary) THEN json_extract(summary, '$.heartbeatAt') END, started_at))
         > datetime('now', '-10 minutes')
     ORDER BY id DESC LIMIT 1`,
  ).all() as { summary: string | null; started_at: string }[];
  return row ?? null;
}

export function isReleaseCheckRunning(db: Db): boolean {
  return runningCheck(db) !== null;
}

/**
 * Minimum gap between background sweeps, whatever their outcome.
 *
 * Without this, a follow that can never be checked -- every provider failing, or its target
 * row deleted -- stays stale for ever, so every dashboard load more than ten minutes after
 * the last one started another sweep. With `onlyStale: true` that sweep re-checked exactly
 * the broken follow and nothing else, burning provider quota indefinitely.
 *
 * An hour is not a failure backoff: per-follow staleness is seven days, so triggering more
 * often than hourly buys nothing even when everything is healthy. Deliberately NOT fixed by
 * stamping `lastCheckedAt` on failure, which would have widened a failing follow's retry gap
 * from minutes to seven days -- and the routine sweep only asks for each author's newest 25
 * per provider, so a wider gap risks newly published books falling off the end of that window
 * before anything sees them.
 */
const BACKGROUND_CHECK_COOLDOWN_MS = 60 * 60 * 1000;

function finishedRecently(db: Db): boolean {
  const cutoff = new Date(Date.now() - BACKGROUND_CHECK_COOLDOWN_MS).toISOString();
  // Any terminal status counts. A run whose follows all failed is still recorded `done`, and a
  // run that threw is `failed`; letting either retry immediately reproduces the thrash.
  const [row] = db.$client.prepare(
    `SELECT 1 x FROM job_run
     WHERE type = 'release_check' AND finished_at IS NOT NULL AND finished_at > ?
     LIMIT 1`,
  ).all(cutoff) as { x: number }[];
  return !!row;
}

export function maybeStartBackgroundReleaseCheck(db: Db, providers: MetadataProvider[], seriesSource: SeriesSource | null = null, screenSource: ScreenSource | null = null): boolean {
  if (!isReleaseCheckStale(db) || finishedRecently(db)) return false;
  return startReleaseCheck(db, providers, { onlyStale: true, seriesSource, screenSource });
}

export function addReleaseToLibrary(
  db: Db,
  releaseId: number,
  opts: { status: LibraryStatus; linkSeries: boolean; preserveExistingStatus?: boolean },
): number {
  const [r] = db.select().from(release).where(eq(release.id, releaseId)).all();
  if (!r) throw notFound("release");
  if (!r.rawData) throw new Error("release has no payload");
  const [f] = db.select().from(follow).where(eq(follow.id, r.followId)).all();
  if (!f) throw notFound("release");
  const candidate = JSON.parse(r.rawData) as WorkCandidate;
  const { seriesName: _sn, seriesPosition, ...bare } = candidate;
  const watched = isWatching(candidate.mediaType ?? "book");
  return db.transaction(() => {
    const { workId, created } = watched
      ? { workId: addFound(db, f.targetId, candidate, parseReleaseDate(r.publicationDate), opts.linkSeries), created: false }
      : ingestCandidate(db, bare as WorkCandidate);
    // What the row showed is on the book's page at once; the book's own lookup still runs.
    if (r.plot) {
      db.update(work).set({ description: r.plot, descriptionSource: r.plotSource })
        .where(and(eq(work.id, workId), isNull(work.description))).run();
      db.update(work).set({ subjects: r.plotTags }).where(and(eq(work.id, workId), eq(work.subjects, "[]"))).run();
    }
    // f.targetId is only a series id when the follow targets a series; a creator follow's
    // targetId is a creator id, and linking that into seriesWork would be wrong.
    if (opts.linkSeries && f.targetType === "series" && !watched) {
      addWorkToSeries(db, f.targetId, workId, seriesPosition ?? null);
      if (created) sortNewBook(db, workId);
    }
    const hasExistingEntry = !!db.select().from(libraryEntry)
      .where(eq(libraryEntry.workId, workId)).all()[0];
    if (!(opts.preserveExistingStatus && hasExistingEntry)) {
      // The status is an explicit per-row choice, so it is applied even when an entry exists —
      // unless the caller asked to preserve an existing status (the bulk "add to series" path,
      // which has no status control of its own; see addReleasesToSeries).
      upsertLibraryEntry(db, workId, { status: opts.status });
      recordManualRead(db, workId, opts.status);
    }
    noteFutureRelease(db, workId, r.publicationDate);
    db.update(release).set({ state: "added", updatedAt: new Date().toISOString() })
      .where(eq(release.id, releaseId)).run();
    return workId;
  });
}

export async function checkSeriesNow(
  db: Db,
  seriesId: number,
  providers: MetadataProvider[],
  seriesSource: SeriesSource | null = null,
): Promise<CheckResult & { followCreated: boolean }> {
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  if (!s) throw notFound("series");
  let f = getSeriesFollow(db, seriesId);
  let followCreated = false;
  if (!f) {
    setSeriesFollowStatus(db, seriesId, "active");
    f = getSeriesFollow(db, seriesId)!;
    followCreated = true;
  }
  const result = await checkFollow(db, f, providers, { backlist: true, initialState: "seen" }, seriesSource);
  return { ...result, followCreated };
}

/**
 * The deliberate deep pass for a creator: everything this person has published, not just what
 * cleared the recency floor. Mirrors checkSeriesNow, including creating the follow when absent
 * so "find their backlist" works on a creator you have not followed yet.
 */
export async function checkCreatorNow(
  db: Db,
  creatorId: number,
  providers: MetadataProvider[],
): Promise<CheckResult & { followCreated: boolean }> {
  const [c] = db.select().from(creator).where(eq(creator.id, creatorId)).all();
  if (!c) throw notFound("creator");
  let f = getCreatorFollow(db, creatorId);
  let followCreated = false;
  if (!f) {
    setCreatorFollowStatus(db, creatorId, "active");
    f = getCreatorFollow(db, creatorId)!;
    followCreated = true;
  }
  const result = await checkFollow(db, f, providers, { backlist: true, initialState: "seen" });
  return { ...result, followCreated };
}

export function seriesCandidates(db: Db, seriesId: number) {
  return db.$client.prepare(
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.language, r.state
     FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'series'
     WHERE f.target_id = ? AND r.state IN ('new', 'seen')
     ORDER BY r.publication_date IS NULL, r.publication_date, r.title COLLATE NOCASE`,
  ).all(seriesId) as {
    id: number; title: string; publicationDate: string | null;
    provider: string; language: string | null; state: string;
  }[];
}

export function releaseIdsForSeries(db: Db, seriesId: number): number[] {
  return seriesCandidates(db, seriesId).map((c) => c.id);
}

type StoredPlot = { plot: string | null; plotTags: string; plotCheckedAt: string | null };
const withPlot = <T extends StoredPlot>({ plotTags, plotCheckedAt, ...r }: T) =>
  ({ ...r, plotTags: JSON.parse(plotTags) as string[], plotChecked: plotCheckedAt !== null });

/**
 * A creator follow's pending candidates. Deliberately NOT filtered by origin, mirroring
 * seriesCandidates: this page shows everything still awaiting a decision for this author,
 * whether a sweep or a backlist pass found it. The origin filter exists on the inbox side.
 */
export function creatorCandidates(db: Db, creatorId: number) {
  const rows = db.$client.prepare(
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.language, r.state, r.raw_data rawData,
            r.plot, r.plot_tags plotTags, r.plot_checked_at plotCheckedAt
     FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'creator'
     WHERE f.target_id = ? AND r.state IN ('new', 'seen')
     ORDER BY r.publication_date IS NULL, r.publication_date DESC, r.title COLLATE NOCASE`,
  ).all(creatorId) as ({
    id: number; title: string; publicationDate: string | null;
    provider: string; language: string | null; state: string; rawData: string | null;
  } & StoredPlot)[];
  return rows.map(({ rawData, ...r }) => ({ ...withPlot(r), authors: rawData ? (JSON.parse(rawData) as WorkCandidate).authors ?? [] : [] }));
}

export function releaseIdsForCreator(db: Db, creatorId: number): number[] {
  return creatorCandidates(db, creatorId).map((c) => c.id);
}

export function addReleasesToSeries(db: Db, releaseIds: number[]): void {
  db.transaction(() => {
    for (const id of releaseIds) {
      // Bulk-add has no status control of its own — preserve an existing library status rather
      // than stomping it with the "want_to_read" default (see the addReleaseToLibrary comment).
      addReleaseToLibrary(db, id, { status: "want_to_read", linkSeries: true, preserveExistingStatus: true });
    }
  });
}

export function dismissReleases(db: Db, releaseIds: number[]): void {
  db.transaction(() => {
    for (const id of releaseIds) {
      const res = db.update(release)
        .set({ state: "dismissed", updatedAt: new Date().toISOString() })
        .where(eq(release.id, id)).run();
      if (res.changes === 0) throw notFound("release");
    }
  });
}

/** The books that finds added or matched in the last hour became, by find, so the line left in the inbox can lead there. */
export function recentlySettled(db: Db, now = Date.now()): Record<number, number> {
  return Object.fromEntries((db.$client.prepare(
    `SELECT r.id, x.entity_id workId FROM release r
     JOIN external_id x ON x.entity_type = 'work' AND x.provider = r.provider AND x.value = r.provider_ref
     WHERE r.state IN ('added', 'dismissed') AND r.updated_at > ?`,
  ).all(new Date(now - 60 * 60_000).toISOString()) as { id: number; workId: number }[]).map((r) => [r.id, r.workId]));
}

/** Counts every follow's, or only those `isOn` accepts. */
export function newReleaseCount(db: Db, isOn?: (targetType: "series" | "creator", targetId: number) => boolean): number {
  if (isOn) {
    const rows = db.$client.prepare(
      `SELECT f.target_type type, f.target_id id, count(*) n FROM release r JOIN follow f ON f.id = r.follow_id
       WHERE r.state = 'new' AND ${ENGLISH_OR_UNKNOWN} GROUP BY f.id`,
    ).all() as { type: "series" | "creator"; id: number; n: number }[];
    return rows.reduce((sum, r) => sum + (isOn(r.type, r.id) ? r.n : 0), 0);
  }
  const [row] = db.$client.prepare(
    `SELECT count(*) n FROM release r WHERE r.state = 'new' AND ${ENGLISH_OR_UNKNOWN}`,
  ).all() as { n: number }[];
  return row.n;
}

/** Per followed series, its new English-or-unknown releases: the same rule as newReleaseCount. */
export function newReleasesBySeries(db: Db): Map<number, number> {
  const rows = db.$client.prepare(
    `SELECT f.target_id seriesId, count(*) n FROM release r
     JOIN follow f ON f.id = r.follow_id AND f.target_type = 'series'
     WHERE r.state = 'new' AND ${ENGLISH_OR_UNKNOWN}
     GROUP BY f.target_id`,
  ).all() as { seriesId: number; n: number }[];
  return new Map(rows.map((r) => [r.seriesId, r.n]));
}

export function latestNewReleases(db: Db, limit = 5) {
  return db.$client.prepare(
    `SELECT r.id, r.title, COALESCE(s.name, c.name, '(unknown)') targetName
     FROM release r
     JOIN follow f ON f.id = r.follow_id
     LEFT JOIN series s ON f.target_type = 'series' AND s.id = f.target_id
     LEFT JOIN creator c ON f.target_type = 'creator' AND c.id = f.target_id
     WHERE r.state = 'new' AND ${ENGLISH_OR_UNKNOWN}
     ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
  ).all(limit) as { id: number; title: string; targetName: string }[];
}

export type InboxCandidate = {
  id: number; title: string; publicationDate: string | null; provider: string;
  language: string | null; state: "new" | "seen";
  followId: number; targetType: "series" | "creator"; targetId: number; targetName: string;
  author: string | null; mediaType: MediaType;
} & PlotFields;

/**
 * The triage inbox: candidates still awaiting a decision. Added and dismissed rows stay in
 * the table as the record of what was decided, but leave the page — acting on a row is what
 * makes it disappear, which is the difference between an inbox and a log.
 */
/**
 * The triage inbox: candidates that arrived on their own and still await a decision. A backlist
 * pass is a deliberate request made on a follow's own page, so its rows are triaged there and
 * never here -- that is what origin distinguishes.
 */
export function listInboxCandidates(db: Db): InboxCandidate[] {
  const rows = db.$client.prepare(
    `SELECT r.id, r.title, r.publication_date publicationDate, r.provider, r.state, r.language,
            f.id followId, f.target_type targetType, f.target_id targetId,
            COALESCE(s.name, c.name, '(unknown)') targetName,
            json_extract(r.raw_data, '$.authors[0]') author, COALESCE(json_extract(r.raw_data, '$.mediaType'), 'book') mediaType,
            r.plot, r.plot_tags plotTags, r.plot_checked_at plotCheckedAt
     FROM release r
     JOIN follow f ON f.id = r.follow_id
     LEFT JOIN series s ON f.target_type = 'series' AND s.id = f.target_id
     LEFT JOIN creator c ON f.target_type = 'creator' AND c.id = f.target_id
     WHERE r.state IN ('new','seen') AND r.origin = 'sweep'
     ORDER BY r.publication_date IS NULL, r.publication_date DESC,
              r.created_at DESC, r.id DESC`,
  ).all() as (Omit<InboxCandidate, keyof PlotFields> & StoredPlot)[];
  return rows.map(withPlot);
}

export type InboxGroup = {
  followId: number; targetType: "series" | "creator"; targetId: number;
  targetName: string; rows: InboxCandidate[];
};

export function inboxGroups(db: Db, opts: { showAll: boolean; isOn?: (r: InboxCandidate) => boolean }): { groups: InboxGroup[]; hiddenCount: number } {
  const all = opts.isOn ? listInboxCandidates(db).filter(opts.isOn) : listInboxCandidates(db);
  const foreign = all.filter((r) => isNonEnglish(r.language));
  const visible = opts.showAll ? all : all.filter((r) => !isNonEnglish(r.language));

  const byFollow = new Map<number, InboxGroup>();
  for (const r of visible) {
    if (!byFollow.has(r.followId)) {
      byFollow.set(r.followId, {
        followId: r.followId, targetType: r.targetType, targetId: r.targetId,
        targetName: r.targetName, rows: [],
      });
    }
    byFollow.get(r.followId)!.rows.push(r);
  }
  const groups = [...byFollow.values()].sort(
    (a, b) => b.rows.length - a.rows.length || a.targetName.localeCompare(b.targetName),
  );

  return { groups, hiddenCount: foreign.length };
}
