import type { CompareRow, LibraryWork } from "./series-compare";
import type { GroupedMember, GroupKind } from "./series-groups";
import { tally, type GroupedComparison } from "./series-standing";

/** Collection workId to the Hardcover book ids (series members) it contains. */
export type CollectionContents = Readonly<Record<number, readonly string[]>>;

/** Collection workId to the stories typed in for it. */
export type CollectionStory = { id: number; title: string; position: number | null };
export type CollectionStories = Readonly<Record<number, readonly CollectionStory[]>>;

type Collection = { work: LibraryWork; rowId: string; group: GroupKind; groupName: string | null };

const asGrouped = (row: CompareRow) => row.member as GroupedMember;
const withTags = (row: CompareRow, titles: string[]): CompareRow => {
  const member = asGrouped(row);
  const tags = [...new Set([...member.tags, ...titles.map((t) => `also in ${t}`)])];
  const tagged: GroupedMember = { ...member, tags };
  return { ...row, member: tagged } as CompareRow;
};
export const isCollection = (work: LibraryWork, member: GroupedMember): boolean =>
  work.collection ?? (member.compilation || member.anthology);
/** The user's answer decides the "collection" tag; without one, Hardcover's stands. */
const tagCollection = (row: CompareRow): CompareRow => {
  if ((row.kind !== "owned" && row.kind !== "assumed") || row.work.collection == null) return row;
  const member = asGrouped(row);
  const on = row.work.collection;
  if (member.tags.includes("collection") === on) return row;
  const retagged: GroupedMember = { ...member, tags: on ? [...member.tags, "collection"] : member.tags.filter((t) => t !== "collection") };
  return { ...row, member: retagged } as CompareRow;
};
const byGroupPosition = (a: CompareRow, b: CompareRow) =>
  (asGrouped(a).groupPosition ?? Infinity) - (asGrouped(b).groupPosition ?? Infinity)
  || a.member.title.localeCompare(b.member.title);

/**
 * Marks the stories that owned collections contain. A missing or dismissed member ticked in a
 * collection becomes a contained row (the first collection in page order takes it, others become
 * "also in" tags); an owned or assumed one keeps its row and gets the tags. Outside the main group,
 * a contained row moves to sit directly under its collection. Groups are re-tallied.
 */
export function applyContents(
  gc: GroupedComparison, contents: CollectionContents, stories: CollectionStories = {},
): GroupedComparison {
  const tagged = gc.groups.map((g) => ({ ...g, rows: g.rows.map(tagCollection) }));
  const collections: Collection[] = [];
  for (const g of tagged) {
    for (const row of g.rows) {
      if (row.kind !== "owned" && row.kind !== "assumed" && row.kind !== "duplicate") continue;
      const works = row.kind === "duplicate" ? row.works : [row.work];
      for (const work of works) {
        if (isCollection(work, asGrouped(row)) && (contents[work.workId] || stories[work.workId]?.length)) {
          collections.push({ work, rowId: row.member.externalId, group: g.kind, groupName: asGrouped(row).groupName });
        }
      }
    }
  }
  const holding = (memberId: string) => collections.filter((c) => contents[c.work.workId]?.includes(memberId));

  const nestedUnder = new Map<string, CompareRow[]>();
  const rewritten = tagged.map((g) => ({
    ...g,
    rows: g.rows.flatMap((row): CompareRow[] => {
      const found = holding(row.member.externalId);
      if (!found.length) return [row];
      if (row.kind === "missing" || row.kind === "dismissed") {
        const [first, ...rest] = found;
        const contained = withTags(
          { kind: "contained", member: row.member, collection: first.work, nested: false }, rest.map((c) => c.work.title),
        );
        const nested = first.group !== "main" && g.kind !== "main";
        if (!nested) return [contained];
        const list = nestedUnder.get(first.rowId) ?? [];
        list.push({ ...contained, nested: true } as CompareRow);
        nestedUnder.set(first.rowId, list);
        return [];
      }
      if (row.kind === "owned" || row.kind === "assumed") {
        const others = found.filter((c) => c.work.workId !== row.work.workId);
        return [others.length ? withTags(row, others.map((c) => c.work.title)) : row];
      }
      return [row];
    }),
  }));

  for (const c of collections) {
    if (c.group === "main") continue;
    for (const story of stories[c.work.workId] ?? []) {
      const member: GroupedMember = {
        externalId: `typed:${story.id}`, title: story.title, position: null, authors: [], releaseDate: null, releaseYear: null,
        group: c.group, groupName: c.groupName, groupPosition: story.position, tags: [], compilation: false, anthology: false,
      };
      const list = nestedUnder.get(c.rowId) ?? [];
      list.push({ kind: "typed", member, collection: c.work, story });
      nestedUnder.set(c.rowId, list);
    }
  }

  const groups = rewritten.map((g) => tally(g.kind, g.name, g.rows.flatMap((row) => {
    const under = nestedUnder.get(row.member.externalId);
    const isCollection = row.kind === "owned" || row.kind === "assumed" || row.kind === "duplicate";
    return isCollection && under ? [row, ...under.sort(byGroupPosition)] : [row];
  }))).filter((g) => g.rows.length > 0);
  return { ...gc, groups, contents, stories };
}

/**
 * The row's work when the row gets a Contents button: an owned or assumed compilation, anthology or
 * user-flagged collection whose member is grouped outside the main group. Otherwise null.
 */
export function contentsWork(row: CompareRow): LibraryWork | null {
  if (row.kind !== "owned" && row.kind !== "assumed") return null;
  const m = asGrouped(row);
  if (m.group === "main" || !isCollection(row.work, m)) return null;
  return row.work;
}

/** The other claimed collections whose contents include this owned or assumed row's member, in page order. */
export function holdingCollections(gc: GroupedComparison, row: CompareRow): LibraryWork[] {
  if (row.kind !== "owned" && row.kind !== "assumed") return [];
  const found: LibraryWork[] = [];
  for (const g of gc.groups) {
    for (const r of g.rows) {
      if (r.kind !== "owned" && r.kind !== "assumed" && r.kind !== "duplicate") continue;
      for (const work of r.kind === "duplicate" ? r.works : [r.work]) {
        if (work.workId !== row.work.workId && gc.contents[work.workId]?.includes(row.member.externalId)) found.push(work);
      }
    }
  }
  return found;
}
