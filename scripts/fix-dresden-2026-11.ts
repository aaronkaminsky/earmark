import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { collectionContent, series, seriesWork, work } from "../app/db/schema";
import { deleteWork } from "../app/lib/catalog.server";
import { addWorkToSeries } from "../app/lib/series.server";

const db = getDb();
const DRESDEN = 58;
const SIDE_JOBS = 430;

const [s] = db.select().from(series).where(eq(series.id, DRESDEN)).all();
if (s?.name !== "The Dresden Files") throw new Error(`series ${DRESDEN} is not The Dresden Files`);
const title = (id: number) => {
  const [w] = db.select().from(work).where(eq(work.id, id)).all();
  if (!w) throw new Error(`work ${id} not found`);
  return w.title;
};

db.transaction(() => {
  // 1. Backup and Love Hurts were added from the comparison as their own works (no editions,
  //    imports or read events). The user read them in Side Jobs, which is ticked to contain both.
  const sideJobsTicks = new Set(db.select().from(collectionContent)
    .where(eq(collectionContent.collectionWorkId, SIDE_JOBS)).all().map((r) => r.hardcoverBookId));
  for (const [id, expected, hc] of [[906, "Backup", "183503"], [904, "Love Hurts", "468896"]] as const) {
    if (title(id) !== expected) throw new Error(`work ${id} is "${title(id)}", expected "${expected}"`);
    if (!sideJobsTicks.has(hc)) throw new Error(`Side Jobs is not ticked to contain ${expected} (${hc})`);
    deleteWork(db, id);
    console.log(`deleted work ${id} "${expected}" (in Side Jobs)`);
  }

  // 2. The four Dresden Files comics join the series, unnumbered.
  for (const id of [222, 226, 431, 793]) {
    const inSeries = db.select().from(seriesWork).where(eq(seriesWork.workId, id)).all()
      .some((r) => r.seriesId === DRESDEN);
    if (inSeries) throw new Error(`work ${id} is already in the series`);
    addWorkToSeries(db, DRESDEN, id);
    console.log(`added work ${id} "${title(id)}" to The Dresden Files`);
  }

  // 3. Title capitalization.
  for (const [id, from, to] of [
    [442, "Small favor", "Small Favor"],
    [275, "Brief cases", "Brief Cases"],
    [450, "Shadowed souls", "Shadowed Souls"],
    [431, "Jim Butcher's the Dresden files", "Jim Butcher's The Dresden Files"],
  ] as const) {
    if (title(id) !== from) throw new Error(`work ${id} is "${title(id)}", expected "${from}"`);
    db.update(work).set({ title: to, updatedAt: new Date().toISOString() }).where(eq(work.id, id)).run();
    console.log(`retitled work ${id}: "${from}" -> "${to}"`);
  }
});
