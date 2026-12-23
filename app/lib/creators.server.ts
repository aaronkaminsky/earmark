import type { Db } from "../db/client.server";
import { and, eq, ne } from "drizzle-orm";
import { creator, externalId, follow, followSuppression, release, work, workCreator } from "../db/schema";
import type { WorkCreatorRole } from "./roles";

// SQLite LIKE treats % and _ as wildcards, so an unescaped user term like "%" matches
// every row. Pair with `LIKE ? ESCAPE '\'`. Mirrors likeContains in series.server.ts.
function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

export function listAllCreators(
  db: Db,
  opts: { q?: string; works?: "any" | "none"; sort?: "name" | "workCount"; dir?: "asc" | "desc"; follow?: "active" | "archived" } = {},
): { id: number; name: string; workCount: number }[] {
  const params: unknown[] = [];
  let qFilter = "";
  if (opts.q?.trim()) {
    qFilter = `AND c.name LIKE ? ESCAPE '\\'`;
    params.push(likeContains(opts.q.trim()));
  }
  let followFilter = "";
  if (opts.follow === "active" || opts.follow === "archived") {
    followFilter = `AND EXISTS (SELECT 1 FROM follow f WHERE f.target_type = 'creator' AND f.target_id = c.id AND f.status = ?)`;
    params.push(opts.follow);
  }
  const havingNone = opts.works === "none" ? "HAVING workCount = 0" : "";
  const sortCol = opts.sort === "workCount" ? "workCount" : "c.name COLLATE NOCASE";
  const dir = opts.dir === "desc" ? "DESC" : "ASC";
  return db.$client.prepare(
    `SELECT c.id, c.name, count(DISTINCT wc.work_id) workCount
     FROM creator c
     LEFT JOIN work_creator wc ON wc.creator_id = c.id
     WHERE 1=1 ${qFilter} ${followFilter}
     GROUP BY c.id
     ${havingNone}
     ORDER BY ${sortCol} ${dir}, c.name COLLATE NOCASE`,
  ).all(...params) as { id: number; name: string; workCount: number }[];
}

/**
 * How two creator names are compared for "is this the same person": trimmed, internal
 * whitespace collapsed, case-insensitive. Deliberately NOT normalizeSeriesName, which also
 * strips punctuation and a leading article — punctuation matters in names, and stripping it
 * would relate "Romita, John" to "John Romita" only by accident.
 */
function sameName(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase().normalize("NFC");
  return norm(a) === norm(b);
}

export type CreatorWork = {
  workId: number; title: string; mediaType: string; role: string; seriesNames: string | null;
};

export function creatorDetail(
  db: Db, id: number,
): { id: number; name: string; works: CreatorWork[] } | null {
  const [row] = db.select().from(creator).where(eq(creator.id, id)).all();
  if (!row) return null;
  const works = db.$client.prepare(
    `SELECT w.id workId, w.title, w.media_type mediaType, wc.role,
            (SELECT group_concat(s.name, ' · ')
             FROM series_work sw JOIN series s ON s.id = sw.series_id
             WHERE sw.work_id = w.id) seriesNames
     FROM work_creator wc
     JOIN work w ON w.id = wc.work_id
     WHERE wc.creator_id = ?
     ORDER BY seriesNames IS NULL, seriesNames COLLATE NOCASE, w.title COLLATE NOCASE`,
  ).all(id) as CreatorWork[];
  return { id: row.id, name: row.name, works };
}

/** The name belongs to another creator. Carries which, so the page can link to them. */
export class CreatorNameTakenError extends Error {
  constructor(readonly taken: { id: number; name: string }) {
    super(`another creator already uses the name "${taken.name}" (id ${taken.id}); renaming will not combine them`);
    this.name = "CreatorNameTakenError";
  }
}

export function renameCreator(db: Db, id: number, name: string): void {
  const next = name.trim().replace(/\s+/g, " ");
  if (!next) throw new Error("a creator needs a name");
  const [row] = db.select().from(creator).where(eq(creator.id, id)).all();
  if (!row) throw new Error("creator not found");
  const collision = db.select().from(creator).where(ne(creator.id, id)).all()
    .find((c) => sameName(c.name, next));
  if (collision) {
    throw new CreatorNameTakenError({ id: collision.id, name: collision.name });
  }
  db.update(creator).set({ name: next, updatedAt: new Date().toISOString() })
    .where(eq(creator.id, id)).run();
}

export function deleteCreator(db: Db, id: number): void {
  db.transaction(() => {
    const [row] = db.select().from(creator).where(eq(creator.id, id)).all();
    if (!row) throw new Error("creator not found");
    const links = db.select().from(workCreator).where(eq(workCreator.creatorId, id)).all();
    if (links.length) throw new Error("this creator still has works");
    db.delete(externalId)
      .where(and(eq(externalId.entityType, "creator"), eq(externalId.entityId, id))).run();
    const [f] = db.select().from(follow)
      .where(and(eq(follow.targetType, "creator"), eq(follow.targetId, id))).all();
    if (f) {
      db.delete(release).where(eq(release.followId, f.id)).run();
      db.delete(follow).where(eq(follow.id, f.id)).run();
    }
    db.delete(followSuppression)
      .where(and(eq(followSuppression.targetType, "creator"), eq(followSuppression.targetId, id))).run();
    db.delete(creator).where(eq(creator.id, id)).run();
  });
}

