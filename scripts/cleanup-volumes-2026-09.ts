import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { series, seriesWork, work } from "../app/db/schema";
import { createSeries } from "../app/lib/series.server";

const db = getDb();
const log: string[] = [];
let assigned = 0;

/** [workId, position|null] */
type Member = [number, number | null];

function attach(seriesId: number, label: string, members: Member[]) {
  for (const [workId, position] of members) {
    const [w] = db.select().from(work).where(eq(work.id, workId)).all();
    if (!w) throw new Error(`work ${workId} not found`);
    const already = db.select().from(seriesWork).where(eq(seriesWork.workId, workId)).all();
    if (already.length) { log.push(`  SKIP ${workId} "${w.title}" already in series ${already[0].seriesId}`); continue; }
    db.insert(seriesWork).values({ seriesId, workId, position }).run();
    assigned++;
  }
  log.push(`${label}: +${members.length}`);
}

function setPos(seriesId: number, members: Member[]) {
  for (const [workId, position] of members) {
    db.update(seriesWork).set({ position })
      .where(eq(seriesWork.workId, workId)).run();
  }
}

function ensure(name: string): number {
  const { seriesId, created } = createSeries(db, { name, mediaType: "book" });
  log.push(`${created ? "created" : "REUSED EXISTING"} series ${seriesId} "${name}"`);
  return seriesId;
}

// --- Pokémon Adventures: parse the volume number out of the Japanese titles ---
const jp = db.select().from(work).all()
  .filter((w) => /^ポケットモンスター\s?SPECIAL/.test(w.title))
  .map((w) => {
    const m = w.title.match(/#?\s*(\d+)\s*$/);
    if (!m) throw new Error(`no volume number in "${w.title}" (${w.id})`);
    return [w.id, Number(m[1])] as Member;
  });
const seriesless = new Set(db.select().from(work).all().map((w) => w.id));
for (const l of db.select().from(seriesWork).all()) seriesless.delete(l.workId);
attach(21, "Pokémon Adventures (JP volumes)", jp.filter(([id]) => seriesless.has(id)));
setPos(21, jp); // also stamps the 3 already-attached volumes
attach(21, "Pokémon Adventures (B&W)", [[102, null]]);

attach(33, "Pokémon XY", [[92, 2], [113, 3], [155, 4], [188, 10], [190, 11], [184, 12]]);
setPos(33, [[162, 5]]);
attach(39, "Pokémon: Sun & Moon", [[209, 2]]);
setPos(39, [[227, 4]]);
attach(ensure("Pokémon Adventures: Omega Ruby & Alpha Sapphire"),
  "Omega Ruby & Alpha Sapphire", [[135, 1], [114, 2], [115, 3], [116, 4], [117, 5], [91, 6]]);

// --- extend existing series ---
attach(29, "Paper Girls", [[138, 1], [143, 2], [156, 3], [148, 5]]);
setPos(29, [[145, 4], [420, 6]]);
attach(93, "Locke & Key", [[397, 2], [414, 5], [416, 6], [421, 6]]);
setPos(93, [[413, 4]]);
attach(117, "Hit-Girl", [[507, 1], [509, 2], [505, 3]]);
attach(34, "Transmetropolitan", [[176, 5], [173, 7], [186, 10], [169, null]]);
setPos(34, [[174, 6]]);
attach(32, "Just Grace", [[133, null], [151, null], [153, null], [398, null], [399, null]]);
attach(26, "Runaways", [[142, null], [161, null]]);
attach(58, "The Dresden Files", [[222, null], [226, null], [443, null]]);
attach(105, "The Founders Trilogy", [[437, 1]]);
attach(168, "Sea Serpent's Heir", [[754, 1]]);
setPos(168, [[755, 2]]);
db.update(series).set({ name: "Sea Serpent's Heir" }).where(eq(series.id, 168)).run();
log.push(`renamed 168 -> "Sea Serpent's Heir"`);

// --- new series ---
const news: [string, Member[]][] = [
  ["Adventure Time", [[299, 12], [301, 13], [295, 16], [289, null], [291, null], [326, null], [330, null]]],
  ["Black Science", [[383, 1], [388, 6], [382, 7], [380, 8], [379, null]]],
  ["John Constantine, Hellblazer", [[71, 11], [367, null], [368, null], [698, null]]],
  ["The Owl", [[39, 1], [27, 2], [40, 3]]],
  ["Die", [[491, 1], [493, 2], [497, 3]]],
  ["Crowded", [[597, 1], [596, 2], [600, 3]]],
  ["Moon Knight", [[508, null], [510, null], [220, null]]],
  ["Girl Genius", [[205, 1], [204, 2]]],
  ["Alex + Ada", [[578, 1], [591, 2]]],
  ["Baltimore", [[163, null], [165, null]]],
  ["Big Nate", [[152, null], [182, null]]],
  ["Bitch Planet", [[629, 1], [628, null]]],
  ["Crossed +100", [[518, 1], [515, 2]]],
  ["The Losers", [[763, 1], [273, 2]]],
  ["The Autumnlands", [[310, 1], [318, null]]],
  ["The Black Monday Murders", [[590, 1], [592, 2]]],
  ["The Graveyard Book (Graphic Novel)", [[309, 1], [319, 2]]],
  ["Tokyo Ghost", [[130, 1], [132, 2]]],
  ["The Divine Cities", [[439, 2], [440, 3]]],
];
for (const [name, members] of news) attach(ensure(name), name, members);

console.log(log.join("\n"));
console.log(`\n${assigned} works assigned to series`);
