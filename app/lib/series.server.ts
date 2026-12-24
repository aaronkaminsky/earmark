import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { follow, followSuppression, release, series, seriesMergeUndo, seriesWork, work } from "../db/schema";
import { coverSql } from "./covers.server";
import { normalizeSeriesName } from "./normalize";
import { notOutYet } from "./release-date";
import type { SeriesKind } from "./series-kinds";

// SQLite LIKE treats % and _ as wildcards, so an unescaped user term like "%" matches
// every row. Pair with `LIKE ? ESCAPE '\'`.
function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * How many of a series' works are still unfinished — no library entry at all, or one marked
 * `want_to_read` or `in_progress`.
 *
 * Deliberately WIDER than `seriesProgress`'s `nextUnreadWorkId`, which stops at the first work
 * that is unentered or `want_to_read` and so ignores `in_progress`. The two answer different
 * questions: that one is "what do I read next", this one is "how much of this is left", and a
 * book you are part-way through is still left. `abandoned` and `excluded` are excluded from
 * both, since neither is ever going to be finished and counting them would keep a series
 * flagged for ever.
 *
 * Counts `sw.work_id` rather than `*` so a series with no works at all comes back as 0, not 1.
 */
const UNFINISHED_COUNT =
  `count(CASE WHEN le.status IS NULL OR le.status IN ('want_to_read', 'in_progress')
              THEN sw.work_id END)`;

/** `UNFINISHED_COUNT` restricted to main-series books (unset kind counts as main). */
const MAIN_UNFINISHED_COUNT =
  `count(CASE WHEN (le.status IS NULL OR le.status IN ('want_to_read', 'in_progress'))
                AND (sw.kind IS NULL OR sw.kind = 'main')
              THEN sw.work_id END)`;

const FOLLOW_STATUS_RANK =
  "CASE f.status WHEN 'active' THEN 0 WHEN 'archived' THEN 1 ELSE 2 END";

export function restampSeriesMediaTypes(db: Db): number {
  let changed = 0;
  for (const s of db.select().from(series).all()) {
    const counts = db.$client.prepare(
      `SELECT w.media_type t, count(*) n FROM series_work sw
       JOIN work w ON w.id = sw.work_id
       WHERE sw.series_id = ? GROUP BY w.media_type ORDER BY n DESC`,
    ).all(s.id) as { t: "book" | "movie" | "tv" | "podcast"; n: number }[];
    if (!counts.length) continue;
    const top = counts.filter((c) => c.n === counts[0].n);
    if (top.length > 1 || top[0].t === s.mediaType) continue;
    const majority = top[0].t;
    const [collision] = db.select().from(series)
      .where(and(eq(series.name, s.name), eq(series.mediaType, majority))).all();
    if (collision) {
      mergeSeries(db, collision.id, s.id);
    } else {
      db.update(series).set({ mediaType: majority }).where(eq(series.id, s.id)).run();
    }
    changed++;
  }
  return changed;
}

