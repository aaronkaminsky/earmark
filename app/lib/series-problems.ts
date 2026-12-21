import type { CompareRow, LibraryWork } from "./series-compare";
import type { GroupedMember } from "./series-groups";

export type Problem =
  | { kind: "numbers"; yours: number | null; theirs: number }
  | { kind: "guessed"; via: "isbn" | "title" | "position" }
  | { kind: "duplicate" }
  | { kind: "unlisted"; inList: boolean };

/**
 * A row moved into Other from hidden or tag-only: its member isn't a visible entry of the list, so
 * member-bound actions (Link, Use N) don't apply.
 */
export function isRescued(row: CompareRow): boolean {
  return (row.member as GroupedMember).rescued === true;
}

/** The user chose to keep this work's number against the Hardcover number of the member it is paired with. */
export function keptApplies(row: CompareRow): boolean {
  if (row.kind !== "owned" && row.kind !== "assumed") return false;
  const kept = row.work.kept;
  return kept != null && kept.bookId === row.member.externalId && kept.position === row.member.position;
}

export function rowProblem(row: CompareRow): Problem | null {
  if (row.kind === "owned" && row.positionDiffers && !isRescued(row) && !keptApplies(row)) {
    return { kind: "numbers", yours: row.work.position, theirs: row.member.position! };
  }
  if (row.kind === "assumed") return { kind: "guessed", via: row.via };
  if (row.kind === "duplicate") return { kind: "duplicate" };
  return null;
}

export function unlistedProblem(work: LibraryWork): Problem | null {
  return work.unlistedOk ? null : { kind: "unlisted", inList: work.inHardcoverList };
}