const CREATOR_PICKER_LIMIT = 50;

/**
 * Creators not yet credited on this work, for the work page's add picker. Capped, unlike
 * `seriesNotContainingWork`, which returns everything when `q` is empty — tolerable at 98
 * series, not at 682 creators. Ordered by work count so the people you actually read come
 * first; `truncated` lets the UI say the list was cut.
 */
export function creatorsNotOnWork(
  db: Db, workId: number, q?: string,
): { rows: { id: number; name: string; workCount: number }[]; truncated: boolean } {
  const params: unknown[] = [workId];
  let nameFilter = "";
  if (q?.trim()) {
    nameFilter = `AND c.name LIKE ? ESCAPE '\\'`;
    params.push(likeContains(q.trim()));
  }
  const rows = db.$client.prepare(
    `SELECT c.id, c.name, count(DISTINCT wc.work_id) workCount
     FROM creator c
     LEFT JOIN work_creator wc ON wc.creator_id = c.id
     WHERE NOT EXISTS (
       SELECT 1 FROM work_creator x WHERE x.creator_id = c.id AND x.work_id = ?
     ) ${nameFilter}
     GROUP BY c.id
     ORDER BY workCount DESC, c.name COLLATE NOCASE
     LIMIT ?`,
  ).all(...params, CREATOR_PICKER_LIMIT + 1) as { id: number; name: string; workCount: number }[];
  return { rows: rows.slice(0, CREATOR_PICKER_LIMIT), truncated: rows.length > CREATOR_PICKER_LIMIT };
}

/**
 * Candidates for merging INTO the creator whose page this is — every creator but that one.
 * Capped like `creatorsNotOnWork` and for the same reason: 682 creators is not a usable
 * <select>. Ordered by work count so the rows most likely to be a real duplicate of a
 * prolific author come first.
 */
export function creatorsOtherThan(
  db: Db, creatorId: number, q?: string,
): { rows: { id: number; name: string; workCount: number }[]; truncated: boolean } {
  const params: unknown[] = [creatorId];
  let nameFilter = "";
  if (q?.trim()) {
    nameFilter = `AND c.name LIKE ? ESCAPE '\\'`;
    params.push(likeContains(q.trim()));
  }
  const rows = db.$client.prepare(
    `SELECT c.id, c.name, count(DISTINCT wc.work_id) workCount
     FROM creator c
     LEFT JOIN work_creator wc ON wc.creator_id = c.id
     WHERE c.id != ? ${nameFilter}
     GROUP BY c.id
     ORDER BY workCount DESC, c.name COLLATE NOCASE
     LIMIT ?`,
  ).all(...params, CREATOR_PICKER_LIMIT + 1) as { id: number; name: string; workCount: number }[];
  return { rows: rows.slice(0, CREATOR_PICKER_LIMIT), truncated: rows.length > CREATOR_PICKER_LIMIT };
}

/**
 * Find-or-create by `sameName`, then link. One field serves both "attach the existing Mike
 * Mignola" and "create this person". Idempotent: the link's primary key is
 * (work_id, creator_id, role), so re-adding the same credit is a no-op.
 */
export function addCreatorToWork(
  db: Db, workId: number, name: string, role: WorkCreatorRole,
): number {
  const next = name.trim().replace(/\s+/g, " ");
  if (!next) throw new Error("a creator needs a name");
  const [w] = db.select().from(work).where(eq(work.id, workId)).all();
  if (!w) throw new Error("work not found");
  return db.transaction(() => {
    const existing = db.select().from(creator).all().find((c) => sameName(c.name, next));
    const creatorId = existing
      ? existing.id
      : db.insert(creator).values({ name: next }).returning().all()[0].id;
    db.insert(workCreator).values({ workId, creatorId, role }).onConflictDoNothing().run();
    return creatorId;
  });
}

function creditExists(db: Db, workId: number, creatorId: number, role: string): boolean {
  return db.select().from(workCreator).all()
    .some((l) => l.workId === workId && l.creatorId === creatorId && l.role === role);
}

export function removeCreatorFromWork(
  db: Db, workId: number, creatorId: number, role: string,
): void {
  if (!creditExists(db, workId, creatorId, role)) throw new Error("credit not found");
  db.delete(workCreator).where(and(
    eq(workCreator.workId, workId),
    eq(workCreator.creatorId, creatorId),
    eq(workCreator.role, role),
  )).run();
}

/**
 * `role` is part of the primary key, so changing one is delete-plus-insert. If the creator
 * already holds `toRole` on this work the two credits collapse into one — `onConflictDoNothing`
 * keeps the existing row and the old one is deleted either way.
 */
