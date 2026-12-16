import { getDb } from "../app/db/client.server";
import type { GroupedMember } from "../app/lib/series-groups";
import type { SeriesKind } from "../app/lib/series-kinds";
import { loadComparison } from "../app/lib/series-compare.server";
import { setSeriesKind } from "../app/lib/series.server";
import { getSeriesSource } from "../app/providers/index.server";

// Sets each unnumbered, unkinded membership's kind from Hardcover's grouping of its series.
// Dry run by default; --apply [--exclude=workId:seriesId,...] applies all the others.
const apply = process.argv.includes("--apply");
const excludeArg = process.argv.find((a) => a.startsWith("--exclude="));
const excluded = new Set((excludeArg?.slice("--exclude=".length) ?? "").split(",").filter(Boolean));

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
for (const p of proposals) {
  const mark = excluded.has(key(p)) ? " [excluded]" : "";
  console.log(`${p.seriesId} ${p.workId} ${p.kind} "${p.series}" "${p.title}" [${p.reason}]${mark}`);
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
