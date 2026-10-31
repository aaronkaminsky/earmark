import { getDb } from "../app/db/client.server";

// One-off, 2026-10: books marked read or in progress from the inbox before the read-event fix got no
// consumption event, so "last read" ignored them. Gives each such work one undated manual event (we
// do not know when they were read). Only works that came from a release are touched. Run once, after
// a fresh backup. Kept as a record; it is deliberately not idempotent.
const db = getDb();
const rows = db.$client.prepare(
  `SELECT w.id, w.title, le.status FROM work w
   JOIN library_entry le ON le.work_id = w.id
   WHERE le.status IN ('read', 'in_progress')
     AND NOT EXISTS (SELECT 1 FROM consumption_event ce WHERE ce.work_id = w.id)
     AND EXISTS (SELECT 1 FROM release r JOIN external_id x
                 ON x.provider = r.provider AND x.value = r.provider_ref AND x.entity_type = 'work'
                 WHERE r.state = 'added' AND x.entity_id = w.id)
   ORDER BY w.title`,
).all() as { id: number; title: string; status: string }[];
const insert = db.$client.prepare(`INSERT INTO consumption_event (work_id, source) VALUES (?, 'manual')`);
db.$client.transaction(() => { for (const r of rows) insert.run(r.id); })();
for (const r of rows) console.log(`${r.status}\t${r.title}`);
console.log(`added a read event to ${rows.length} works`);
