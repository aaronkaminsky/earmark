import type { Db } from "../db/client.server";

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
    `SELECT c.id, c.name, count(wc.work_id) workCount
     FROM creator c
     LEFT JOIN work_creator wc ON wc.creator_id = c.id
     WHERE 1=1 ${qFilter}
     GROUP BY c.id
     ${havingNone}
     ORDER BY ${sortCol} ${dir}, c.name COLLATE NOCASE`,
  ).all(...params) as { id: number; name: string; workCount: number }[];
}
