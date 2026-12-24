import { expect, test } from "vitest";
import { matchKey } from "../app/lib/normalize";
import { compareSeries, type CompareRow, type LibraryWork, type ReleaseRef } from "../app/lib/series-compare";
import { visibleMembers, type GroupedMember, type GroupKind, type SeriesGrouping } from "../app/lib/series-groups";
import { applyContents, contentsWork, holdingCollections } from "../app/lib/series-contents";
import { applyKinds, groupComparison, readUpTo, seriesStanding, type GroupedComparison } from "../app/lib/series-standing";

let nextId = 100;
const w = (title: string, status: string, o: Partial<LibraryWork> = {}): LibraryWork => ({
  workId: nextId++, title, author: "Group Testauthor", position: null, status,
  linkedBookId: `B-${title}`, isbnBookId: null, inHardcoverList: false, collection: null, kind: null, ...o,
});
const dismissedRelease = (title: string): ReleaseRef => ({ id: 1, matchKey: matchKey(title, "Group Testauthor"), state: "dismissed" });

const gm = (title: string, group: GroupKind, n: number, o: Partial<GroupedMember> = {}): GroupedMember => ({
  externalId: `B-${title}`, title, authors: ["Group Testauthor"], position: group === "main" ? n : null,
  releaseDate: null, releaseYear: 2020, group, groupName: null, groupPosition: n, tags: [],
  compilation: false, anthology: false, ...o,
});
function grouping(): SeriesGrouping {
  return {
    groups: [
      { kind: "main", name: null, members: [gm("M1", "main", 1), gm("M2", "main", 2)] },
      {
        kind: "stories", name: null,
        members: [
          gm("S1", "stories", 1.5), gm("S2", "stories", 2.2), gm("S3", "stories", 2.4),
          gm("C", "stories", 2.5, { compilation: true }), gm("D", "stories", 3.5, { compilation: true }),
        ],
      },
    ],
    hidden: [], tagged: [],
  };
}
function compare(
  works: LibraryWork[], contents: Record<number, string[]> = {}, releases: ReleaseRef[] = [], g: SeriesGrouping = grouping(),
): GroupedComparison {
  const cmp = compareSeries(visibleMembers(g), works, releases, []);
  return applyContents(groupComparison(g, cmp, "volumes"), contents);
}
const rowOf = (gc: GroupedComparison, title: string): CompareRow =>
  gc.groups.flatMap((g) => g.rows).find((r) => r.member.title === title)!;
const titles = (gc: GroupedComparison, kind: GroupKind) => gc.groups.find((g) => g.kind === kind)!.rows.map((r) => r.member.title);
const tagsOf = (r: CompareRow) => (r.member as GroupedMember).tags;
const nestedOf = (r: CompareRow) => (r.kind === "contained" ? r.nested : null);

test("a ticked missing story becomes contained by the owned collection; an unticked one stays missing", () => {
  const c = w("C", "read");
  const gc = compare([c], { [c.workId]: ["B-S2"] });
  const s2 = rowOf(gc, "S2");
  expect(s2.kind).toBe("contained");
  expect(s2.kind === "contained" && s2.collection.workId).toBe(c.workId);
  expect(rowOf(gc, "S3").kind).toBe("missing");
  expect(gc.contents).toEqual({ [c.workId]: ["B-S2"] });
});

test("a dismissed story that is ticked is contained, not dismissed", () => {
  const c = w("C", "read");
  expect(rowOf(compare([c], {}, [dismissedRelease("S1")]), "S1").kind).toBe("dismissed");
  const gc = compare([c], { [c.workId]: ["B-S1"] }, [dismissedRelease("S1")]);
  expect(rowOf(gc, "S1").kind).toBe("contained");
});

test("a collection not in this comparison contains nothing", () => {
  const c = w("C", "read");
  expect(rowOf(compare([c], { 999999: ["B-S2"] }), "S2").kind).toBe("missing");
  expect(rowOf(compare([c], { [c.workId]: ["B-S2"] }), "S2").kind).toBe("contained");
});

