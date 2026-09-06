import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { series, seriesWork } from "../app/db/schema";
import { createSeries, deleteSeries, mergeSeries, removeWorkFromSeries, setWorkPosition } from "../app/lib/series.server";
import { normalizeSeriesName } from "../app/lib/normalize";

const db = getDb();
const log: string[] = [];

// A1 — Descender volumes are filed under Ascender
const { seriesId: descenderId } = createSeries(db, { name: "Descender", mediaType: "book" });
for (const workId of [487, 484, 486, 485, 488, 489]) {
  const [link] = db.select().from(seriesWork)
    .where(eq(seriesWork.workId, workId)).all().filter((l) => l.seriesId === 123);
  if (!link) { log.push(`A1 SKIP work ${workId} not in series 123`); continue; }
  removeWorkFromSeries(db, 123, workId);
  db.insert(seriesWork).values({ seriesId: descenderId, workId, position: link.position }).run();
}
log.push(`A1 moved 6 Descender works to new series ${descenderId}`);

// A2 — TOR science fiction is an imprint; two of its works are Old Man's War
const { seriesId: omwId } = createSeries(db, { name: "Old Man's War", mediaType: "book" });
for (const workId of [648, 652]) {
  removeWorkFromSeries(db, 140, workId);
  db.insert(seriesWork).values({ seriesId: omwId, workId, position: null }).run();
}
removeWorkFromSeries(db, 140, 640); // Agent to the Stars is standalone
deleteSeries(db, 140);
log.push(`A2 moved 2 works to Old Man's War (${omwId}), orphaned 640, deleted series 140`);

// B — publisher imprints (126 held back: active follow with 17 releases)
for (const id of [103, 162, 49, 136, 19, 41]) {
  const [s] = db.select().from(series).where(eq(series.id, id)).all();
  deleteSeries(db, id);
  log.push(`B deleted imprint ${id} "${s.name}"`);
}

// C — merges. A3 (Who Was Stan Lee? in the wrong sub-series) resolves via the 5->2 merge.
const merges: [number, number][] = [[8, 4], [2, 5], [2, 3], [2, 15], [21, 16]];
for (const [target, source] of merges) {
  const [s] = db.select().from(series).where(eq(series.id, source)).all();
  mergeSeries(db, target, source);
  log.push(`C merged ${source} "${s.name}" into ${target}`);
}
removeWorkFromSeries(db, 39, 213); // bare "Pokemon" does not belong in Sun & Moon
log.push(`C removed work 213 from series 39`);

// C + D — renames
const renames: [number, string][] = [
  [8, "Upside-Down Magic"], [2, "Who HQ"], [21, "Pokémon Adventures"], [39, "Pokémon: Sun & Moon"],
  [147, "The Loop Trilogy"],
  [75, "A Series of Unfortunate Events"], [58, "The Dresden Files"], [157, "Revelation Space"],
  [44, "The Shadow"], [48, "Shattered Sea"], [79, "Ender Saga"], [84, "Lost Gods"],
  [130, "Olympus Bound"], [59, "The Enchanter General"], [164, "The Final Architecture"],
  [105, "The Founders Trilogy"], [94, "The Great Cities Trilogy"], [146, "The Interdependency"],
  [83, "The Pages Between Us"], [102, "Mars Trilogy"], [50, "Middle School"],
  [127, "Joe Golem, Occult Detective"], [69, "Truly Devious"], [134, "Gods and Monsters"],
  [91, "Hexslinger"], [159, "Hyperion Cantos"], [160, "Dragaera"], [116, "A Tale of Magic"],
];
// guard: a rename must not collide under normalizeSeriesName, or app start would auto-merge it
const existing = db.select().from(series).all();
const proposed = new Map(renames);
for (const [id, name] of renames) {
  const key = normalizeSeriesName(name);
  const clash = existing.find((s) => s.id !== id && s.mediaType === "book"
    && normalizeSeriesName(proposed.get(s.id) ?? s.name) === key);
  if (clash) throw new Error(`rename ${id} -> "${name}" collides with ${clash.id} "${clash.name}"`);
}
for (const [id, name] of renames) {
  db.update(series).set({ name }).where(eq(series.id, id)).run();
  log.push(`D renamed ${id} -> "${name}"`);
}

// E — Redemption Ark is book 2, not 3
setWorkPosition(db, 157, 699, 2);
log.push(`E set work 699 position to 2.0 in series 157`);

console.log(log.join("\n"));
console.log(`\n${log.length} operations`);
