import { eq, inArray } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { series, work } from "../app/db/schema";
import { deleteSeries } from "../app/lib/series.server";

const db = getDb();

// 1. Series 126 is a catalog heading; its follow matched on one author (Paul Tobin)
//    and produced 16 unrelated releases out of 17.
const [s] = db.select().from(series).where(eq(series.id, 126)).all();
if (s) {
  deleteSeries(db, 126);
  console.log(`deleted series 126 "${s.name}" (follow + 17 releases cascaded)`);
} else {
  console.log("series 126 already gone");
}

// 2. Three films imported from SJPL as books. isSeriesEntry compares media type first,
//    so the wrong type also skews release matching.
const films = [773, 775, 776];
for (const id of films) {
  const [w] = db.select().from(work).where(eq(work.id, id)).all();
  if (!w) throw new Error(`work ${id} not found`);
  console.log(`  ${id} "${w.title}": ${w.mediaType} -> movie`);
}
db.update(work).set({ mediaType: "movie" }).where(inArray(work.id, films)).run();
console.log(`retyped ${films.length} works as movie`);
