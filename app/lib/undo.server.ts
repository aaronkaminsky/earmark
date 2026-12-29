import type { Db } from "../db/client.server";
import { ActionError } from "./action-error";
import { mergedLabel } from "./settled";

/**
 * Undo for removals, merges and rows cleared from a list, for an hour. The whole library is compared just before and just after the action, so
 * whatever the action touched is recorded without anyone listing it here.
 */
const LASTS_MS = 60 * 60_000;
/** As many cleared rows as can still be undone from the list itself; the Undo page has them all. */
const RECENT = 50;
const LOG = "library_entry_change";
/** Not the user's data, or kept right by triggers. */
const SKIPPED = /^(sqlite_|__drizzle|search_index|provider_cache$|job_run$|undo_action$)/;

/** Columns that only mean something together: if one has changed since, none of them goes back. */
const TOGETHER: Record<string, string[][]> = {
  work: [
    ["cover_url", "cover_source"], ["description", "description_source"], ["subjects", "subjects_own"],
    ["headline", "headline_own"], ["page_count", "page_count_own"], ["media_type", "type_own"],
    ["episode_count", "episode_count_own"],
    ["unpublished", "release_date", "published_notice_at"], ["average_rating", "ratings_count"],
  ],
  library_entry: [["status", "status_overridden"], ["priority", "priority_set_at"]],
};

type Value = string | number | null | Buffer;
type Row = Record<string, Value>;
type Change = { table: string; key: Row } & (
  | { removed: Row }
  | { added: Row }
  /** One entry per group of columns that go back together. */
  | { was: Row[]; became: Row[] }
);
type Stored = { id: number; label: string; path: string; changes: string; created_at: string };
export type Undoable = { id: number; label: string; at: string; blockedBy: string | null };

const q = (name: string) => `"${name}"`;
const same = (a: Value | undefined, b: Value | undefined) => (Buffer.isBuffer(a) && Buffer.isBuffer(b) ? a.equals(b) : a === b);
const pick = (row: Row, cols: string[]): Row => Object.fromEntries(cols.map((c) => [c, row[c]]));
const matches = (row: Row, want: Row) => Object.keys(want).every((c) => same(row[c], want[c]));

function tables(db: Db): { name: string; key: string[] }[] {
  const names = db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[];
  return names.filter((n) => !SKIPPED.test(n)).map((name) => ({
    name,
    key: (db.$client.pragma(`table_info(${q(name)})`) as { name: string; pk: number }[]).filter((c) => c.pk).map((c) => c.name),
  }));
}

function snapshot(db: Db): Map<string, { key: string[]; rows: Map<string, Row> }> {
  return new Map(tables(db).map(({ name, key }) => {
    const rows = db.$client.prepare(`SELECT * FROM ${q(name)}`).all() as Row[];
    return [name, { key, rows: new Map(rows.map((r) => [JSON.stringify(key.map((k) => r[k])), r])) }];
  }));
}

function compare(before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>): Change[] {
  const changes: Change[] = [];
  for (const [table, { key, rows }] of before) {
    const now = after.get(table)!.rows;
    for (const [k, row] of rows) {
      const next = now.get(k);
      if (!next) { changes.push({ table, key: pick(row, key), removed: row }); continue; }
      const differs = Object.keys(row).filter((c) => !same(row[c], next[c]));
      if (!differs.length) continue;
      const groups = new Set(differs.map((c) => TOGETHER[table]?.find((g) => g.includes(c)) ?? c));
      const cols = [...groups].map((g) => (typeof g === "string" ? [g] : g));
      changes.push({ table, key: pick(row, key), was: cols.map((g) => pick(row, g)), became: cols.map((g) => pick(next, g)) });
    }
    for (const [k, row] of now) if (!rows.has(k)) changes.push({ table, key: pick(row, key), added: row });
  }
  return changes;
}

/** An uploaded cover's bytes travel as text. */
const encode = (changes: Change[]) => JSON.stringify(changes, function (this: Record<string, unknown>, k, v) {
  const raw = this[k];
  return Buffer.isBuffer(raw) ? { base64: raw.toString("base64") } : v;
});
const decode = (text: string): Change[] => JSON.parse(text, (_, v) =>
  v && typeof v === "object" && typeof v.base64 === "string" && Object.keys(v).length === 1 ? Buffer.from(v.base64, "base64") : v);

const cutoff = (now: number) => new Date(now - LASTS_MS).toISOString();

export function purgeUndo(db: Db, now = Date.now()): void {
  db.$client.prepare("DELETE FROM undo_action WHERE created_at <= ?").run(cutoff(now));
}

