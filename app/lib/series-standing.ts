import type { SeriesMember } from "../providers/types";
import type { CollectionContents, CollectionStories } from "./series-contents";
import type { CompareRow, Comparison, LibraryWork } from "./series-compare";
import type { GroupedMember, GroupKind, HiddenReason, SeriesGrouping, TrackMode } from "./series-groups";

/** read: rows whose work is done; total: rows not dismissed. */
export type GroupedRows = { kind: GroupKind; name: string | null; rows: CompareRow[]; read: number; total: number };
export type GroupedComparison = {
  groups: GroupedRows[]; extras: LibraryWork[]; inList: LibraryWork[];
  hidden: { bookId: string; title: string; reason: HiddenReason }[]; trackMode: TrackMode;
  /** Collection workId to the Hardcover book ids it holds, as applied by applyContents. */
  contents: CollectionContents;
  /** Collection workId to the stories typed in for it. */
  stories: CollectionStories;
};
export type NextUp = {
  main: { title: string; workId: number | null } | null;
  also: { title: string; workId: number | null; groupName: string } | null;
};

const DONE = new Set(["read", "abandoned", "excluded"]);
const isDoneWork = (w: LibraryWork) => w.status != null && DONE.has(w.status);

function isDone(row: CompareRow): boolean {
  if (row.kind === "owned" || row.kind === "assumed") return isDoneWork(row.work);
  if (row.kind === "duplicate") return row.works.some(isDoneWork);
  if (row.kind === "contained" || row.kind === "typed") return isDoneWork(row.collection);
  return false;
}

export function tally(kind: GroupKind, name: string | null, rows: CompareRow[]): GroupedRows {
  const counted = rows.filter((r) => r.kind !== "dismissed");
  return { kind, name, rows, read: counted.filter(isDone).length, total: counted.length };
}

/** Every row of every group, in group order. */
export function allRows(gc: GroupedComparison): CompareRow[] {
  return gc.groups.flatMap((g) => g.rows);
}

/**
 * Sorts the comparison's rows into the grouping's groups, in its order. A hidden or tag-only member
 * that a library work claims is never lost: its row goes to the other group, tagged with why it was
 * hidden (or "anthology"). Unclaimed, a hidden member is listed in hidden and a tag-only one is dropped.
 */
export function groupComparison(grouping: SeriesGrouping, cmp: Comparison, trackMode: TrackMode): GroupedComparison {
  const rowById = new Map(cmp.rows.map((r) => [r.member.externalId, r]));
  const withMember = (row: CompareRow, member: GroupedMember) => ({ ...row, member }) as CompareRow;
  const claimedRow = (m: SeriesMember) => {
    const row = rowById.get(m.externalId);
    return row && (row.kind === "owned" || row.kind === "assumed" || row.kind === "duplicate") ? row : null;
  };
  const asOther = (m: SeriesMember, tag: string): GroupedMember =>
    ({ ...m, position: null, group: "other", groupName: null, groupPosition: null, tags: [tag], rescued: true,
      compilation: false, anthology: tag === "anthology" });

  const strays: CompareRow[] = [];
  const hidden: GroupedComparison["hidden"] = [];
  for (const h of grouping.hidden) {
    const row = claimedRow(h.member);
    if (row) strays.push(withMember(row, asOther(h.member, h.reason)));
    else hidden.push({ bookId: h.member.externalId, title: h.member.title, reason: h.reason });
  }
  for (const t of grouping.tagged) {
    const row = claimedRow(t);
    if (row) strays.push(withMember(row, asOther(t, "anthology")));
  }
  strays.sort((a, b) => a.member.title.localeCompare(b.member.title));

  const groups = grouping.groups.map((g) => ({
    kind: g.kind, name: g.name,
    rows: g.members.flatMap((m) => {
      const row = rowById.get(m.externalId);
      return row ? [withMember(row, m)] : [];
    }),
  }));
  if (strays.length) {
    const other = groups.find((g) => g.kind === "other");
    if (other) other.rows.push(...strays);
    else groups.push({ kind: "other", name: null, rows: strays });
  }
  return {
    groups: groups.map((g) => tally(g.kind, g.name, g.rows)),
    extras: cmp.extras, inList: cmp.inList, hidden, trackMode, contents: {}, stories: {},
  };
}

function ref(row: CompareRow): { title: string; workId: number | null } {
  if (row.kind === "contained" || row.kind === "typed") return { title: row.collection.title, workId: row.collection.workId };
  const workId = row.kind === "owned" || row.kind === "assumed" ? row.work.workId
    : row.kind === "duplicate" ? row.works[0].workId : null;
  return { title: row.member.title, workId };
}

/** A group's heading on the series page. */
export function groupLabel(g: Pick<GroupedRows, "kind" | "name">): string {
  if (g.kind === "main") return "Main series";
  if (g.kind === "spinoff") return `Spinoff: ${g.name}`;
  if (g.kind === "stories") return "Short stories & novellas";
  return "Other books in this world";
}

export type StandingRow = { row: CompareRow; group: GroupedRows };

/**
 * main: the main series' next book (the first unread after the last read one, else the first unread).
 * also: once the main series is all done, the first unread book in the other groups, in their order.
 * Each comes with the group it was found in.
 */
export function standingRows(gc: GroupedComparison): { main: StandingRow | null; also: StandingRow | null } {
  const live = (g: GroupedRows) => g.rows.filter((r) => r.kind !== "dismissed");
  const mainGroup = gc.groups.find((g) => g.kind === "main");
  const mainRows = mainGroup ? live(mainGroup) : [];
  const lastDone = mainRows.map(isDone).lastIndexOf(true);
  const next = mainRows.slice(lastDone + 1).find((r) => !isDone(r)) ?? mainRows.find((r) => !isDone(r));
  if (next) return { main: { row: next, group: mainGroup! }, also: null };
  if (lastDone < 0) return { main: null, also: null };
  for (const g of gc.groups) {
    if (g.kind === "main") continue;
    const row = live(g).find((r) => !isDone(r));
    if (row) return { main: null, also: { row, group: g } };
  }
  return { main: null, also: null };
}

/** The standing as titles and work ids. */
export function seriesStanding(gc: GroupedComparison): NextUp {
  const { main, also } = standingRows(gc);
  return {
    main: main ? ref(main.row) : null,
    also: also ? { ...ref(also.row), groupName: groupLabel(also.group) } : null,
  };
}

/** A standing row's title and work id, as seriesStanding reports them. */
export const standingRef = ref;

/** The library status of the work a standing row points at, if any. */
export function standingStatus(row: CompareRow): string | null {
  if (row.kind === "owned" || row.kind === "assumed") return row.work.status;
  if (row.kind === "duplicate") return row.works[0].status;
  if (row.kind === "contained" || row.kind === "typed") return row.collection.status;
  return null;
}
