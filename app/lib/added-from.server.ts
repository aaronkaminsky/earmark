import type { Db } from "../db/client.server";
import { SERVICE_KEYS, SERVICES, type Service } from "./history";
import { matchKey } from "./normalize";

/**
 * When a book was added and, where the library can tell, from where: the earliest import batch
 * (the library import or a photo scan), else the earliest added release whose key matches it (a
 * follow's new release, or an Add from a series' Hardcover list), else "by hand" for a book with no
 * outside link at all. Not stored: worked out from what the library already holds.
 */
export function addedFrom(db: Db, workId: number): { at: string | null; from: string | null } {
  const w = db.$client.prepare(
    `SELECT w.title, w.created_at workCreated, le.created_at entryCreated
     FROM work w LEFT JOIN library_entry le ON le.work_id = w.id WHERE w.id = ?`,
  ).get(workId) as { title: string; workCreated: string; entryCreated: string | null } | undefined;
  if (!w) return { at: null, from: null };
  const at = (w.entryCreated ?? w.workCreated).slice(0, 10);

  const sources: { at: string; from: string }[] = [];
  const imp = db.$client.prepare(
    `SELECT b.source, i.created_at at FROM import_item i JOIN import_batch b ON b.id = i.batch_id
     WHERE i.work_id = ? AND b.source NOT IN (SELECT value FROM json_each(?)) ORDER BY i.created_at LIMIT 1`,
  ).get(workId, JSON.stringify(SERVICE_KEYS)) as { source: string; at: string } | undefined;
  if (imp) sources.push({ at: imp.at, from: imp.source === "photo" ? "from a photo scan" : "from the library import" });
  // Marked on the viewing itself: a date added to something already here says nothing about where that came from.
  const viewing = db.$client.prepare(
    "SELECT source, created_at at FROM consumption_event WHERE work_id = ? AND source IN (SELECT value FROM json_each(?)) AND json_extract(raw_data, '$.added') = 1 LIMIT 1",
  ).get(workId, JSON.stringify(SERVICE_KEYS)) as { source: Service; at: string } | undefined;
  if (viewing) sources.push({ at: viewing.at, from: `from ${SERVICES[viewing.source].name} history` });
  // A release's key uses whichever author its source listed first, so try every author of the book.
  const authors = (db.$client.prepare(
    "SELECT c.name FROM work_creator wc JOIN creator c ON c.id = wc.creator_id WHERE wc.work_id = ?",
  ).all(workId) as { name: string }[]).map((a) => a.name);
  const keys = authors.length ? authors.map((a) => matchKey(w.title, a)) : [matchKey(w.title, undefined)];
  const rel = db.$client.prepare(
    `SELECT r.updated_at at, COALESCE(s.name, c.name) name FROM release r
     JOIN follow f ON f.id = r.follow_id
     LEFT JOIN series s ON f.target_type = 'series' AND s.id = f.target_id
     LEFT JOIN creator c ON f.target_type = 'creator' AND c.id = f.target_id
     WHERE r.state = 'added' AND r.match_key IN (SELECT value FROM json_each(?)) ORDER BY r.updated_at LIMIT 1`,
  ).get(JSON.stringify(keys)) as { at: string; name: string | null } | undefined;
  if (rel?.name) sources.push({ at: rel.at, from: `from following ${rel.name}` });
  if (sources.length) {
    // Two timestamp formats live here ("YYYY-MM-DD HH:MM:SS" and ISO); compare them normalized.
    const norm = (t: string) => t.replace("T", " ").slice(0, 19);
    return { at, from: sources.sort((a, b) => norm(a.at).localeCompare(norm(b.at)))[0].from };
  }
  const linked = db.$client.prepare("SELECT 1 FROM external_id WHERE entity_type = 'work' AND entity_id = ? LIMIT 1").get(workId);
  return { at, from: linked ? null : "by hand" };
}
