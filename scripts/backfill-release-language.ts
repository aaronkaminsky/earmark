import { getDb } from "../app/db/client.server";
import { resolveCandidateLanguage } from "../app/lib/language";
import type { WorkCandidate } from "../app/providers/types";

const db = getDb();
const rows = db.$client.prepare(
  `SELECT id, raw_data rawData FROM release WHERE language IS NULL AND raw_data IS NOT NULL`,
).all() as { id: number; rawData: string }[];

const update = db.$client.prepare(`UPDATE release SET language = ? WHERE id = ?`);
let updated = 0;
for (const row of rows) {
  let candidate: WorkCandidate;
  try {
    candidate = JSON.parse(row.rawData) as WorkCandidate;
  } catch {
    console.warn(`release ${row.id}: unparseable raw_data, skipped`);
    continue;
  }
  try {
    const language = resolveCandidateLanguage({ language: candidate.language, isbns: candidate.isbns ?? [] });
    if (!language) continue;
    update.run(language, row.id);
    updated++;
  } catch {
    console.warn(`release ${row.id}: malformed candidate data, skipped`);
  }
}
console.log(`scanned ${rows.length} rows, set language on ${updated}`);