test("an owned story also in a collection keeps its row and gets an also-in tag", () => {
  const c = w("C", "read");
  const s1 = w("S1", "read");
  const gc = compare([c, s1], { [c.workId]: ["B-S1", "B-S2"] });
  expect(rowOf(gc, "S1").kind).toBe("owned");
  expect(tagsOf(rowOf(gc, "S1"))).toEqual(["also in C"]);
  expect(rowOf(gc, "S2").kind).toBe("contained");
  expect(tagsOf(rowOf(gc, "S2"))).toEqual([]);
});

test("two collections: the first in page order takes the story, the other becomes a tag", () => {
  // D is created first, so it has the lower workId and the first key, while C is first in page order.
  const d = w("D", "read");
  const c = w("C", "read");
  expect(d.workId).toBeLessThan(c.workId);
  const gc = compare([c, d], { [d.workId]: ["B-S2"], [c.workId]: ["B-S2"] });
  const s2 = rowOf(gc, "S2");
  expect(s2.kind === "contained" && s2.collection.workId).toBe(c.workId);
  expect(tagsOf(s2)).toEqual(["also in D"]);
});

test("nested rows sit directly under their collection, ordered by number", () => {
  const c = w("C", "read");
  // A spinoff group comes before the stories group, so P1 (number 9) is met before S1 and S3 in page order.
  const g = grouping();
  g.groups.splice(1, 0, { kind: "spinoff", name: "Spin", members: [gm("P1", "spinoff", 9, { groupName: "Spin" })] });
  const gc = compare([c], { [c.workId]: ["B-S3", "B-P1", "B-S1"] }, [], g);
  expect(titles(gc, "stories")).toEqual(["S2", "C", "S1", "S3", "P1", "D"]);
  expect(gc.groups.map((x) => x.kind)).toEqual(["main", "stories"]);
  for (const t of ["S1", "S3", "P1"]) expect(nestedOf(rowOf(gc, t))).toBe(true);
  expect(rowOf(gc, "S1").member).toMatchObject({ group: "stories", groupPosition: 1.5 });
  expect(rowOf(gc, "P1").member).toMatchObject({ group: "spinoff", groupPosition: 9 });
  expect(rowOf(gc, "S2").kind).toBe("missing");
});

test("a contained main-series member stays in place, not nested", () => {
  const c = w("C", "read");
  const gc = compare([c], { [c.workId]: ["B-M2"] });
  expect(rowOf(gc, "M2").kind).toBe("contained");
  expect(nestedOf(rowOf(gc, "M2"))).toBe(false);
  expect(titles(gc, "main")).toEqual(["M1", "M2"]);
});

test("tallies count contained rows as done only when the collection is done", () => {
  const stories = (gc: GroupedComparison) => gc.groups.find((g) => g.kind === "stories")!;
  const c = w("C", "read");
  const done = stories(compare([c], { [c.workId]: ["B-S1", "B-S2"] }));
  // C itself is not counted: the two stories it holds stand in for it.
  expect([done.read, done.total]).toEqual([2, 4]);
  const c2 = w("C", "want_to_read");
  const undone = stories(compare([c2], { [c2.workId]: ["B-S1", "B-S2"] }));
  expect([undone.read, undone.total]).toEqual([0, 4]);
});

test("contentsWork: owned compilation outside main yes; main-group, missing, duplicate, and non-compilation rows no", () => {
  const c = w("C", "read");
  const gc = compare([c]);
  expect(contentsWork(rowOf(gc, "C"))?.workId).toBe(c.workId);
  expect(contentsWork(rowOf(gc, "S1"))).toBeNull();
  // A compilation inside the main group.
  const g = grouping();
  g.groups[0].members.push(gm("MC", "main", 3, { compilation: true }));
  const mc = w("MC", "read");
  const inMain = groupComparison(g, compareSeries(visibleMembers(g), [mc], [], []), "volumes");
  expect(rowOf(inMain, "MC").kind).toBe("owned");
  expect(contentsWork(rowOf(inMain, "MC"))).toBeNull();
  // Owned, but neither a compilation nor an anthology.
  const s1Row = rowOf(compare([w("S1", "read")]), "S1");
  expect(s1Row.kind).toBe("owned");
  expect(contentsWork(s1Row)).toBeNull();
  // A duplicate compilation.
  const dup = rowOf(compare([w("C", "read", { linkedBookId: null }), w("C", "read", { linkedBookId: null })]), "C");
  expect(dup.kind).toBe("duplicate");
  expect(contentsWork(dup)).toBeNull();
});

