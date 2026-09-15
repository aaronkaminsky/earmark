import type { Db } from "../db/client.server";
import { and, eq, ne } from "drizzle-orm";
import { creator, externalId, follow, followSuppression, release, workCreator } from "../db/schema";

// SQLite LIKE treats % and _ as wildcards, so an unescaped user term like "%" matches
// every row. Pair with `LIKE ? ESCAPE '\'`. Mirrors likeContains in series.server.ts.
function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

export function listAllCreators(
  db: Db,
  opts: { q?: string; works?: "any" | "none"; sort?: "name" | "workCount"; dir?: "asc" | "desc" } = {},
): { id: number; name: string; workCount: number }[] {
  const params: unknown[] = [];
  let qFilter = "";
  if (opts.q?.trim()) {
    qFilter = `AND c.name LIKE ? ESCAPE '\\'`;
    params.push(likeContains(opts.q.trim()));
  }
  const havingNone = opts.works === "none" ? "HAVING workCount = 0" : "";
  const sortCol = opts.sort === "workCount" ? "workCount" : "c.name COLLATE NOCASE";
  const dir = opts.dir === "desc" ? "DESC" : "ASC";
  return db.$client.prepare(
    `SELECT c.id, c.name, count(DISTINCT wc.work_id) workCount
     FROM creator c
     LEFT JOIN work_creator wc ON wc.creator_id = c.id
     WHERE 1=1 ${qFilter}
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

export function renameCreator(db: Db, id: number, name: string): void {
  const next = name.trim().replace(/\s+/g, " ");
  if (!next) throw new Error("a creator needs a name");
  const [row] = db.select().from(creator).where(eq(creator.id, id)).all();
  if (!row) throw new Error("creator not found");
  const collision = db.select().from(creator).where(ne(creator.id, id)).all()
    .find((c) => sameName(c.name, next));
  if (collision) {
    throw new Error(
      `another creator already uses the name "${collision.name}" (id ${collision.id}); renaming will not combine them`,
    );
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