export function setWorkCreatorRole(
  db: Db, workId: number, creatorId: number, fromRole: string, toRole: WorkCreatorRole,
): void {
  if (!creditExists(db, workId, creatorId, fromRole)) throw new Error("credit not found");
  if (fromRole === toRole) return;
  db.transaction(() => {
    db.insert(workCreator).values({ workId, creatorId, role: toRole }).onConflictDoNothing().run();
    db.delete(workCreator).where(and(
      eq(workCreator.workId, workId),
      eq(workCreator.creatorId, creatorId),
      eq(workCreator.role, fromRole),
    )).run();
  });
}

/**
 * Fold `sourceId` into `targetId`: the source's credits and identity rows move across, then
 * the source creator row is deleted. Irreversible by design — there is no undo, matching
 * `mergeWorks` — so the UI shows the work count being moved before the user commits.
 *
 * Every table keyed by a creator id must be repointed before the delete, or its rows are
 * stranded on an id that no longer exists: work_creator, external_id, follow,
 * follow_suppression. When a fifth appears, it belongs in this function.
 */
export function mergeCreators(db: Db, targetId: number, sourceId: number): void {
  if (targetId === sourceId) return;
  const [target] = db.select().from(creator).where(eq(creator.id, targetId)).all();
  const [source] = db.select().from(creator).where(eq(creator.id, sourceId)).all();
  if (!target || !source) throw new Error("creator not found");

  db.transaction(() => {
    // 1-2. Repoint the source's credits one row at a time. A bulk UPDATE would hit the
    // (work_id, creator_id, role) primary key whenever both creators hold the same role on
    // the same work — which is the Craig Thompson case this merge exists to fix. Same
    // per-row shape as mergeSeries' release repoint, for the same reason.
    const targetKeys = new Set(
      db.select().from(workCreator).where(eq(workCreator.creatorId, targetId)).all()
        .map((l) => `${l.workId}|${l.role}`),
    );
    for (const link of db.select().from(workCreator).where(eq(workCreator.creatorId, sourceId)).all()) {
      if (targetKeys.has(`${link.workId}|${link.role}`)) {
        db.delete(workCreator).where(and(
          eq(workCreator.workId, link.workId),
          eq(workCreator.creatorId, sourceId),
          eq(workCreator.role, link.role),
        )).run();
      } else {
        db.update(workCreator).set({ creatorId: targetId }).where(and(
          eq(workCreator.workId, link.workId),
          eq(workCreator.creatorId, sourceId),
          eq(workCreator.role, link.role),
        )).run();
        targetKeys.add(`${link.workId}|${link.role}`);
      }
    }

    // 3. external_id. None exist today; one statement.
    db.update(externalId).set({ entityId: targetId })
      .where(and(eq(externalId.entityType, "creator"), eq(externalId.entityId, sourceId))).run();

    // 4-5. follow and follow_suppression both carry unique(targetType, targetId), so if the
    // target already has one the source's row is dropped rather than repointed into a
    // collision. The target's row is the one that survives — it belongs to the creator the
    // user is keeping.
    const [targetFollow] = db.select().from(follow)
      .where(and(eq(follow.targetType, "creator"), eq(follow.targetId, targetId))).all();
    if (targetFollow) {
      const [sourceFollow] = db.select().from(follow)
        .where(and(eq(follow.targetType, "creator"), eq(follow.targetId, sourceId))).all();
      if (sourceFollow) {
        // release.followId has no ON DELETE clause and foreign_keys is ON, so the source
        // follow can't just be deleted out from under its releases. Repoint them onto the
        // target's follow row instead, per-row like the work_creator loop above: release_match
        // is unique on (followId, matchKey), so a row the target already holds for the same
        // book — even one that arrived through a different provider — is dropped rather than
        // repointed into a collision.
        const targetKeys = new Set(
          db.select({ matchKey: release.matchKey }).from(release)
            .where(eq(release.followId, targetFollow.id)).all()
            .map((r) => r.matchKey),
        );
        for (const r of db.select().from(release).where(eq(release.followId, sourceFollow.id)).all()) {
          if (targetKeys.has(r.matchKey)) {
            db.delete(release).where(eq(release.id, r.id)).run();
          } else {
            db.update(release).set({ followId: targetFollow.id }).where(eq(release.id, r.id)).run();
          }
        }
      }
      db.delete(follow).where(and(eq(follow.targetType, "creator"), eq(follow.targetId, sourceId))).run();
    } else {
      db.update(follow).set({ targetId })
        .where(and(eq(follow.targetType, "creator"), eq(follow.targetId, sourceId))).run();
    }

    const [targetSuppression] = db.select().from(followSuppression)
      .where(and(eq(followSuppression.targetType, "creator"), eq(followSuppression.targetId, targetId))).all();
    if (targetSuppression) {
      db.delete(followSuppression)
        .where(and(eq(followSuppression.targetType, "creator"), eq(followSuppression.targetId, sourceId))).run();
    } else {
      db.update(followSuppression).set({ targetId })
        .where(and(eq(followSuppression.targetType, "creator"), eq(followSuppression.targetId, sourceId))).run();
    }

    // 6. The creator row. FTS cleans up via the creator_fts_ad trigger.
    db.delete(creator).where(eq(creator.id, sourceId)).run();
  });
}