test("an existing tag survives the also-in tag", () => {
  const c = w("C", "read");
  const s1 = w("S1", "read");
  const g = grouping();
  const stories = g.groups[1].members;
  stories.find((m) => m.title === "S1")!.tags = ["x"];
  stories.find((m) => m.title === "S2")!.tags = ["y"];
  const gc = compare([c, s1], { [c.workId]: ["B-S1"] }, [], g);
  expect(tagsOf(rowOf(gc, "S1"))).toEqual(["x", "also in C"]);
  // A missing member that becomes contained and is ticked in two collections.
  const d = w("D", "read");
  const gc2 = compare([c, d], { [c.workId]: ["B-S2"], [d.workId]: ["B-S2"] }, [], g);
  expect(rowOf(gc2, "S2").kind).toBe("contained");
  expect(tagsOf(rowOf(gc2, "S2"))).toEqual(["y", "also in D"]);
});

test("contentsWork: an anthology-only owned row outside main gets a button", () => {
  const g = grouping();
  g.groups[1].members.find((m) => m.title === "S1")!.anthology = true;
  const s1 = w("S1", "read");
  const row = rowOf(compare([s1], {}, [], g), "S1");
  expect(row.kind).toBe("owned");
  expect(contentsWork(row)?.workId).toBe(s1.workId);
  // Positive control: without the anthology flag the same row has none.
  expect(contentsWork(rowOf(compare([w("S1", "read")]), "S1"))).toBeNull();
});

test("contentsWork: an assumed compilation outside main gets a button", () => {
  const c = w("C", "read", { linkedBookId: null });
  const row = rowOf(compare([c]), "C");
  expect(row.kind).toBe("assumed");
  expect(contentsWork(row)?.workId).toBe(c.workId);
});

test("a duplicate collection row: the story ticked on its second work nests directly under it", () => {
  const first = w("C", "read", { linkedBookId: null });
  const second = w("C", "read", { linkedBookId: null });
  const gc = compare([first, second], { [second.workId]: ["B-S2"] });
  expect(rowOf(gc, "C").kind).toBe("duplicate");
  const s2 = rowOf(gc, "S2");
  expect(s2.kind).toBe("contained");
  expect(s2.kind === "contained" && s2.collection.workId).toBe(second.workId);
  expect(nestedOf(s2)).toBe(true);
  const t = titles(gc, "stories");
  expect(t[t.indexOf("C") + 1]).toBe("S2");
});

test("an assumed collection: its ticked story nests directly under it", () => {
  const c = w("C", "read", { linkedBookId: null });
  const gc = compare([c], { [c.workId]: ["B-S2"] });
  expect(rowOf(gc, "C").kind).toBe("assumed");
  expect(nestedOf(rowOf(gc, "S2"))).toBe(true);
  const t = titles(gc, "stories");
  expect(t[t.indexOf("C") + 1]).toBe("S2");
});

const typed = (id: number, title: string, position: number | null) => ({ id, title, position });
function withStories(works: LibraryWork[], contents: Record<number, string[]>, stories: Record<number, ReturnType<typeof typed>[]>) {
  const g = grouping();
  const cmp = compareSeries(visibleMembers(g), works, [], []);
  return applyContents(groupComparison(g, cmp, "volumes"), contents, stories);
}

