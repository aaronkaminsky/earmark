import type { Route } from "./+types/_app.export";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";

type ExportRow = {
  title: string; authors: string; series: string | null; seriesPosition: number | null;
  mediaType: string; status: string; rating: number | null; notes: string | null; isbn13: string | null;
  workId: number;
};

function rows(db: ReturnType<typeof getDb>): ExportRow[] {
  return db.$client.prepare(
    `SELECT w.id workId, w.title, COALESCE(group_concat(DISTINCT c.name), '') authors,
            MIN(s.name) series, MIN(sw.position) seriesPosition, w.media_type mediaType,
            le.status, le.rating, le.notes, MIN(e.isbn_13) isbn13
     FROM library_entry le
     JOIN work w ON w.id = le.work_id
     LEFT JOIN work_creator wc ON wc.work_id = w.id
     LEFT JOIN creator c ON c.id = wc.creator_id
     LEFT JOIN series_work sw ON sw.work_id = w.id
     LEFT JOIN series s ON s.id = sw.series_id
     LEFT JOIN edition e ON e.work_id = w.id
     GROUP BY w.id ORDER BY w.title COLLATE NOCASE`,
  ).all() as ExportRow[];
}

function csvField(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const url = new URL(request.url);
  const data = rows(db);

  if (url.searchParams.get("format") === "csv") {
    const header = "title,authors,series,series_position,media_type,status,rating,notes,isbn13";
    const lines = data.map((r) =>
      [r.title, r.authors, r.series, r.seriesPosition, r.mediaType, r.status, r.rating, r.notes, r.isbn13]
        .map(csvField).join(","),
    );
    return new Response([header, ...lines].join("\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="library.csv"',
      },
    });
  }

  const events = db.$client.prepare(
    "SELECT work_id workId, source, occurred_at occurredAt FROM consumption_event",
  ).all() as { workId: number; source: string; occurredAt: string | null }[];
  const byWork = new Map<number, { source: string; occurredAt: string | null }[]>();
  for (const e of events) {
    byWork.set(e.workId, [...(byWork.get(e.workId) ?? []), { source: e.source, occurredAt: e.occurredAt }]);
  }
  const json = data.map(({ workId, ...r }) => ({ ...r, events: byWork.get(workId) ?? [] }));
  return new Response(JSON.stringify(json, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="library.json"',
    },
  });
}