export function mergeSeries(db: Db, targetId: number, sourceId: number): void {
  if (targetId === sourceId) return;
  db.transaction(() => {
    const [target] = db.select().from(series).where(eq(series.id, targetId)).all();
    const [source] = db.select().from(series).where(eq(series.id, sourceId)).all();
    if (!target || !source) throw new Error("series not found");
    const byWork = new Map(
      db.select().from(seriesWork).where(eq(seriesWork.seriesId, targetId)).all()
        .map((l) => [l.workId, l]),
    );
    const sourceLinks = db.select().from(seriesWork).where(eq(seriesWork.seriesId, sourceId)).all();
    for (const link of sourceLinks) {
      const existing = byWork.get(link.workId);
      if (!existing) {
        db.insert(seriesWork).values({ seriesId: targetId, workId: link.workId, position: link.position, kind: link.kind }).run();
      } else {
        const patch: { position?: number; kind?: SeriesKind } = {};
        if (existing.position === null && link.position !== null) patch.position = link.position;
        if (existing.kind === null && link.kind !== null) patch.kind = link.kind;
        if (Object.keys(patch).length) {
          db.update(seriesWork).set(patch)
            .where(and(eq(seriesWork.seriesId, targetId), eq(seriesWork.workId, link.workId))).run();
        }
      }
    }
    db.delete(seriesWork).where(eq(seriesWork.seriesId, sourceId)).run();

    const [targetFollow] = db.select().from(follow)
      .where(and(eq(follow.targetType, "series"), eq(follow.targetId, targetId))).all();
    const [sourceFollow] = db.select().from(follow)
      .where(and(eq(follow.targetType, "series"), eq(follow.targetId, sourceId))).all();

    let repointedFollowId: number | null = null;
    let deletedFollowStatus: "active" | "archived" | null = null;
    let deletedFollowLastCheckedAt: string | null = null;
    let movedReleaseIds: number[] = [];

    if (sourceFollow) {
      if (!targetFollow) {
        repointedFollowId = sourceFollow.id;
        db.update(follow).set({ targetId }).where(eq(follow.id, sourceFollow.id)).run();
      } else {
        deletedFollowStatus = sourceFollow.status;
        deletedFollowLastCheckedAt = sourceFollow.lastCheckedAt;
        const sourceReleases = db.select().from(release)
          .where(eq(release.followId, sourceFollow.id)).all();
        const targetKeys = new Set(
          db.select({ matchKey: release.matchKey }).from(release)
            .where(eq(release.followId, targetFollow.id)).all()
            .map((r) => r.matchKey),
        );
        for (const r of sourceReleases) {
          if (targetKeys.has(r.matchKey)) {
            // The target already holds a row for this exact book (e.g. the two
            // follows share an author): the target's row is the one that
            // continues to exist, so drop the now-redundant source row rather
            // than repoint it into a UNIQUE-constraint collision. This row is
            // not recoverable by undo — it is deliberately not recorded below.
            db.delete(release).where(eq(release.id, r.id)).run();
          } else {
            db.update(release).set({ followId: targetFollow.id })
              .where(eq(release.id, r.id)).run();
            movedReleaseIds.push(r.id);
          }
        }
        db.delete(follow).where(eq(follow.id, sourceFollow.id)).run();
      }
    }

    // The source series ceases to exist; a dismissal of it does not transfer to
    // the target, which the user never dismissed. Undoing the merge does not
    // restore it.
    db.delete(followSuppression)
      .where(and(eq(followSuppression.targetType, "series"), eq(followSuppression.targetId, sourceId))).run();

    db.delete(seriesMergeUndo).run();
    db.insert(seriesMergeUndo).values({
      sourceName: source.name,
      sourceMediaType: source.mediaType,
      targetSeriesId: targetId,
      movedWorkIds: JSON.stringify(sourceLinks.map((l) => ({ workId: l.workId, position: l.position, kind: l.kind, wasOnTargetBefore: byWork.has(l.workId) }))),
      repointedFollowId,
      deletedFollowStatus,
      deletedFollowLastCheckedAt,
      movedReleaseIds: movedReleaseIds.length ? JSON.stringify(movedReleaseIds) : null,
    }).run();

    // Undoing the merge does not move typed stories or put-back members back (same as followSuppression).
    db.run(sql`UPDATE collection_story SET series_id = ${targetId} WHERE series_id = ${sourceId}`);
    db.run(sql`INSERT OR IGNORE INTO series_member_shown (series_id, hardcover_book_id, created_at)
      SELECT ${targetId}, hardcover_book_id, created_at FROM series_member_shown WHERE series_id = ${sourceId}`);
    db.run(sql`DELETE FROM series_member_shown WHERE series_id = ${sourceId}`);
    db.run(sql`INSERT OR IGNORE INTO kept_position (series_id, work_id, hardcover_book_id, hardcover_position, created_at)
      SELECT ${targetId}, work_id, hardcover_book_id, hardcover_position, created_at FROM kept_position WHERE series_id = ${sourceId}`);
    db.run(sql`DELETE FROM kept_position WHERE series_id = ${sourceId}`);
    db.run(sql`INSERT OR IGNORE INTO unlisted_ok (series_id, work_id, created_at)
      SELECT ${targetId}, work_id, created_at FROM unlisted_ok WHERE series_id = ${sourceId}`);
    db.run(sql`DELETE FROM unlisted_ok WHERE series_id = ${sourceId}`);

    db.delete(series).where(eq(series.id, sourceId)).run();
  });
}

