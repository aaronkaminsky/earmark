import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { creator, workCreator } from "../app/db/schema";
import { mergeCreators } from "../app/lib/creators.server";

const db = getDb();

// The two duplicate creator rows the 2026-09 cleanup turned up, merged with the tool
// PR #52 shipped. Target is the row whose name should survive; the source is absorbed.
// Measured before running: 8/57 share no (work, role) pair, so all 14 of 57's credits
// move and 8 ends at 56. 179/181 are both `author` on work 141 (Habibi), so that one
// collides and collapses, leaving 179 with its single credit. Neither side has a
// follow, suppression, or external_id, so those branches do not come into play.
const pairs: [number, number, number, string][] = [
  [8, 57, 56, "日下秀憲 — target is the bare name; source carries a romanisation in brackets"],
  [179, 181, 1, "Craig Thompson — target has the clean name; source has a trailing space"],
];

for (const [targetId, sourceId, expectedCredits, why] of pairs) {
  const [t] = db.select().from(creator).where(eq(creator.id, targetId)).all();
  const [s] = db.select().from(creator).where(eq(creator.id, sourceId)).all();
  if (!t || !s) throw new Error(`pair ${targetId}/${sourceId}: creator missing`);

  mergeCreators(db, targetId, sourceId);

  const credits = db.select().from(workCreator).where(eq(workCreator.creatorId, targetId)).all();
  if (credits.length !== expectedCredits) {
    throw new Error(
      `pair ${targetId}/${sourceId}: expected ${expectedCredits} credits, found ${credits.length}`,
    );
  }
  const [gone] = db.select().from(creator).where(eq(creator.id, sourceId)).all();
  if (gone) throw new Error(`pair ${targetId}/${sourceId}: source creator survived the merge`);

  console.log(`merged ${sourceId} "${s.name}" -> ${targetId} "${t.name}" (${credits.length} credits)`);
  console.log(`  ${why}`);
}
console.log(`\n${pairs.length} duplicate creators merged`);
