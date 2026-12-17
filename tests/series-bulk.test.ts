import { describe, expect, it } from "vitest";
import type { CompareRow, LibraryWork } from "../app/lib/series-compare";
import { findGroup, groupKey, markReadUpTo, missingMembers } from "../app/lib/series-bulk";
import type { GroupedComparison, GroupedRows } from "../app/lib/series-standing";
import type { SeriesMember } from "../app/providers/types";

const lw = (workId: number, title: string, status: string | null): LibraryWork => ({
  workId, title, author: null, position: null, status, linkedBookId: null, isbnBookId: null,
  inHardcoverList: false, collection: false, kind: null,
});
const m = (id: string, title: string): SeriesMember =>
  ({ externalId: id, title, authors: [], position: null, releaseDate: null, releaseYear: null });
const owned = (id: string, work: LibraryWork): CompareRow =>
  ({ kind: "owned", member: m(id, work.title), work, via: "link", positionDiffers: false });
const grp = (rows: CompareRow[], kind: GroupedRows["kind"] = "main", name: string | null = null): GroupedRows =>
  ({ kind, name, rows, unlisted: [], read: 0, total: rows.length });
const ids = (ws: LibraryWork[] | null) => ws?.map((w) => w.workId);

describe("groupKey and findGroup", () => {
  it("builds keys", () => {
    expect(groupKey({ kind: "main", name: null })).toBe("main:");
    expect(groupKey({ kind: "spinoff", name: "Khaavren Romances" })).toBe("spinoff:Khaavren Romances");
  });
  it("finds a group by key, null when unknown", () => {
    const main = grp([], "main", null);
    const spin = grp([], "spinoff", "Khaavren Romances");
    const gc = { groups: [main, spin] } as unknown as GroupedComparison;
    expect(findGroup(gc, "spinoff:Khaavren Romances")).toBe(spin);
    expect(findGroup(gc, "main:")).toBe(main);
    expect(findGroup(gc, "spinoff:Nope")).toBeNull();
  });
});

describe("markReadUpTo", () => {
  it("takes unfinished works down to the anchor, in row order, and stops there", () => {
    const g = grp([
      owned("B30", lw(30, "t30", "want_to_read")),
      { kind: "missing", member: m("M", "missing"), release: null },
      { kind: "assumed", member: m("B10", "t10"), work: lw(10, "t10", "in_progress"), via: "title" },
      owned("B20", lw(20, "t20", "read")),
      owned("B40", lw(40, "t40", "want_to_read")),
    ]);
    const got = ids(markReadUpTo(g, "B20"));
    expect(got).toEqual([30, 10]);
    expect(got).not.toContain(40);
    expect(got).not.toContain(20);
  });

  it("skips done statuses and leaves the anchor out", () => {
    const g = grp([
      owned("B1", lw(1, "t1", "abandoned")),
      owned("B2", lw(2, "t2", "excluded")),
      owned("B3", lw(3, "t3", null)),
      owned("B4", lw(4, "t4", "abandoned")),
    ]);
    expect(ids(markReadUpTo(g, "B4"))).toEqual([3]);
  });

  it("dedupes by workId", () => {
    const g = grp([
      { kind: "duplicate", member: m("D", "dup"), works: [lw(5, "t5", "want_to_read"), lw(6, "t6", null)] },
      owned("B5", lw(5, "t5", "want_to_read")),
    ]);
    expect(ids(markReadUpTo(g, "B5"))).toEqual([5, 6]);
  });

  it("ignores contained, typed, missing and dismissed rows", () => {
    const coll = lw(7, "omnibus", "want_to_read");
    const g = grp([
      { kind: "contained", member: m("C", "c"), collection: coll, nested: false },
      { kind: "typed", member: m("T", "t"), collection: coll, story: { title: "s" } as never },
      { kind: "missing", member: m("M", "x"), release: null },
      { kind: "dismissed", member: m("X", "y"), release: { id: 1, matchKey: "k", state: "dismissed" } },
      owned("B8", lw(8, "t8", "in_progress")),
    ]);
    expect(ids(markReadUpTo(g, "B8"))).toEqual([8]);
  });

  it("distinguishes an unknown anchor from an empty set", () => {
    const g = grp([owned("B1", lw(1, "t1", "read")), owned("B2", lw(2, "t2", "read"))]);
    expect(markReadUpTo(g, "nope")).toBeNull();
    expect(markReadUpTo(g, "B2")).toEqual([]);
  });
});

describe("missingMembers", () => {
  it("lists missing members in row order, not dismissed", () => {
    const g = grp([
      { kind: "missing", member: m("M3", "three"), release: null },
      owned("B", lw(1, "t", null)),
      { kind: "dismissed", member: m("M9", "nine"), release: { id: 1, matchKey: "k", state: "dismissed" } },
      { kind: "missing", member: m("M1", "one"), release: null },
    ]);
    expect(missingMembers(g).map((x) => x.externalId)).toEqual(["M3", "M1"]);
  });
});
