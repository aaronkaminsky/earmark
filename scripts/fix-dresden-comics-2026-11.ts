import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { work } from "../app/db/schema";
import { addWorkToSeries, createSeries, removeWorkFromSeries } from "../app/lib/series.server";

// Run after fix-dresden-2026-11.ts: the user moved the four comics out of The Dresden Files
// into their own series, named as Hardcover names it (series 6621).
const db = getDb();
const DRESDEN = 58;

db.transaction(() => {
  const { seriesId, created } = createSeries(db, { name: "The Dresden Files Graphic Novels", mediaType: "book" });
  if (!created) throw new Error(`series "The Dresden Files Graphic Novels" already exists (${seriesId})`);
  console.log(`created series ${seriesId} "The Dresden Files Graphic Novels"`);
  for (const id of [222, 226, 431, 793]) {
    const [w] = db.select().from(work).where(eq(work.id, id)).all();
    if (!w) throw new Error(`work ${id} not found`);
    removeWorkFromSeries(db, DRESDEN, id);
    addWorkToSeries(db, seriesId, id);
    console.log(`moved work ${id} "${w.title}" from The Dresden Files to series ${seriesId}`);
  }
});
