import type { SeriesMember } from "../providers/types";
import { matchKey, stripParentheticals } from "./normalize";
import { numberLinePosition } from "./series-groups";

export type LibraryWork = {
  workId: number; title: string; author: string | null; position: number | null; status: string | null;
  /** The work's identity link (external_id provider 'hardcover'). */
  linkedBookId: string | null;
  /** The Hardcover book this work's first ISBN resolved to, from the cached lookup. */
  isbnBookId: string | null;
  /** The cached ISBN lookup lists this series among the book's series, even if not as a numbered entry. */
  inHardcoverList: boolean;
};
export type ReleaseRef = { id: number; matchKey: string; state: "new" | "seen" | "added" | "dismissed" };

export type CompareRow =
  | { kind: "owned"; member: SeriesMember; work: LibraryWork; via: "link"; positionDiffers: boolean }
  | { kind: "assumed"; member: SeriesMember; work: LibraryWork; via: "isbn" | "title" | "position" }
  | { kind: "duplicate"; member: SeriesMember; works: LibraryWork[] }
  | { kind: "missing"; member: SeriesMember; release: ReleaseRef | null }
  | { kind: "dismissed"; member: SeriesMember; release: ReleaseRef };

/** extras: not in Hardcover's list at all. inList: in its list, but not one of the numbered entries. */
export type Comparison = { rows: CompareRow[]; extras: LibraryWork[]; inList: LibraryWork[] };

/** Of a work's Hardcover links, the one that is a member of this list (else its first link). */
export function inListLink(links: string[], memberIds: ReadonlySet<string>): string | null {
  return links.find((v) => memberIds.has(v)) ?? links[0] ?? null;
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
 * (hidden or tag-only) but must still pair, so an owned one is never lost; every visible member
 * comes first in title matching. Each fallback member gets a row too, after the visible ones.
 */
export function compareSeries(
  members: SeriesMember[], works: LibraryWork[], releases: ReleaseRef[], fallback: SeriesMember[] = [],
): Comparison {
  const sort = (list: SeriesMember[]) => [...list].sort(byPositionThenTitle(numberLinePosition, (x) => x.title));
  const visibleIds = new Set(members.map((x) => x.externalId));
  const ordered = [...sort(members), ...sort(fallback.filter((x) => !visibleIds.has(x.externalId)))];
  const memberIds = new Set(ordered.map((x) => x.externalId));
  const claims = new Map<string, { work: LibraryWork; via: Via }[]>(ordered.map((x) => [x.externalId, []]));
  const claimed = new Set<number>();
  const claim = (memberId: string, work: LibraryWork, via: Via) => {
    claims.get(memberId)!.push({ work, via });
    claimed.add(work.workId);
  };

  for (const work of works) {
    const linked = work.linkedBookId && memberIds.has(work.linkedBookId) ? work.linkedBookId : null;
    const byIsbn = !linked && work.isbnBookId && memberIds.has(work.isbnBookId) ? work.isbnBookId : null;
    if (linked) claim(linked, work, "link");
    else if (byIsbn) claim(byIsbn, work, "isbn");
  }
  for (const work of works) {
    if (claimed.has(work.workId)) continue;
    const keys = titleKeys(work.title, work.author);
    const member = ordered.find((x) => [...titleKeys(x.title, x.authors[0] ?? null)].some((k) => keys.has(k)));
    if (member) claim(member.externalId, work, "title");
  }
  for (const member of ordered) {
    const no = numberLinePosition(member);
    if (no == null || claims.get(member.externalId)!.length) continue;
    const work = works.find((x) => !claimed.has(x.workId) && !x.linkedBookId && !x.isbnBookId && x.position === no);
    if (work) claim(member.externalId, work, "position");
  }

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
