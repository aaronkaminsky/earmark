import type { SeriesMember } from "../providers/types";
import { matchKey, stripParentheticals } from "./normalize";
import type { CollectionStory } from "./series-contents";
import { numberLinePosition } from "./series-groups";
import type { SeriesKind } from "./series-kinds";

export type LibraryWork = {
  workId: number; title: string; author: string | null; position: number | null; status: string | null;
  /** The work's identity link (external_id provider 'hardcover'). */
  linkedBookId: string | null;
  /** The Hardcover book this work's first ISBN resolved to, from the cached lookup. */
  isbnBookId: string | null;
  /** The cached ISBN lookup lists this series among the book's series, even if not as a numbered entry. */
  inHardcoverList: boolean;
  /** The user's answer on this work: true or false overrides Hardcover's flags, null follows them. */
  collection: boolean | null;
  /** The kind the user gave this membership; null keeps Hardcover's placement. */
  kind: SeriesKind | null;
  /** Hardcover book ids the user said this work is not; never paired with. */
  rejected?: readonly string[];
  /** The user chose to keep this work's number against the Hardcover one it paired with. */
  kept?: { bookId: string; position: number } | null;
  /** The user said it is fine that Hardcover's list does not have this work. */
  unlistedOk?: boolean;
  /** The work's other series, by name. */
  alsoIn?: { seriesId: number; name: string; position: number | null }[];
  /** Whether the book is still to come; null when the library has no flag, date or year to say. */
  unpublished?: boolean | null;
  /** The work's first ISBN. */
  isbn?: string | null;
};
export type ReleaseRef = { id: number; matchKey: string; state: "new" | "seen" | "added" | "dismissed" };

export type CompareRow =
  | { kind: "owned"; member: SeriesMember; work: LibraryWork; via: "link"; positionDiffers: boolean }
  | { kind: "assumed"; member: SeriesMember; work: LibraryWork; via: "isbn" | "title" | "position" }
  | { kind: "duplicate"; member: SeriesMember; works: LibraryWork[] }
  | { kind: "missing"; member: SeriesMember; release: ReleaseRef | null }
  | { kind: "dismissed"; member: SeriesMember; release: ReleaseRef }
  | { kind: "contained"; member: SeriesMember; collection: LibraryWork; nested: boolean }
  | { kind: "typed"; member: SeriesMember; collection: LibraryWork; story: CollectionStory };

/** extras: not in Hardcover's list at all. inList: in its list, but not one of the numbered entries. */
export type Comparison = { rows: CompareRow[]; extras: LibraryWork[]; inList: LibraryWork[] };

/**
 * Of a work's Hardcover links, the one that is a visible member of this list, else a fallback
 * (hidden or tag-only) member, else its first link.
 */
export function inListLink(
  links: string[], memberIds: ReadonlySet<string>, fallbackIds: ReadonlySet<string> = new Set(),
): string | null {
  return links.find((v) => memberIds.has(v)) ?? links.find((v) => fallbackIds.has(v)) ?? links[0] ?? null;
}

type Via = "link" | "isbn" | "title" | "position";

// Unpositioned last; two nulls give Infinity - Infinity = NaN, which is falsy, so the title decides.
function byPositionThenTitle<T>(pos: (x: T) => number | null, title: (x: T) => string) {
  return (a: T, b: T) => (pos(a) ?? Infinity) - (pos(b) ?? Infinity) || title(a).localeCompare(title(b));
}

function titleKeys(title: string, author: string | null): Set<string> {
  const keys = new Set([matchKey(title, author ?? undefined)]);
  const stripped = stripParentheticals(title);
  if (stripped !== title) keys.add(matchKey(stripped, author ?? undefined));
  return keys;
}

