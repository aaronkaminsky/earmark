import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { work } from "../app/db/schema";
import { mergeWorks } from "../app/lib/catalog.server";

const db = getDb();

// Each pair is two OpenLibrary records for one book, both already `read`, with no
// rating or note on either side — so mergeWorks' one lossy branch (dropping the
// source library_entry when both works have one) costs nothing here.
// Target is chosen for the title and year that should survive.
const pairs: [number, number, string][] = [
  [794, 797, "Cursor's Fury — target has the correct 2006 year; source says 2007"],
  [796, 798, "First Lord's Fury — target has the clean title"],
  [421, 416, "Locke & Key, Vol. 6 — target matches the 'Vol. N' form used by 397/413/414"],
];

for (const [targetId, sourceId, why] of pairs) {
  const [t] = db.select().from(work).where(eq(work.id, targetId)).all();
  const [s] = db.select().from(work).where(eq(work.id, sourceId)).all();
  if (!t || !s) throw new Error(`pair ${targetId}/${sourceId}: work missing`);
  mergeWorks(db, targetId, sourceId);
  console.log(`merged ${sourceId} "${s.title}" -> ${targetId} "${t.title}"`);
  console.log(`  ${why}`);
}
console.log(`\n${pairs.length} duplicate pairs merged`);
