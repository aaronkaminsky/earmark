import type { SeriesMember } from "../providers/types";
import type { CompareRow, LibraryWork } from "./series-compare";
import type { GroupedComparison, GroupedRows } from "./series-standing";

export const groupKey = (g: Pick<GroupedRows, "kind" | "name">): string => `${g.kind}:${g.name ?? ""}`;

export function findGroup(gc: GroupedComparison, key: string): GroupedRows | null {
  return gc.groups.find((g) => groupKey(g) === key) ?? null;
}

export function rowWorks(row: CompareRow): LibraryWork[] {
  if (row.kind === "owned" || row.kind === "assumed") return [row.work];
  if (row.kind === "duplicate") return row.works;
  return [];
}

const UNFINISHED = new Set(["want_to_read", "in_progress"]);

/** The unfinished works from the group's first row through the row for bookId; null when no row has it. */
export function markReadUpTo(group: GroupedRows, bookId: string): LibraryWork[] | null {
  const anchor = group.rows.findIndex((r) => r.member.externalId === bookId);
  if (anchor < 0) return null;
  const seen = new Set<number>();
  const out: LibraryWork[] = [];
  for (const row of group.rows.slice(0, anchor + 1)) {
    for (const w of rowWorks(row)) {
      if (seen.has(w.workId) || !(w.status == null || UNFINISHED.has(w.status))) continue;
      seen.add(w.workId);
      out.push(w);
    }
  }
  return out;
}

export function missingMembers(group: GroupedRows): SeriesMember[] {
  return group.rows.flatMap((r) => (r.kind === "missing" ? [r.member] : []));
}