/**
 * Pairs a series' library works with Hardcover's canonical members. A work pairs with at most one
 * member: by identity first (its link, else its ISBN's book), then by title to the first member in
 * canonical order, and by position only as a last resort for a work with no identity at all. A
 * work with an identity never claims a position, so a mis-positioned book cannot hide a missing one.
 * A story pairs by position using its in-between number. fallback: members that are not shown
 * (hidden or tag-only) but must still pair, so an owned one is never lost. Every work pairs with
 * the visible members first (identity, title, number); only a work still unclaimed then pairs with
 * the fallback ones (identity, then title, never number), so a link or ISBN pointing at a hidden
 * edition cannot take a book away from its visible row. Each fallback member gets a row too, after
 * the visible ones.
 */
export function compareSeries(
  members: SeriesMember[], works: LibraryWork[], releases: ReleaseRef[], fallback: SeriesMember[] = [],
): Comparison {
  const sort = (list: SeriesMember[]) => [...list].sort(byPositionThenTitle(numberLinePosition, (x) => x.title));
  const visible = sort(members);
  const visibleIds = new Set(visible.map((x) => x.externalId));
  const hidden = sort(fallback.filter((x) => !visibleIds.has(x.externalId)));
  const ordered = [...visible, ...hidden];
  const claims = new Map<string, { work: LibraryWork; via: Via }[]>(ordered.map((x) => [x.externalId, []]));
  const claimed = new Set<number>();
  const rejects = (work: LibraryWork, memberId: string) => !!work.rejected?.includes(memberId);
  const claim = (memberId: string, work: LibraryWork, via: Via) => {
    claims.get(memberId)!.push({ work, via });
    claimed.add(work.workId);
  };
  const pairByIdentity = (ids: ReadonlySet<string>) => {
    for (const work of works) {
      if (claimed.has(work.workId)) continue;
      const linked = work.linkedBookId && ids.has(work.linkedBookId) && !rejects(work, work.linkedBookId) ? work.linkedBookId : null;
      const byIsbn = !linked && work.isbnBookId && ids.has(work.isbnBookId) && !rejects(work, work.isbnBookId) ? work.isbnBookId : null;
      if (linked) claim(linked, work, "link");
      else if (byIsbn) claim(byIsbn, work, "isbn");
    }
  };
  const pairByTitle = (list: SeriesMember[]) => {
    for (const work of works) {
      if (claimed.has(work.workId)) continue;
      const keys = titleKeys(work.title, work.author);
      const member = list.find((x) => !rejects(work, x.externalId) && [...titleKeys(x.title, x.authors[0] ?? null)].some((k) => keys.has(k)));
      if (member) claim(member.externalId, work, "title");
    }
  };

  pairByIdentity(visibleIds);
  pairByTitle(visible);
  for (const member of visible) {
    const no = numberLinePosition(member);
    if (no == null || claims.get(member.externalId)!.length) continue;
    const work = works.find((x) => !claimed.has(x.workId) && !x.linkedBookId && !x.isbnBookId && x.position === no
      && !rejects(x, member.externalId));
    if (work) claim(member.externalId, work, "position");
  }
  pairByIdentity(new Set(hidden.map((x) => x.externalId)));
  pairByTitle(hidden);

  const releaseByKey = new Map(releases.map((r) => [r.matchKey, r]));
  const rows: CompareRow[] = ordered.map((member) => {
    const hits = claims.get(member.externalId)!;
    if (hits.length > 1) return { kind: "duplicate", member, works: hits.map((h) => h.work) };
    if (hits.length === 1) {
      const { work, via } = hits[0];
      return via === "link"
        ? { kind: "owned", member, work, via, positionDiffers: member.position != null && work.position !== member.position }
        : { kind: "assumed", member, work, via };
    }
    const release = releaseByKey.get(matchKey(member.title, member.authors[0]));
    if (release?.state === "dismissed") return { kind: "dismissed", member, release };
    return { kind: "missing", member, release: release && (release.state === "new" || release.state === "seen") ? release : null };
  });
  const unclaimed = works.filter((x) => !claimed.has(x.workId))
    .sort(byPositionThenTitle((x) => x.position, (x) => x.title));
  return { rows, extras: unclaimed.filter((x) => !x.inHardcoverList), inList: unclaimed.filter((x) => x.inHardcoverList) };
}
