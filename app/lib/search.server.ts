import type { Priority } from "./priority";
import type { Db } from "../db/client.server";
import { coverSql } from "./covers.server";

export type LibraryRow = {
  workId: number; title: string; authors: string[]; seriesName: string | null;
  seriesId: number | null; mediaType: string; status: string; rating: number | null; updatedAt: string;
  coverUrl: string | null; priority: Priority | null;
};

type RawLibraryRow = Omit<LibraryRow, "authors"> & { authors: string; authorsSort: string | null };

function ftsQuery(q: string): string {
  const terms = q.split(/\s+/).filter(Boolean).map((t) => `"${t.replace(/"/g, "")}"`);
  return `content : (${terms.join(" ")})`;
}

export function searchLibrary(
  db: Db,
  opts: { q?: string; status?: string; mediaType?: string; priority?: string; sort?: "title" | "author" | "series" | "updated"; dir?: "asc" | "desc" },
): LibraryRow[] {
  const params: unknown[] = [];
  let idFilter = "";

  if (opts.q?.trim()) {
    const match = ftsQuery(opts.q);
    idFilter = `AND w.id IN (
      SELECT entity_id FROM search_index WHERE search_index MATCH ? AND entity_type='work'
      UNION SELECT wc2.work_id FROM search_index JOIN work_creator wc2 ON wc2.creator_id = search_index.entity_id
        WHERE search_index MATCH ? AND entity_type='creator'
      UNION SELECT sw2.work_id FROM search_index JOIN series_work sw2 ON sw2.series_id = search_index.entity_id
        WHERE search_index MATCH ? AND entity_type='series'
      UNION SELECT le2.work_id FROM search_index JOIN library_entry le2 ON le2.id = search_index.entity_id
        WHERE search_index MATCH ? AND entity_type='library_entry'
    )`;
    params.push(match, match, match, match);
  }

  let statusFilter = "";
  if (opts.status) { statusFilter = "AND le.status = ?"; params.push(opts.status); }
  let typeFilter = "";
  if (opts.mediaType) { typeFilter = "AND w.media_type = ?"; params.push(opts.mediaType); }
  // "none" finds books with no priority; any other value matches exactly.
  let priorityFilter = "";
  if (opts.priority === "none") priorityFilter = "AND le.priority IS NULL";
  else if (opts.priority) { priorityFilter = "AND le.priority = ?"; params.push(opts.priority); }

  const sortCol = {
    title: "w.title COLLATE NOCASE",
    author: "authorsSort COLLATE NOCASE",
    series: "seriesName COLLATE NOCASE",
    updated: "le.updated_at",
  }[opts.sort ?? "updated"] ?? "le.updated_at";
  const dir = opts.dir === "asc" ? "ASC" : opts.dir === "desc" ? "DESC" : opts.sort ? "ASC" : "DESC";

  const rows = db.$client.prepare(
    `SELECT w.id workId, w.title, w.media_type mediaType, le.status, le.rating, le.priority, le.updated_at updatedAt,
            COALESCE(json_group_array(DISTINCT c.name) FILTER (WHERE c.name IS NOT NULL), '[]') authors,
            MIN(c.name) authorsSort,
            MIN(s.name) seriesName, MIN(s.id) seriesId,
            ${coverSql("w")} coverUrl
     FROM library_entry le
     JOIN work w ON w.id = le.work_id
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id
     LEFT JOIN series_work sw ON sw.work_id = w.id
     LEFT JOIN series s ON s.id = sw.series_id
     WHERE 1=1 ${idFilter} ${statusFilter} ${typeFilter} ${priorityFilter}
     GROUP BY w.id
     ORDER BY ${sortCol} ${dir}`,
  ).all(...params) as RawLibraryRow[];

  return rows.map(({ authorsSort: _authorsSort, ...row }) => ({ ...row, authors: JSON.parse(row.authors) as string[] }));
}

export type QuickResults = {
  works: { id: number; title: string; authors: string }[];
  series: { id: number; name: string }[];
  creators: { id: number; name: string }[];
};

function quickMatch(q: string): string | null {
  const tokens = q.replace(/"/g, "").replace(/[^\p{L}\p{N}']+/gu, " ").split(/\s+/).filter(Boolean);
  if (tokens.join("").replace(/[^\p{L}\p{N}]/gu, "").length < 2) return null;
  return `content : (${tokens.map((t) => `"${t}"*`).join(" ")})`;
}

/** How many of each kind the palette shows. */
export const QUICK_LIMIT = 6;

export function quickSearch(db: Db, q: string, limit = QUICK_LIMIT): QuickResults {
  const match = quickMatch(q);
  if (!match) return { works: [], series: [], creators: [] };
  const works = db.$client.prepare(
    `SELECT w.id id, w.title title,
            COALESCE((SELECT group_concat(name, ', ') FROM (
              SELECT c.name name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id
              WHERE wc.work_id = w.id ORDER BY c.name)), '') authors
     FROM search_index JOIN work w ON w.id = search_index.entity_id
     WHERE search_index MATCH ? AND entity_type = 'work'
     ORDER BY bm25(search_index), w.title COLLATE NOCASE LIMIT ?`,
  ).all(match, limit) as QuickResults["works"];
  const series = db.$client.prepare(
    `SELECT s.id id, s.name name FROM search_index JOIN series s ON s.id = search_index.entity_id
     WHERE search_index MATCH ? AND entity_type = 'series'
     ORDER BY bm25(search_index), s.name COLLATE NOCASE LIMIT ?`,
  ).all(match, limit) as QuickResults["series"];
  const creators = db.$client.prepare(
    `SELECT c.id id, c.name name FROM search_index JOIN creator c ON c.id = search_index.entity_id
     WHERE search_index MATCH ? AND entity_type = 'creator'
     ORDER BY bm25(search_index), c.name COLLATE NOCASE LIMIT ?`,
  ).all(match, limit) as QuickResults["creators"];
  return { works, series, creators };
}
