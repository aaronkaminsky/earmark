import type { SeriesMember } from "../providers/types";
import type { CollectionContents, CollectionStories } from "./series-contents";
import type { CompareRow, Comparison, LibraryWork } from "./series-compare";
import type { GroupedMember, GroupKind, HiddenReason, SeriesGrouping, TrackMode } from "./series-groups";
import { keptApplies } from "./series-problems";

/** read: rows whose work is done; total: rows not dismissed. */
export type GroupedRows = {
  kind: GroupKind; name: string | null; rows: CompareRow[]; read: number; total: number;
  /** Works the user gave this group's kind that are not (numbered) entries of Hardcover's list; counted in read/total. */
  unlisted: LibraryWork[];
};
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

export function tally(kind: GroupKind, name: string | null, rows: CompareRow[], unlisted: LibraryWork[] = []): GroupedRows {
  const counted = rows.filter((r) => r.kind !== "dismissed");
  return {
    kind, name, rows, unlisted,
    read: counted.filter(isDone).length + unlisted.filter(isDoneWork).length, total: counted.length + unlisted.length,
  };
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

const KIND_ORDER: GroupKind[] = ["main", "spinoff", "stories", "other"];

/**
 * Places each book the user gave a kind into the group of that kind. An owned or assumed row (a
 * rescued stray included) moves out of a group of another kind; a user "spinoff" goes to an unnamed
 * spinoff group after the Hardcover-named ones. A row whose kept number applies is re-placed in its own group the same way. Moved rows are placed among the target's own rows by
 * library position (after the numbered rows when unnumbered), ties by Hardcover release year, then title. An extra or inList work
 * leaves those lists for its kind's group's unlisted (main when it has none). Missing target groups are created in
 * main, spinoff, stories, other order; a group emptied by moves is dropped. Re-tallies.
 */
const workOfRow = (r: CompareRow) => (r.kind === "owned" || r.kind === "assumed" ? r.work : null);
const isNestedRow = (r: CompareRow) => r.kind === "typed" || (r.kind === "contained" && r.nested);

/**
 * A row's number in its group. A book the user placed themselves (gave it a kind) has only their number, since
 * Hardcover's may belong to another group or line. Otherwise Hardcover's, or the user's where Hardcover has none.
 * The series page shows it in the # column and orders by it.
 */
export function rowNumber(r: CompareRow): number | null {
  const w = workOfRow(r);
  if (w?.kind != null) return w.position;
  if (w && keptApplies(r)) return w.position;
  return (r.member as GroupedMember).groupPosition ?? r.member.position ?? w?.position ?? null;
}

/** A group's books in reading order: its rows, with the books Hardcover doesn't list placed among them by number. */
export type GroupEntry = { kind: "row"; row: CompareRow } | { kind: "unlisted"; work: LibraryWork };

export function entryNumber(e: GroupEntry): number | null {
  return e.kind === "row" ? rowNumber(e.row) : e.work.position;
}

/** Places each unlisted work before the first (non-nested) item numbered after it; an unnumbered one goes last. */
export function placeUnlisted<T>(items: T[], rowOf: (t: T) => CompareRow, unlisted: LibraryWork[]):
  ({ kind: "row"; item: T } | { kind: "unlisted"; work: LibraryWork })[] {
  const out: ({ kind: "row"; item: T } | { kind: "unlisted"; work: LibraryWork })[] = items.map((item) => ({ kind: "row" as const, item }));
  const sorted = [...unlisted].sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || a.title.localeCompare(b.title));
  for (const work of sorted) {
    const no = work.position;
    const at = no == null ? -1 : out.findIndex((e) => e.kind === "row" && !isNestedRow(rowOf(e.item)) && (rowNumber(rowOf(e.item)) ?? Infinity) > no);
    out.splice(at < 0 ? out.length : at, 0, { kind: "unlisted", work });
  }
  return out;
}

export function groupEntries(g: GroupedRows): GroupEntry[] {
  return placeUnlisted(g.rows, (r) => r, g.unlisted).map((e) => (e.kind === "row" ? { kind: "row", row: e.item } : e));
}

