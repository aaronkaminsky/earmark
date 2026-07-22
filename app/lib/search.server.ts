import type { Db } from "../db/client.server";

export type LibraryRow = {
  workId: number; title: string; authors: string[]; seriesName: string | null;
  seriesId: number | null; mediaType: string; status: string; rating: number | null; updatedAt: string;
  coverUrl: string | null;
};

type RawLibraryRow = Omit<LibraryRow, "authors"> & { authors: string; authorsSort: string | null };

function ftsQuery(q: string): string {
  return q.split(/\s+/).filter(Boolean).map((t) => `"${t.replace(/"/g, "")}"`).join(" ");
}

export function searchLibrary(
  db: Db,
  opts: { q?: string; status?: string; mediaType?: string; sort?: "title" | "author" | "series" | "updated"; dir?: "asc" | "desc" },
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

  const sortCol = {
    title: "w.title COLLATE NOCASE",
    author: "authorsSort COLLATE NOCASE",
    series: "seriesName COLLATE NOCASE",
    updated: "le.updated_at",
  }[opts.sort ?? "updated"] ?? "le.updated_at";
  const dir = opts.dir === "asc" ? "ASC" : opts.dir === "desc" ? "DESC" : opts.sort ? "ASC" : "DESC";

  const rows = db.$client.prepare(
    `SELECT w.id workId, w.title, w.media_type mediaType, le.status, le.rating, le.updated_at updatedAt,
            COALESCE(json_group_array(DISTINCT c.name) FILTER (WHERE c.name IS NOT NULL), '[]') authors,
            MIN(c.name) authorsSort,
            MIN(s.name) seriesName, MIN(s.id) seriesId,
            (SELECT e2.cover_url FROM edition e2 WHERE e2.work_id = w.id AND e2.cover_url IS NOT NULL
             ORDER BY e2.id LIMIT 1) coverUrl
     FROM library_entry le
     JOIN work w ON w.id = le.work_id
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id
     LEFT JOIN series_work sw ON sw.work_id = w.id
     LEFT JOIN series s ON s.id = sw.series_id
     WHERE 1=1 ${idFilter} ${statusFilter} ${typeFilter}
     GROUP BY w.id
     ORDER BY ${sortCol} ${dir}`,
  ).all(...params) as RawLibraryRow[];

  return rows.map(({ authorsSort: _authorsSort, ...row }) => ({ ...row, authors: JSON.parse(row.authors) as string[] }));
}