export function removeWorkFromSeries(db: Db, seriesId: number, workId: number): void {
  db.delete(seriesWork).where(and(eq(seriesWork.seriesId, seriesId), eq(seriesWork.workId, workId))).run();
}

export function setWorkPosition(db: Db, seriesId: number, workId: number, position: number | null): void {
  db.update(seriesWork).set({ position })
    .where(and(eq(seriesWork.seriesId, seriesId), eq(seriesWork.workId, workId))).run();
}

export function setSeriesKind(db: Db, seriesId: number, workId: number, kind: SeriesKind | null): void {
  db.update(seriesWork).set({ kind })
    .where(and(eq(seriesWork.seriesId, seriesId), eq(seriesWork.workId, workId))).run();
}

export function addWorkToSeries(db: Db, seriesId: number, workId: number, position: number | null = null): void {
  db.insert(seriesWork).values({ seriesId, workId, position }).onConflictDoNothing().run();
}

export function addWorksToSeries(db: Db, seriesId: number, workIds: number[]): void {
  db.transaction(() => {
    for (const workId of workIds) addWorkToSeries(db, seriesId, workId);
  });
}

// Matches on author OR title. Title matching is load-bearing, not a convenience: 14 of the
// 807 works in the real library have no creator row at all (Hellboy, Transmetropolitan, the
// Lord of the Rings films), and there is no UI for adding one -- an author-only search would
// make exactly the works most worth grouping into a series permanently unreachable here.
export function worksNotInSeries(
  db: Db,
  seriesId: number,
  query: string,
): { id: number; title: string; firstPublicationYear: number | null; authorName: string | null }[] {
  const term = query.trim();
  if (!term) return [];
  const like = likeContains(term);
  return db.$client.prepare(
    `SELECT w.id, w.title, w.first_publication_year firstPublicationYear,
            MIN(CASE WHEN c.name LIKE ? ESCAPE '\\' THEN c.name END) matchedAuthor,
            MIN(c.name) anyAuthor
     FROM work w
     JOIN series s ON s.id = ?
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id
     WHERE w.media_type = s.media_type
       AND NOT EXISTS (SELECT 1 FROM series_work sw WHERE sw.series_id = ? AND sw.work_id = w.id)
     GROUP BY w.id
     HAVING w.title LIKE ? ESCAPE '\\' OR matchedAuthor IS NOT NULL
     ORDER BY w.first_publication_year IS NULL, w.first_publication_year, w.title COLLATE NOCASE`,
  ).all(like, seriesId, seriesId, like).map((r) => {
    const row = r as { id: number; title: string; firstPublicationYear: number | null; matchedAuthor: string | null; anyAuthor: string | null };
    return {
      id: row.id,
      title: row.title,
      firstPublicationYear: row.firstPublicationYear,
      authorName: row.matchedAuthor ?? row.anyAuthor,
    };
  });
}

export function seriesNotContainingWork(
  db: Db,
  workId: number,
  mediaType: string,
  q?: string,
): { id: number; name: string }[] {
  const params: unknown[] = [mediaType, workId];
  let nameFilter = "";
  if (q?.trim()) {
    nameFilter = `AND s.name LIKE ? ESCAPE '\\'`;
    params.push(likeContains(q.trim()));
  }
  return db.$client.prepare(
    `SELECT s.id, s.name FROM series s
     WHERE s.media_type = ?
       AND NOT EXISTS (SELECT 1 FROM series_work sw WHERE sw.series_id = s.id AND sw.work_id = ?)
       ${nameFilter}
     ORDER BY s.name COLLATE NOCASE`,
  ).all(...params) as { id: number; name: string }[];
}

export function seriesOtherThan(db: Db, seriesId: number, q?: string): { id: number; name: string }[] {
  const params: unknown[] = [seriesId];
  let nameFilter = "";
  if (q?.trim()) {
    nameFilter = `AND s.name LIKE ? ESCAPE '\\'`;
    params.push(likeContains(q.trim()));
  }
  return db.$client.prepare(
    `SELECT s.id, s.name FROM series s
     WHERE s.id != ? ${nameFilter}
     ORDER BY s.name COLLATE NOCASE`,
  ).all(...params) as { id: number; name: string }[];
}