/** Runs `action` and remembers how to take it back. All of it happens, or none. */
export function recordUndo<T>(db: Db, about: { label: string; path: string }, action: () => T, now = Date.now()): T {
  return db.transaction(() => {
    const before = snapshot(db);
    const result = action();
    const changes = compare(before, snapshot(db));
    purgeUndo(db, now);
    if (changes.length) {
      db.$client.prepare("INSERT INTO undo_action (label, path, changes, created_at) VALUES (?, ?, ?, ?)")
        .run(about.label, about.path, encode(changes), new Date(now).toISOString());
    }
    return result;
  });
}

type Book = { id: number; title: string };
export const notWatched = (b: Book) => ({ label: `Marked "${b.title}" as not watched`, path: `/works/${b.id}` });
export const removedBook = (b: Book) => ({ label: `Removed "${b.title}"`, path: `/works/${b.id}` });
export const mergedBooks = (dropped: Book[], kept: Book) => (dropped.length === 1
  ? { label: mergedLabel([dropped[0].title], kept.title), path: `/works/${dropped[0].id}` }
  : { label: mergedLabel(dropped.map((d) => d.title), kept.title), path: "/tidy" });
type Named = { id: number; name: string };
const PAGES = { series: "/series", creator: "/creators" };
export const deleted = (kind: keyof typeof PAGES, x: Named) => ({ label: `Deleted ${kind} "${x.name}"`, path: `${PAGES[kind]}/${x.id}` });
export const merged = (kind: keyof typeof PAGES, dropped: Named, kept: Named) =>
  ({ label: `Merged ${kind} "${dropped.name}" into "${kept.name}"`, path: `${PAGES[kind]}/${dropped.id}` });

/** How many there are to undo, the newest, and the names of the last few, for every page: cheap, as it leaves the changes unread. */
export function undoSummary(db: Db, now = Date.now()): { count: number; latest: { id: number; label: string; ageMs: number } | null; recent: { id: number; label: string }[] } {
  const rows = db.$client.prepare("SELECT id, label, created_at FROM undo_action WHERE created_at > ? ORDER BY id DESC")
    .all(cutoff(now)) as Pick<Stored, "id" | "label" | "created_at">[];
  const [r] = rows;
  return { count: rows.length, latest: r ? { id: r.id, label: r.label, ageMs: now - Date.parse(r.created_at) } : null, recent: rows.slice(0, RECENT).map(({ id, label }) => ({ id, label })) };
}

type Loaded = Omit<Stored, "changes"> & { changes: Change[] };
const load = (db: Db, now: number): Loaded[] =>
  (db.$client.prepare("SELECT * FROM undo_action WHERE created_at > ? ORDER BY id DESC").all(cutoff(now)) as Stored[])
    .map((r) => ({ ...r, changes: decode(r.changes) }));

type ForeignKey = { id: number; table: string; from: string; to: string | null };
const foreignKeys = (db: Db, table: string) => db.$client.pragma(`foreign_key_list(${q(table)})`) as ForeignKey[];

/** Whether `later` changed a row that `earlier` changed too, or removed one that `earlier` needs to point at. */
function overlaps(db: Db, earlier: Change[], later: Change[]): boolean {
  const id = (table: string, key: unknown[]) => `${table} ${JSON.stringify(key)}`;
  const touched = new Set(later.map((c) => id(c.table, Object.values(c.key))));
  const removed = new Set(later.filter((c) => "removed" in c).map((c) => id(c.table, Object.values(c.key))));
  const keys = new Map<string, ForeignKey[]>();
  return earlier.some((c) => {
    if (touched.has(id(c.table, Object.values(c.key)))) return true;
    const restores: Row[] = "removed" in c ? [c.removed] : "was" in c ? c.was : [];
    if (!restores.length) return false;
    if (!keys.has(c.table)) keys.set(c.table, foreignKeys(db, c.table));
    return keys.get(c.table)!.some((f) => restores.some((r) => r[f.from] != null && removed.has(id(f.table, [r[f.from]]))));
  });
}

/** The newest of the later actions in the way. `all` is newest first. */
const blocker = (db: Db, all: Loaded[], i: number): string | null =>
  all.slice(0, i).find((later) => overlaps(db, all[i].changes, later.changes))?.label ?? null;

/** The last hour's removals and merges, newest first. */
export function undoable(db: Db, now = Date.now()): Undoable[] {
  const all = load(db, now);
  return all.map((r, i) => ({ id: r.id, label: r.label, at: r.created_at, blockedBy: blocker(db, all, i) }));
}

const where = (key: Row) => Object.keys(key).map((c) => `${q(c)} IS ?`).join(" AND ");

function current(db: Db, c: Change): Row | undefined {
  return db.$client.prepare(`SELECT * FROM ${q(c.table)} WHERE ${where(c.key)}`).get(...Object.values(c.key)) as Row | undefined;
}

