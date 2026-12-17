import { getDb } from "../app/db/client.server";
import type { GroupedMember } from "../app/lib/series-groups";
import type { SeriesKind } from "../app/lib/series-kinds";
import { loadComparison } from "../app/lib/series-compare.server";
import { setSeriesKind } from "../app/lib/series.server";
import { getSeriesSource } from "../app/providers/index.server";

// Sets each unnumbered, unkinded membership's kind from Hardcover's grouping of its series.
// Dry run by default; --apply [--exclude=workId:seriesId,...] applies all the others.
let apply = false;
const excluded = new Set<string>();
for (const arg of process.argv.slice(2)) {
  if (arg === "--apply") apply = true;
  else if (arg.startsWith("--exclude=")) {
    for (const k of arg.slice("--exclude=".length).split(",")) {
      if (!/^\d+:\d+$/.test(k)) throw new Error(`bad --exclude entry "${k}": expected workId:seriesId`);
      excluded.add(k);
    }
  } else throw new Error(`unknown argument "${arg}" (use --apply and --exclude=workId:seriesId,...)`);
}

const db = getDb();
const source = getSeriesSource(db);
if (!source) throw new Error("no Hardcover token in the environment");

const seriesRows = db.$client.prepare(
  `SELECT id, name FROM series WHERE hardcover_status IN ('matched', 'manual') ORDER BY id`,
).all() as { id: number; name: string }[];

type Proposal = { seriesId: number; workId: number; kind: SeriesKind; series: string; title: string; reason: string };
const proposals: Proposal[] = [];
const skipped: string[] = [];

for (const s of seriesRows) {
  const gc = await loadComparison(db, source, s.id, { cacheOnly: true });
  if (!gc) { skipped.push(`${s.id} "${s.name}"`); continue; }
  for (const g of gc.groups) {
    if (g.kind === "main") continue;
    for (const row of g.rows) {
      if (row.kind !== "owned" && row.kind !== "assumed") continue;
      if (row.work.position != null || row.work.kind != null) continue;
      const member = row.member as GroupedMember;
      const rescued = member.rescued === true;
      const reason = rescued ? `rescued: ${member.tags.join(", ")}` : `Hardcover group ${g.kind}${g.name ? ` "${g.name}"` : ""}`;
      proposals.push({
        seriesId: s.id, workId: row.work.workId, kind: rescued ? "other" : g.kind, series: s.name, title: row.work.title, reason,
      });
    }
  }
}

const key = (p: Proposal) => `${p.workId}:${p.seriesId}`;
const known = new Set(proposals.map(key));
for (const k of excluded) if (!known.has(k)) throw new Error(`--exclude ${k} matches no proposal; nothing done`);
for (const p of proposals) {
  const mark = excluded.has(key(p)) ? " [excluded]" : "";
  console.log(`${key(p)} ${p.seriesId} ${p.workId} ${p.kind} "${p.series}" "${p.title}" [${p.reason}]${mark}`);
}
console.log(`\nskipped (list not cached): ${skipped.length}`);
for (const s of skipped) console.log(`  ${s}`);
const counts = new Map<string, number>();
for (const p of proposals) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
console.log(`\nproposals: ${proposals.length} (${[...counts].map(([k, n]) => `${k} ${n}`).join(", ")})`);

if (apply) {
  const toApply = proposals.filter((p) => !excluded.has(key(p)));
  db.transaction(() => {
    for (const p of toApply) setSeriesKind(db, p.seriesId, p.workId, p.kind);
  });
  console.log(`\napplied ${toApply.length} (excluded ${proposals.length - toApply.length})`);
  for (const p of toApply) console.log(`  ${p.seriesId} ${p.workId} ${p.kind} "${p.title}"`);
}