test("a typed story nests under its collection and counts", () => {
  const c = w("C", "read");
  const contents = { [c.workId]: ["B-S2"] };
  const stories = { [c.workId]: [typed(2, "Zeta", null), typed(1, "Something Borrowed", 1.1)] };
  const gc = withStories([c], contents, stories);
  const rows = gc.groups.find((g) => g.kind === "stories")!.rows;
  const at = rows.findIndex((r) => r.member.title === "C");
  expect(rows.slice(at, at + 4).map((r) => [r.member.title, r.kind])).toEqual([
    ["C", "owned"], ["Something Borrowed", "typed"], ["S2", "contained"], ["Zeta", "typed"],
  ]);
  const typedRow = rowOf(gc, "Something Borrowed");
  expect(typedRow.member).toMatchObject({
    externalId: "typed:1", position: null, authors: [], releaseDate: null, releaseYear: null,
    group: "stories", groupPosition: 1.1, tags: [], compilation: false, anthology: false,
  });
  const base = withStories([c], contents, {}).groups.find((g) => g.kind === "stories")!;
  const now = gc.groups.find((g) => g.kind === "stories")!;
  expect([now.read, now.total]).toEqual([base.read + 2, base.total + 2]);
});

test("typed stories of a collection in the main group are not shown or counted", () => {
  const g = grouping();
  g.groups[0].members.push(gm("MC", "main", 3, { compilation: true }));
  const mc = w("MC", "read");
  const run = (stories: Record<number, ReturnType<typeof typed>[]>) =>
    applyContents(groupComparison(g, compareSeries(visibleMembers(g), [mc], [], []), "volumes"), {}, stories);
  const gc = run({ [mc.workId]: [typed(1, "Typed In Main", 1)] });
  expect(gc.groups.flatMap((x) => x.rows).some((r) => r.kind === "typed")).toBe(false);
  expect(gc.groups[0]).toMatchObject({ read: 1, total: 3 });
  // Positive control: the same stories on a collection outside main are shown.
  const c = w("C", "read");
  const out = withStories([c], {}, { [c.workId]: [typed(1, "Typed Out", 1)] });
  expect(rowOf(out, "Typed Out").kind).toBe("typed");
});

test("a typed story of an unread collection is not done", () => {
  const stories = (gc: GroupedComparison) => gc.groups.find((g) => g.kind === "stories")!;
  const c = w("C", "want_to_read");
  const unread = stories(withStories([c], {}, { [c.workId]: [typed(1, "Typed", 1)] }));
  expect([unread.read, unread.total]).toEqual([0, 5]);
  const r = w("C", "read");
  const done = stories(withStories([r], {}, { [r.workId]: [typed(1, "Typed", 1)] }));
  expect([done.read, done.total]).toEqual([1, 5]);
});

test("holdingCollections names the other collections that hold the row's member, in page order", () => {
  const d = w("D", "read");
  const c = w("C", "read");
  const m1 = w("M1", "read");
  const s1 = w("S1", "read");
  expect(d.workId).toBeLessThan(c.workId);
  const gc = compare([d, c, m1, s1], { [d.workId]: ["B-S1"], [c.workId]: ["B-S1"], [m1.workId]: ["B-M2"] });
  expect(holdingCollections(gc, rowOf(gc, "S1")).map((x) => x.title)).toEqual(["C", "D"]);
  expect(holdingCollections(gc, rowOf(gc, "S2"))).toEqual([]);
});

test("holdingCollections excludes the row's own work", () => {
  const c = w("C", "read");
  const s1 = w("S1", "read");
  const gc = compare([c, s1], { [c.workId]: ["B-S1", "B-C"] });
  expect(holdingCollections(gc, rowOf(gc, "S1")).map((x) => x.title)).toEqual(["C"]);
  expect(holdingCollections(gc, rowOf(gc, "C"))).toEqual([]);
});

const withPlainBook = (): SeriesGrouping => {
  const g = grouping();
  g.groups[1].members.push(gm("K", "stories", 3.0));
  return g;
};
const plain = (o: Partial<LibraryWork> = {}) => w("K", "read", o);