export function deleteSeries(db: Db, seriesId: number): void {
  db.transaction(() => {
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Error("series not found");
    db.delete(seriesWork).where(eq(seriesWork.seriesId, seriesId)).run();
    db.delete(seriesMergeUndo).where(eq(seriesMergeUndo.targetSeriesId, seriesId)).run();
    db.run(sql`DELETE FROM kept_position WHERE series_id = ${seriesId}`);
    db.run(sql`DELETE FROM unlisted_ok WHERE series_id = ${seriesId}`);
    const [f] = db.select().from(follow)
      .where(and(eq(follow.targetType, "series"), eq(follow.targetId, seriesId))).all();
    if (f) {
      db.delete(release).where(eq(release.followId, f.id)).run();
      db.delete(follow).where(eq(follow.id, f.id)).run();
    }
    db.delete(followSuppression)
      .where(and(eq(followSuppression.targetType, "series"), eq(followSuppression.targetId, seriesId))).run();
    db.delete(series).where(eq(series.id, seriesId)).run();
  });
}

/** The read book with the latest date, then the highest checkout number; ties go to the later one in the list. */
function latestRead<T extends { status: string | null; lastReadAt: string | null; lastOrdinal: number | null }>(works: T[]): T | null {
  const key = (w: T) => ({ at: w.lastReadAt ?? "", ord: w.lastOrdinal ?? -1 });
  let best: T | null = null;
  for (const w of works) {
    if (w.status !== "read") continue;
    const [cur, top] = [key(w), best && key(best)];
    if (!top || cur.at > top.at || (cur.at === top.at && cur.ord >= top.ord)) best = w;
  }
  return best;
}

export function seriesProgress(db: Db, seriesId: number) {
  const [meta] = db.$client.prepare("SELECT name, media_type mediaType FROM series WHERE id=?")
    .all(seriesId) as { name: string; mediaType: string }[];
  const works = db.$client.prepare(
    `SELECT w.id workId, w.title, sw.position, sw.kind, le.status,
            w.unpublished, w.release_date releaseDate, w.first_publication_year year,
            ce.max_occurred lastReadAt, ce.max_ordinal lastOrdinal, ${coverSql("w")} coverUrl
     FROM series_work sw
     JOIN work w ON w.id = sw.work_id
     LEFT JOIN library_entry le ON le.work_id = w.id
     LEFT JOIN (
       -- Only for ordering. A book added as read has no date, and counts from when that was recorded;
       -- timestamps go to local time, and a day the user gave comes after them on the same day.
       SELECT work_id, max(CASE
                WHEN occurred_at LIKE '%T%' THEN datetime(occurred_at, 'localtime')
                WHEN length(occurred_at) = 10 THEN occurred_at || ' 24'
                WHEN occurred_at IS NOT NULL THEN occurred_at
                WHEN source = 'manual' THEN datetime(created_at, 'localtime')
              END) max_occurred,
              max(source_ordinal) max_ordinal
       FROM consumption_event GROUP BY work_id
     ) ce ON ce.work_id = w.id
     WHERE sw.series_id = ?
     GROUP BY w.id
     ORDER BY sw.position IS NULL, sw.position,
              w.first_publication_year IS NULL, w.first_publication_year,
              w.title COLLATE NOCASE`,
  ).all(seriesId) as {
    workId: number; title: string; position: number | null; kind: SeriesKind | null; status: string | null;
    unpublished: number; releaseDate: string | null; year: number | null;
    lastReadAt: string | null; lastOrdinal: number | null; coverUrl: string | null;
  }[];

  const isMain = (w: { kind: SeriesKind | null }) => w.kind == null || w.kind === "main";
  const isUnread = (w: { status: string | null }) => !w.status || w.status === "want_to_read";
  type Row = (typeof works)[number];
  const isWaiting = (w: Row) => notOutYet({ unpublished: !!w.unpublished, releaseDate: w.releaseDate, year: w.year });
  const isReadable = (w: Row) => isUnread(w) && !isWaiting(w);
  // The first book to read after the furthest read one (by number, else by date), else the first gap.
  const nextIn = (group: Row[]) => {
    const numbered = group.map((w) => w.status === "read" && w.position != null).lastIndexOf(true);
    const at = numbered >= 0 ? numbered : group.indexOf(latestRead(group)!);
    return group.slice(at + 1).find(isReadable) ?? group.find(isReadable);
  };
  const mains = works.filter(isMain);
  const lastReadWorkId = latestRead(works)?.workId ?? null;
  const readUpToWorkId = mains.filter((w) => w.status === "read" && w.position != null).at(-1)?.workId ?? lastReadWorkId;
  const nextUnreadWorkId = nextIn(mains)?.workId ?? null;

  const others = (["spinoff", "stories", "other"] as const).map((kind) => ({ kind, group: works.filter((w) => w.kind === kind) }));
  let alsoNext: { workId: number; kind: SeriesKind } | null = null;
  if (nextUnreadWorkId == null) {
    for (const { kind, group } of others) {
      const hit = nextIn(group);
      if (hit) { alsoNext = { workId: hit.workId, kind }; break; }
    }
  }
  const waitingWorkId = [mains, ...others.map((o) => o.group)].flat().find((w) => isUnread(w) && isWaiting(w))?.workId ?? null;

  return {
    seriesName: meta?.name ?? "(unknown)",
    mediaType: meta?.mediaType ?? "book",
    works,
    /** The latest read by date, in any group. */
    lastReadWorkId,
    /** The furthest numbered main book read; the latest read when there is none. */
    readUpToWorkId,
    nextUnreadWorkId,
    alsoNext,
    /** The first unread book that isn't out yet. */
    waitingWorkId,
  };
}