export function applyKinds(gc: GroupedComparison): GroupedComparison {
  type Draft = { kind: GroupKind; name: string | null; rows: CompareRow[]; unlisted: LibraryWork[]; touched: boolean };
  const drafts: Draft[] = gc.groups.map((g) => ({ kind: g.kind, name: g.name, rows: g.rows, unlisted: [...g.unlisted], touched: false }));
  const target = (kind: GroupKind): Draft => {
    const found = drafts.find((d) => d.kind === kind && d.name === null);
    if (found) return found;
    const created: Draft = { kind, name: null, rows: [], unlisted: [], touched: false };
    const rank = KIND_ORDER.indexOf(kind);
    let at = drafts.findIndex((d) => KIND_ORDER.indexOf(d.kind) > rank);
    if (at < 0) at = drafts.length;
    drafts.splice(at, 0, created);
    return created;
  };
  const workOf = (r: CompareRow) => (r.kind === "owned" || r.kind === "assumed" ? r.work : null);
  // A collection's nested contained and typed rows follow it, so they travel as one unit.
  const nestedOf = (rows: CompareRow[], workId: number) => rows.filter((r) =>
    (r.kind === "typed" || (r.kind === "contained" && r.nested)) && r.collection.workId === workId);
  const isNested = isNestedRow;
  const moved = new Map<Draft, CompareRow[][]>();
  for (const d of [...drafts]) {
    const leaving = new Set<CompareRow>();
    const units: { target: Draft; unit: CompareRow[] }[] = [];
    for (const row of d.rows) {
      const kind = workOf(row)?.kind ?? null;
      const elsewhere = kind != null && kind !== d.kind;
      if (!elsewhere && !keptApplies(row)) continue;
      const unit = [row, ...nestedOf(d.rows, workOf(row)!.workId)];
      unit.forEach((r) => leaving.add(r));
      units.push({ target: elsewhere ? target(kind) : d, unit });
      if (elsewhere) d.touched = true;
    }
    for (const { target: t, unit } of units) moved.set(t, [...(moved.get(t) ?? []), unit]);
    d.rows = d.rows.filter((r) => !leaving.has(r));
  }
  for (const [t, units] of moved) {
    t.rows = [...t.rows];
    const lead = (u: CompareRow[]) => u[0];
    units.sort((a, b) =>
      (rowNumber(lead(a)) ?? Infinity) - (rowNumber(lead(b)) ?? Infinity)
      || (lead(a).member.releaseYear ?? Infinity) - (lead(b).member.releaseYear ?? Infinity)
      || lead(a).member.title.localeCompare(lead(b).member.title));
    // Each unit goes before the first of the target's own numbered-or-not rows that comes after it: a
    // numbered unit before the first row with a higher number or none; an unnumbered one at the end.
    for (const unit of units) {
      const no = rowNumber(lead(unit));
      const at = t.rows.findIndex((r) => !isNested(r) && (no == null ? false : (rowNumber(r) ?? Infinity) > no));
      t.rows.splice(at < 0 ? t.rows.length : at, 0, ...unit);
    }
  }
  for (const w of [...gc.extras, ...gc.inList]) target(w.kind ?? "main").unlisted.push(w);
  const groups = drafts.filter((d) => !(d.touched && d.rows.length === 0 && d.unlisted.length === 0))
    .map((d) => tally(d.kind, d.name, d.rows, d.unlisted));
  return {
    ...gc, groups, extras: [], inList: [],
  };
}

function ref(e: GroupEntry): { title: string; workId: number | null } {
  if (e.kind === "unlisted") return { title: e.work.title, workId: e.work.workId };
  const row = e.row;
  if (row.kind === "contained" || row.kind === "typed") return { title: row.collection.title, workId: row.collection.workId };
  const workId = row.kind === "owned" || row.kind === "assumed" ? row.work.workId
    : row.kind === "duplicate" ? row.works[0].workId : null;
  return { title: row.member.title, workId };
}

/** The groups to show: not one whose books are all dismissed, which are listed apart. */
export const shownGroups = (gc: GroupedComparison): GroupedRows[] => gc.groups.filter((g) => g.total > 0);

/** A group's heading on the series page. */
export function groupLabel(g: Pick<GroupedRows, "kind" | "name">): string {
  if (g.kind === "main") return "Main series";
  if (g.kind === "spinoff") return g.name ? `Spinoff: ${g.name}` : "Side stories";
  if (g.kind === "stories") return "Short stories & novellas";
  return "Other books in this world";
}

export type StandingRow = { entry: GroupEntry; group: GroupedRows };

const entryDone = (e: GroupEntry) => (e.kind === "row" ? isDone(e.row) : isDoneWork(e.work));

/**
 * main: the main series' next book (the first unread after the last read one, else the first unread), in the
 * group's reading order, which includes the books Hardcover doesn't list.
 * also: once the main series is all done, the first unread book in the other groups, in their order.
 * Each comes with the group it was found in.
 */
export function standingRows(gc: GroupedComparison): { main: StandingRow | null; also: StandingRow | null } {
  const live = (g: GroupedRows) => groupEntries(g).filter((e) => e.kind === "unlisted" || e.row.kind !== "dismissed");
  const mainGroup = gc.groups.find((g) => g.kind === "main");
  const mainEntries = mainGroup ? live(mainGroup) : [];
  const lastDone = mainEntries.map(entryDone).lastIndexOf(true);
  const next = mainEntries.slice(lastDone + 1).find((e) => !entryDone(e)) ?? mainEntries.find((e) => !entryDone(e));
  if (next) return { main: { entry: next, group: mainGroup! }, also: null };
  if (lastDone < 0) return { main: null, also: null };
  for (const g of gc.groups) {
    if (g.kind === "main") continue;
    const entry = live(g).find((e) => !entryDone(e));
    if (entry) return { main: null, also: { entry, group: g } };
  }
  return { main: null, also: null };
}

/** The standing as titles and work ids. */
export function seriesStanding(gc: GroupedComparison): NextUp {
  const { main, also } = standingRows(gc);
  return {
    main: main ? ref(main.entry) : null,
    also: also ? { ...ref(also.entry), groupName: groupLabel(also.group) } : null,
  };
}

/** A standing entry's title and work id, as seriesStanding reports them. */
export const standingRef = ref;

/** The Hardcover book a standing entry points at, and its cover; none for a book Hardcover doesn't list. */
export function standingMember(e: GroupEntry): { bookId: string | null; coverUrl: string | null } {
  return e.kind === "row" ? { bookId: e.row.member.externalId, coverUrl: e.row.member.coverUrl ?? null } : { bookId: null, coverUrl: null };
}

/** The library status of the work a standing entry points at, if any. */
export function standingStatus(e: GroupEntry): string | null {
  if (e.kind === "unlisted") return e.work.status;
  const row = e.row;
  if (row.kind === "owned" || row.kind === "assumed") return row.work.status;
  if (row.kind === "duplicate") return row.works[0].status;
  if (row.kind === "contained" || row.kind === "typed") return row.collection.status;
  return null;
}