test("contentsWork offers Contents for an owned non-main row whose work the user flagged, and not for an unflagged plain one", () => {
  const flagged = plain({ collection: true });
  expect(contentsWork(rowOf(compare([flagged], {}, [], withPlainBook()), "K"))?.workId).toBe(flagged.workId);
  expect(contentsWork(rowOf(compare([plain()], {}, [], withPlainBook()), "K"))).toBeNull();
  expect(contentsWork(rowOf(compare([w("C", "read")]), "C"))).not.toBeNull();
});

test("a flagged plain book tags its row 'collection' once; an unflagged one has no such tag", () => {
  expect(tagsOf(rowOf(compare([plain({ collection: true })], {}, [], withPlainBook()), "K"))).toEqual(["collection"]);
  expect(tagsOf(rowOf(compare([plain()], {}, [], withPlainBook()), "K"))).toEqual([]);
  const g = grouping();
  g.groups[1].members.push(gm("K", "stories", 3.0, { tags: ["collection"], compilation: true }));
  expect(tagsOf(rowOf(compare([plain({ collection: true })], {}, [], g), "K"))).toEqual(["collection"]);
});

test("ticks of a book that is not a collection by either flag are ignored; flagging it nests the story", () => {
  const off = plain();
  const ignored = compare([off], { [off.workId]: ["B-S2"] }, [], withPlainBook());
  expect(rowOf(ignored, "S2").kind).toBe("missing");
  const on = plain({ collection: true });
  const nested = compare([on], { [on.workId]: ["B-S2"] }, [], withPlainBook());
  expect(rowOf(nested, "S2").kind).toBe("contained");
  expect(nestedOf(rowOf(nested, "S2"))).toBe(true);
});

test("typed stories of an unflagged book do not appear; flagged they do", () => {
  const story = { id: 1, title: "Typed One", position: 3.1 };
  const build = (wk: LibraryWork) => {
    const g = withPlainBook();
    return applyContents(groupComparison(g, compareSeries(visibleMembers(g), [wk], [], []), "volumes"), {}, { [wk.workId]: [story] });
  };
  const hasTyped = (gc: GroupedComparison) => gc.groups.flatMap((g) => g.rows).some((r) => r.kind === "typed");
  expect(hasTyped(build(plain()))).toBe(false);
  expect(hasTyped(build(plain({ collection: true })))).toBe(true);
});

test("a collection moved by its kind takes its nested and typed rows with it, right after it", () => {
  const c = w("C", "read", { kind: "other" });
  const g = grouping();
  const cmp = compareSeries(visibleMembers(g), [w("M1", "read"), c], [], []);
  const base = applyContents(
    groupComparison(g, cmp, "volumes"), { [c.workId]: ["B-S2"] }, { [c.workId]: [{ id: 1, title: "Typed Tale", position: 2.3 }] },
  );
  const before = titles(base, "stories");
  expect(before.indexOf("S2")).toBe(before.indexOf("C") + 1);
  const gc = applyKinds(base);
  expect(titles(gc, "other")).toEqual(["C", "S2", "Typed Tale"]);
  const left = titles(gc, "stories");
  expect(left).not.toContain("S2");
  expect(left).not.toContain("Typed Tale");
  expect(left).not.toContain("C");
  expect(rowOf(gc, "S2").kind === "contained" && (rowOf(gc, "S2") as { nested: boolean }).nested).toBe(true);
});

test("a contained story shown as its own row (not nested) stays when its collection moves", () => {
  const c = w("C", "read", { kind: "other" });
  const gc = applyKinds(compare([c], { [c.workId]: ["B-M2"] }));
  expect(nestedOf(rowOf(gc, "M2"))).toBe(false);
  expect(titles(gc, "main")).toContain("M2");
  expect(titles(gc, "other")).toEqual(["C"]);
});

test("applyKinds leaves its input unchanged and is idempotent", () => {
  const extra = w("Stray", "read", { kind: "stories" });
  const moved = w("M2", "read", { kind: "stories" });
  const base = compare([w("M1", "read"), moved, extra]);
  const withExtra = { ...base, extras: [extra] };
  const snapshot = structuredClone(withExtra);
  const once = applyKinds(withExtra);
  expect(withExtra).toEqual(snapshot);
  expect(applyKinds(once)).toEqual(once);
  expect(once.groups.find((g) => g.kind === "stories")!.unlisted).toHaveLength(1);
});