export function pendingUndoForTarget(db: Db, targetSeriesId: number): string | null {
  const [snap] = db.select().from(seriesMergeUndo).where(eq(seriesMergeUndo.targetSeriesId, targetSeriesId)).all();
  return snap?.sourceName ?? null;
}

export function undoLastMerge(db: Db): number {
  return db.transaction(() => {
    const [snap] = db.select().from(seriesMergeUndo).all();
    if (!snap) throw new Error("nothing to undo");
    const [target] = db.select().from(series).where(eq(series.id, snap.targetSeriesId)).all();
    if (!target) throw new Error("target series has since changed, can't undo");

    const [newSource] = db.insert(series).values({
      name: snap.sourceName,
      mediaType: snap.sourceMediaType as "book" | "movie" | "tv" | "podcast",
    }).returning().all();

    const movedWorks = JSON.parse(snap.movedWorkIds) as { workId: number; position: number | null; kind?: SeriesKind | null; wasOnTargetBefore: boolean }[];
    // A moved work may since have been deleted, or merged away (mergeWorks deletes its source), and
    // re-linking it would fail the foreign key and roll back the whole undo.
    const movedIds = movedWorks.map((m) => m.workId);
    const stillThere = new Set(movedIds.length
      ? db.select({ id: work.id }).from(work).where(inArray(work.id, movedIds)).all().map((r) => r.id)
      : []);
    for (const { workId, position, kind, wasOnTargetBefore } of movedWorks) {
      if (!stillThere.has(workId)) continue;
      if (!wasOnTargetBefore) {
        db.delete(seriesWork)
          .where(and(eq(seriesWork.seriesId, snap.targetSeriesId), eq(seriesWork.workId, workId))).run();
      }
      db.insert(seriesWork).values({ seriesId: newSource.id, workId, position, kind: kind ?? null }).run();
    }

    if (snap.repointedFollowId !== null) {
      db.update(follow).set({ targetId: newSource.id }).where(eq(follow.id, snap.repointedFollowId)).run();
    } else if (snap.deletedFollowStatus !== null) {
      const [newFollow] = db.insert(follow).values({
        targetType: "series",
        targetId: newSource.id,
        status: snap.deletedFollowStatus as "active" | "archived",
        lastCheckedAt: snap.deletedFollowLastCheckedAt,
      }).returning().all();
      const releaseIds = JSON.parse(snap.movedReleaseIds ?? "[]") as number[];
      if (releaseIds.length) {
        db.update(release).set({ followId: newFollow.id }).where(inArray(release.id, releaseIds)).run();
      }
    }

    db.delete(seriesMergeUndo).where(eq(seriesMergeUndo.id, snap.id)).run();
    return newSource.id;
  });
}