/** What already has the name or link that `row` is coming back with. */
function inTheWay(db: Db, table: string, row: Row): string {
  let name: unknown = row.name;
  if (table === "external_id") {
    name = db.$client.prepare(
      `SELECT COALESCE(w.title, c.name, s.name) FROM external_id x
       LEFT JOIN edition e ON x.entity_type = 'edition' AND e.id = x.entity_id
       LEFT JOIN work w ON w.id = CASE x.entity_type WHEN 'work' THEN x.entity_id ELSE e.work_id END
       LEFT JOIN creator c ON x.entity_type = 'creator' AND c.id = x.entity_id
       LEFT JOIN series s ON x.entity_type = 'series' AND s.id = x.entity_id
       WHERE x.provider = ? AND x.value = ? AND x.entity_type = ?`,
    ).pluck().get(row.provider, row.value, row.entity_type);
  }
  return name
    ? `"${name}" is in the way: it was added since. Remove it, then undo this. Nothing was changed.`
    : "Something added since is in the way. Nothing was changed.";
}

function reverse(db: Db, changes: Change[]): void {
  for (const c of changes) {
    const row = current(db, c);
    if ("added" in c && row && matches(row, c.added)) {
      db.$client.prepare(`DELETE FROM ${q(c.table)} WHERE ${where(c.key)}`).run(...Object.values(c.key));
    }
    if ("was" in c && row) {
      const back: Row = Object.assign({}, ...c.was.filter((_, i) => Object.entries(c.became[i]).every(([k, v]) => same(row[k], v))));
      const cols = Object.keys(back);
      if (cols.length) {
        db.$client.prepare(`UPDATE ${q(c.table)} SET ${cols.map((k) => `${q(k)} = ?`).join(", ")} WHERE ${where(c.key)}`)
          .run(...Object.values(back), ...Object.values(c.key));
      }
    }
  }
  for (const c of changes) {
    if (!("removed" in c) || current(db, c)) continue;
    const cols = Object.keys(c.removed);
    try {
      db.$client.prepare(`INSERT INTO ${q(c.table)} (${cols.map(q).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
        .run(...Object.values(c.removed));
    } catch (e) {
      if ((e as { code?: string }).code !== "SQLITE_CONSTRAINT_UNIQUE") throw e;
      throw new ActionError(inTheWay(db, c.table, c.removed), 409);
    }
  }
}

type DeadLink = { table: string; rowid: number; fkid: number };
const deadLinks = (db: Db) => db.$client.pragma("foreign_key_check") as DeadLink[];

/** Links that came back to something no longer there: emptied where the column may be, otherwise the row goes. */
function dropDeadLinks(db: Db, already: DeadLink[]): void {
  const known = new Set(already.map((d) => JSON.stringify(d)));
  for (;;) {
    const dead = deadLinks(db).filter((d) => !known.has(JSON.stringify(d)));
    if (!dead.length) return;
    for (const { table, rowid, fkid } of dead) {
      const { from } = foreignKeys(db, table).find((f) => f.id === fkid)!;
      const info = db.$client.pragma(`table_info(${q(table)})`) as { name: string; notnull: number }[];
      db.$client.prepare(info.find((c) => c.name === from)!.notnull
        ? `DELETE FROM ${q(table)} WHERE rowid = ?` : `UPDATE ${q(table)} SET ${q(from)} = NULL WHERE rowid = ?`).run(rowid);
    }
  }
}

/** Takes one action back, and says which page to open. Newer changes to the same things stay. */
export function undo(db: Db, id: number, now = Date.now()): { label: string; path: string } {
  return db.transaction(() => {
    const all = load(db, now);
    const i = all.findIndex((r) => r.id === id);
    if (i < 0) throw new ActionError("That can no longer be undone.", 410);
    const first = blocker(db, all, i);
    if (first) throw new ActionError(`Undo this first: ${first}`, 409);
    const { label, path, changes } = all[i];

    // Links are checked when this commits, so rows can return in any order.
    db.$client.pragma("defer_foreign_keys = ON");
    const already = deadLinks(db);
    // Triggers log a returning library entry as new. Those rows go, then the log's own history returns.
    const lastLogged = db.$client.prepare(`SELECT COALESCE(MAX(id), 0) FROM ${LOG}`).pluck().get();
    reverse(db, changes.filter((c) => c.table !== LOG));
    db.$client.prepare(`DELETE FROM ${LOG} WHERE id > ?`).run(lastLogged);
    reverse(db, changes.filter((c) => c.table === LOG));
    dropDeadLinks(db, already);
    db.$client.prepare("DELETE FROM undo_action WHERE id = ?").run(id);
    return { label, path };
  });
}
