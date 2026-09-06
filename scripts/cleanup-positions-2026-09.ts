import { and, eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { seriesWork, work } from "../app/db/schema";
import { createSeries } from "../app/lib/series.server";

const db = getDb();
const log: string[] = [];
let set = 0;

/** Stamp positions, failing loudly if a work is not actually in the series. */
function order(seriesId: number, label: string, members: [number, number][]) {
  for (const [workId, position] of members) {
    const [link] = db.select().from(seriesWork)
      .where(and(eq(seriesWork.seriesId, seriesId), eq(seriesWork.workId, workId))).all();
    if (!link) throw new Error(`work ${workId} is not in series ${seriesId} (${label})`);
    db.update(seriesWork).set({ position })
      .where(and(eq(seriesWork.seriesId, seriesId), eq(seriesWork.workId, workId))).run();
    set++;
  }
  log.push(`${label}: ${members.length} positions`);
}

// --- split: We Solve Murders is a different Osman series ---
const { seriesId: wsm } = createSeries(db, { name: "We Solve Murders", mediaType: "book" });
for (const [workId, position] of [[725, 1], [757, 2]] as [number, number][]) {
  db.delete(seriesWork).where(and(eq(seriesWork.seriesId, 154), eq(seriesWork.workId, workId))).run();
  db.insert(seriesWork).values({ seriesId: wsm, workId, position }).run();
}
log.push(`split: moved 2 works to new series ${wsm} "We Solve Murders"`);
order(154, "A Thursday Murder Club mystery", [[692, 4]]);

order(75, "A Series of Unfortunate Events", [[390, 11], [389, 12], [395, 13]]);
order(176, "Chronicles of Narnia", [[296, 1], [853, 2], [854, 3], [855, 4], [856, 5], [857, 6], [858, 7]]);
order(118, "Codex Alera", [[466, 1], [795, 2], [794, 3], [797, 3], [494, 4], [499, 5], [796, 6], [798, 6]]);
order(141, "The Singing Hills Cycle", [[646, 1], [650, 2], [643, 3], [781, 4], [782, 5], [799, 6], [800, 7]]);
order(30, "The Murderbot Diaries", [[427, 2], [429, 4], [448, 6], [813, 8]]);
order(177, "Descender", [[487, 1], [484, 2], [486, 3], [485, 4], [488, 5], [489, 6]]);
order(123, "Ascender", [[481, 1], [483, 2], [531, 3], [541, 4]]);
order(139, "Gideon Falls", [[633, 1], [636, 2], [634, 3], [638, 4], [637, 5], [635, 6]]);
order(163, "Children of Time", [[726, 1], [735, 2], [736, 3], [807, 4]]);
order(164, "The Final Architecture", [[740, 1], [741, 2], [745, 3]]);
order(125, "The Age of Madness", [[554, 2], [556, 3]]);
order(172, "Bioforms", [[862, 2], [863, 3]]);
order(102, "Mars Trilogy", [[432, 1], [436, 3]]);
order(151, "The Silo trilogy", [[687, 1], [689, 2]]);
order(178, "Old Man's War", [[648, 5], [652, 6]]);
order(146, "The Interdependency", [[668, 2], [672, 3]]);
order(147, "The Loop Trilogy", [[671, 1], [674, 2]]);
order(105, "The Founders Trilogy", [[438, 2]]);
order(121, "The Tales of Pell", [[532, 1], [516, 2]]);
order(8, "Upside-Down Magic", [[10, 1], [17, 2]]);
order(44, "The Shadow", [[234, 1], [228, 2]]);
order(61, "The Sisters Grimm", [[292, 3]]);
order(130, "Olympus Bound", [[568, 2]]);
order(155, "Criminal", [[859, 1], [860, 2], [861, 3]]);
order(58, "The Dresden Files (novels)", [[792, 7], [442, 10], [446, 13], [449, 14], [452, 15], [463, 17]]);
order(20, "Jack Reacher", [[527, 25]]);

console.log(log.join("\n"));
console.log(`\n${set} positions set`);