export function listAllSeries(
  db: Db,
  opts: {
    q?: string;
    followStatus?: "active" | "archived" | "none";
    sort?: "name" | "mediaType" | "workCount" | "followStatus";
    dir?: "asc" | "desc";
  } = {},
) {
  const params: unknown[] = [];
  let qFilter = "";
  if (opts.q?.trim()) {
    qFilter = `AND s.name LIKE ? ESCAPE '\\'`;
    params.push(likeContains(opts.q.trim()));
  }
  let followFilter = "";
  if (opts.followStatus === "none") {
    followFilter = "AND f.id IS NULL";
  } else if (opts.followStatus) {
    followFilter = "AND f.status = ?";
    params.push(opts.followStatus);
  }
  const sortCol = {
    name: "s.name COLLATE NOCASE",
    mediaType: "s.media_type",
    workCount: "workCount",
    followStatus: FOLLOW_STATUS_RANK,
  }[opts.sort ?? "name"] ?? "s.name COLLATE NOCASE";
  const dir = opts.dir === "desc" ? "DESC" : "ASC";
  return db.$client.prepare(
    `SELECT s.id, s.name, s.media_type mediaType, count(sw.work_id) workCount, f.status followStatus,
            ${UNFINISHED_COUNT} unreadCount, ${MAIN_UNFINISHED_COUNT} mainUnreadCount
     FROM series s
     LEFT JOIN series_work sw ON sw.series_id = s.id
     LEFT JOIN library_entry le ON le.work_id = sw.work_id
     LEFT JOIN follow f ON f.target_type = 'series' AND f.target_id = s.id
     WHERE 1=1 ${qFilter} ${followFilter}
     GROUP BY s.id
     ORDER BY ${sortCol} ${dir}, s.name COLLATE NOCASE`,
  ).all(...params) as {
    id: number; name: string; mediaType: string; workCount: number;
    followStatus: string | null; unreadCount: number; mainUnreadCount: number;
  }[];
}

export function mergeDuplicateSeries(db: Db): number {
  const groups = new Map<string, { id: number; name: string }[]>();
  for (const s of db.select().from(series).all()) {
    const key = `${normalizeSeriesName(s.name)}|${s.mediaType}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  let merged = 0;
  for (const group of groups.values()) {
    const [target, ...rest] = [...group].sort((a, b) => a.id - b.id);
    const longest = group.reduce((a, b) => (b.name.length > a.name.length ? b : a));
    for (const s of rest) {
      mergeSeries(db, target.id, s.id);
      merged++;
    }
    if (longest.name !== target.name) {
      db.update(series).set({ name: longest.name }).where(eq(series.id, target.id)).run();
    }
  }
  return merged;
}

export function createSeries(
  db: Db,
  { name, mediaType }: { name: string; mediaType: "book" | "movie" | "tv" | "podcast" },
): { seriesId: number; created: boolean } {
  const wanted = normalizeSeriesName(name);
  const match = db.select().from(series).all()
    .find((s) => s.mediaType === mediaType && normalizeSeriesName(s.name) === wanted);
  if (match) return { seriesId: match.id, created: false };
  const [s] = db.insert(series).values({ name, mediaType }).returning().all();
  return { seriesId: s.id, created: true };
}

// Matches on author OR title, for the same reason as worksNotInSeries above: works with no
// creator row must stay reachable.
export function worksMatchingSearch(
  db: Db,
  q: string,
  mediaType: string,
): { id: number; title: string; firstPublicationYear: number | null; authorName: string | null }[] {
  const term = q.trim();
  if (!term) return [];
  const like = likeContains(term);
  return db.$client.prepare(
    `SELECT w.id, w.title, w.first_publication_year firstPublicationYear,
            MIN(CASE WHEN c.name LIKE ? ESCAPE '\\' THEN c.name END) matchedAuthor,
            MIN(c.name) anyAuthor
     FROM work w
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id
     WHERE w.media_type = ?
     GROUP BY w.id
     HAVING w.title LIKE ? ESCAPE '\\' OR matchedAuthor IS NOT NULL
     ORDER BY w.first_publication_year IS NULL, w.first_publication_year, w.title COLLATE NOCASE`,
  ).all(like, mediaType, like).map((r) => {
    const row = r as { id: number; title: string; firstPublicationYear: number | null; matchedAuthor: string | null; anyAuthor: string | null };
    return {
      id: row.id,
      title: row.title,
      firstPublicationYear: row.firstPublicationYear,
      authorName: row.matchedAuthor ?? row.anyAuthor,
    };
  });
}