test("a book set to not a collection gets no Contents even when Hardcover flags it", () => {
  const g = grouping();
  g.groups[1].members.push(gm("K", "stories", 3.0, { compilation: true }));
  const no = plain({ collection: false });
  const off = compare([no], { [no.workId]: ["B-S2"] }, [], g);
  expect(contentsWork(rowOf(off, "K"))).toBeNull();
  expect(rowOf(off, "S2").kind).toBe("missing");
  const follow = plain({ collection: null });
  expect(contentsWork(rowOf(compare([follow], {}, [], g), "K"))?.workId).toBe(follow.workId);
});

test("a book set to a collection is one without Hardcover's flag", () => {
  const yes = plain({ collection: true });
  expect(contentsWork(rowOf(compare([yes], {}, [], withPlainBook()), "K"))?.workId).toBe(yes.workId);
});

test("a book set to not a collection loses Hardcover's 'collection' tag and keeps its other tags", () => {
  const g = grouping();
  g.groups[1].members.push(gm("K", "stories", 3.0, { tags: ["collection", "in the anthology X"], compilation: true }));
  const tags = (collection: boolean | null) => tagsOf(rowOf(compare([plain({ collection })], {}, [], g), "K"));
  expect(tags(false)).toEqual(["in the anthology X"]);
  expect(tags(null)).toEqual(["collection", "in the anthology X"]);
  expect(tags(true)).toEqual(["collection", "in the anthology X"]);
});

const countOf = (gc: GroupedComparison, kind: GroupKind) => {
  const g = gc.groups.find((x) => x.kind === kind)!;
  return [g.read, g.total];
};

test("a collection placed in the main series is counted as the books it holds, not as one more", () => {
  const c = w("C", "read", { kind: "main", position: 0.5 });
  expect(countOf(applyKinds(compare([c], { [c.workId]: ["B-M1", "B-M2"] })), "main")).toEqual([2, 2]);
  // Positive control: with nothing ticked it is a book like any other.
  expect(countOf(applyKinds(compare([c])), "main")).toEqual([1, 3]);
});

test("a collection still counts when the books it holds are in another group", () => {
  const c = w("C", "read");
  expect(countOf(compare([c], { [c.workId]: ["B-M1", "B-M2"] }), "stories")).toEqual([1, 5]);
});

test("ticks of a book that is not a collection do not drop it from the count", () => {
  const c = w("C", "read", { collection: false });
  expect(countOf(compare([c], { [c.workId]: ["B-S1"] }), "stories")).toEqual([1, 5]);
});

test("two collections that hold each other are still counted, so their group never empties", () => {
  const g: SeriesGrouping = {
    groups: [{ kind: "stories", name: null, members: [gm("C", "stories", 1, { compilation: true }), gm("D", "stories", 2, { compilation: true })] }],
    hidden: [], tagged: [],
  };
  const c = w("C", "read");
  const d = w("D", "want_to_read");
  expect(countOf(compare([c, d], { [c.workId]: ["B-D"], [d.workId]: ["B-C"] }, [], g), "stories")).toEqual([1, 2]);
});

test("an unread collection whose books are all read is not next up", () => {
  const c = w("C", "want_to_read", { kind: "main", position: 0.5 });
  const works = [c, w("M1", "read"), w("M2", "read")];
  const next = (contents: Record<number, string[]>) => seriesStanding(applyKinds(compare(works, contents)));
  expect(next({ [c.workId]: ["B-M1", "B-M2"] }).main).toBeNull();
  // Positive control: with one book it holds still outside the ticks, it is next.
  expect(next({}).main?.workId).toBe(c.workId);
});

test("read up to names the collection when the furthest read book was read in it", () => {
  const c = w("C", "read", { kind: "main", position: 0.5, title: "My Deluxe" });
  expect(readUpTo(applyKinds(compare([c], { [c.workId]: ["B-M1"] })))).toEqual({ title: "My Deluxe", workId: c.workId });
});
