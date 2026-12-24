import { expect, test } from "vitest";
import { matchKey } from "../app/lib/normalize";
import { compareSeries, type CompareRow, type LibraryWork, type ReleaseRef } from "../app/lib/series-compare";
import {
  visibleMembers, type GroupedMember, type GroupKind, type SeriesGroup, type SeriesGrouping,
} from "../app/lib/series-groups";
import { applyContents } from "../app/lib/series-contents";
import { applyKinds, entryNumber, groupComparison, groupEntries, groupLabel, readUpTo, rowNumber, rowTitle, seriesStanding, shownGroups, type GroupedComparison } from "../app/lib/series-standing";
import { GROUP_SERIES_ID, fixtureSeriesSource } from "../app/providers/fixture.server";

async function grouping(): Promise<SeriesGrouping> {
  return (await fixtureSeriesSource().listGrouping!(GROUP_SERIES_ID))!;
}

let nextId = 1;
const w = (title: string, status: string, o: Partial<LibraryWork> = {}): LibraryWork => ({
  workId: nextId++, title, author: "Group Testauthor", position: null, status,
  linkedBookId: null, isbnBookId: null, inHardcoverList: false, collection: null, kind: null, ...o,
});
const dismissed = (title: string, id: number): ReleaseRef => ({ id, matchKey: matchKey(title, "Group Testauthor"), state: "dismissed" });

function compare(g: SeriesGrouping, works: LibraryWork[], releases: ReleaseRef[] = []): GroupedComparison {
  const cmp = compareSeries(visibleMembers(g), works, releases, [...g.hidden.map((h) => h.member), ...g.tagged]);
  return groupComparison(g, cmp, "volumes");
}
const progress = (gc: GroupedComparison) => gc.groups.map((x) => [x.kind, x.read, x.total]);
const titlesIn = (gc: GroupedComparison, kind: string) =>
  gc.groups.find((x) => x.kind === kind)?.rows.map((r) => r.member.title) ?? [];
/** Group Saga with its stories group moved before the spinoff, to show the result follows the input order. */
function storiesFirst(g: SeriesGrouping): SeriesGrouping {
  const [main, spinoff, stories] = g.groups;
  expect([main.kind, spinoff.kind, stories.kind]).toEqual(["main", "spinoff", "stories"]);
  return { ...g, groups: [main, stories, spinoff] };
}

test("rows go to their groups, each with its own progress; next up is the main series' next book", async () => {
  const gc = compare(await grouping(), [w("Group Dawn", "read"), w("Group Rising", "want_to_read")]);
  expect(progress(gc)).toEqual([["main", 1, 2], ["spinoff", 0, 2], ["stories", 0, 1]]);
  expect(titlesIn(gc, "main")).toEqual(["Group Dawn", "Group Rising"]);
  expect(titlesIn(gc, "spinoff")).toEqual(["Group Side One", "Group Side Two"]);
  expect(titlesIn(gc, "stories")).toEqual(["Group Interlude"]);
  expect(gc.trackMode).toBe("volumes");
  const next = seriesStanding(gc);
  expect(next.main).toEqual({ title: "Group Rising", workId: expect.any(Number) });
  expect(next.also).toBeNull();
});

test("next up is the first unread book after the last read one, not the first unread overall", async () => {
  const g = await grouping();
  // Rising read but Dawn unread: after the last done row there is nothing, so fall back to the first unread.
  expect(seriesStanding(compare(g, [w("Group Dawn", "want_to_read"), w("Group Rising", "read")])).main?.title).toBe("Group Dawn");
  // Nothing owned: the first missing book, with no work.
  expect(seriesStanding(compare(g, [])).main).toEqual({ title: "Group Dawn", workId: null });
});

test("once the main series is all done, also names the first unread book across the other groups, in their order", async () => {
  const g = await grouping();
  const works = () => [w("Group Dawn", "read"), w("Group Rising", "abandoned")];
  expect(seriesStanding(compare(storiesFirst(g), works()))).toEqual({
    main: null, also: { title: "Group Interlude", workId: null, groupName: "Short stories & novellas" },
  });
  // Positive control on the ordering: the natural order (spinoff first) names the spinoff.
  expect(seriesStanding(compare(g, works())).also).toEqual({ title: "Group Side One", workId: null, groupName: "Spinoff: Group Side Stories" });
});

/** A built grouping: main rows numbered 1..n by title, and an optional spinoff, all by Group Testauthor. */
function built(mainTitles: string[], spinoffTitles: string[] = []): SeriesGrouping {
  const gm = (title: string, group: GroupKind, n: number): GroupedMember => ({
    externalId: `B-${title}`, title, authors: ["Group Testauthor"], position: group === "main" ? n : null,
    releaseDate: null, releaseYear: 2020, group, groupName: group === "spinoff" ? "Built Spin" : null, groupPosition: n, tags: [], compilation: false, anthology: false,
  });
  const groups: SeriesGroup[] = [
    { kind: "main" as const, name: null, members: mainTitles.map((t, i) => gm(t, "main", i + 1)) },
    { kind: "spinoff" as const, name: "Built Spin", members: spinoffTitles.map((t, i) => gm(t, "spinoff", i + 1)) },
  ].filter((x) => x.members.length > 0);
  return { groups, hidden: [], tagged: [] };
}

test("next up is the first unread after the last done row, not the first unread overall", () => {
  const g = built(["Built One", "Built Two", "Built Three", "Built Four"]);
  const gc = compare(g, [w("Built One", "read"), w("Built Two", "want_to_read"), w("Built Three", "read"), w("Built Four", "want_to_read")]);
  expect(seriesStanding(gc)).toEqual({ main: { title: "Built Four", workId: expect.any(Number) }, also: null });
  // The fallback: nothing done, so the first unread.
  expect(seriesStanding(compare(built(["Built One", "Built Two"]), [])).main).toEqual({ title: "Built One", workId: null });
});

test("also needs a main series: no main group (Issues on an all-compilation comic) gives nothing", () => {
  expect(seriesStanding(compare(built([], ["Built Side"]), []))).toEqual({ main: null, also: null });
  // Positive control: with a done main row, the spinoff is named.
  expect(seriesStanding(compare(built(["Built One"], ["Built Side"]), [w("Built One", "read")])).also?.title).toBe("Built Side");
});

test("also needs a done row in the main series: an all-dismissed main group gives nothing", () => {
  const g = built(["Built One"], ["Built Side"]);
  expect(seriesStanding(compare(g, [], [dismissed("Built One", 1)]))).toEqual({ main: null, also: null });
  // Positive control: the same input with its main row done names the spinoff.
  expect(seriesStanding(compare(g, [w("Built One", "read")]))).toEqual({
    main: null, also: { title: "Built Side", workId: null, groupName: "Spinoff: Built Spin" },
  });
});

test("also is null while nothing in the main series is done", async () => {
  const g = await grouping();
  const gc = compare(g, [w("Group Dawn", "want_to_read"), w("Group Rising", "want_to_read")]);
  expect(seriesStanding(gc)).toEqual({ main: { title: "Group Dawn", workId: expect.any(Number) }, also: null });
});

test("a dismissed row counts for nothing: not in progress and never next up", async () => {
  const g = storiesFirst(await grouping());
  const works = () => [w("Group Dawn", "read"), w("Group Rising", "read")];
  const gc = compare(g, works(), [dismissed("Group Interlude", 1)]);
  expect(progress(gc)).toEqual([["main", 2, 2], ["stories", 0, 0], ["spinoff", 0, 2]]);
  expect(seriesStanding(gc).also).toEqual({ title: "Group Side One", workId: null, groupName: "Spinoff: Group Side Stories" });
  // Positive control: not dismissed, Interlude counts and comes first.
  const plain = compare(g, works());
  expect(progress(plain)[1]).toEqual(["stories", 0, 1]);
  expect(seriesStanding(plain).also?.title).toBe("Group Interlude");
});

test("a duplicate row is done when any of its works is", async () => {
  const g = await grouping();
  const gc = compare(g, [
    w("Group Dawn", "want_to_read", { linkedBookId: "HC-GRP-1" }), w("Group Dawn", "excluded", { isbnBookId: "HC-GRP-1" }),
    w("Group Rising", "want_to_read"),
  ]);
  expect(gc.groups[0].rows[0].kind).toBe("duplicate");
  expect(progress(gc)[0]).toEqual(["main", 1, 2]);
  expect(seriesStanding(gc).main?.title).toBe("Group Rising");
});

test("an owned hidden book is never lost: it shows in other, tagged with its hidden reason", async () => {
  const g = await grouping();
  const owned = compare(g, [w("My Box", "read", { linkedBookId: "HC-GRP-BOX" })]);
  const other = owned.groups.find((x) => x.kind === "other")!;
  expect(other.rows.map((r) => [r.member.title, r.kind, (r.member as { tags?: string[] }).tags])).toEqual([
    ["Group Saga Box Set", "owned", ["box set"]],
  ]);
  expect([other.read, other.total]).toEqual([1, 1]);
  expect(owned.hidden.map((h) => h.title)).toEqual(["Grupo Ascenso"]);
  // Positive control: with no owning work it is in no group, and is listed in hidden.
  const plain = compare(g, []);
  expect(plain.groups.flatMap((x) => x.rows.map((r) => r.member.title))).not.toContain("Group Saga Box Set");
  expect(plain.groups.map((x) => x.kind)).not.toContain("other");
  expect(plain.hidden.map((h) => [h.title, h.reason]).sort()).toEqual([
    ["Group Saga Box Set", "box set"], ["Grupo Ascenso", "other edition"],
  ]);
});

test("a hidden box set matched only by ISBN is rescued into other as assumed", async () => {
  const g = await grouping();
  const gc = compare(g, [w("My Box", "read", { isbnBookId: "HC-GRP-BOX" })]);
  const other = gc.groups.find((x) => x.kind === "other")!;
  expect(other.rows.map((r) => [r.member.title, r.kind, "via" in r ? r.via : null, (r.member as { tags?: string[] }).tags]))
    .toEqual([["Group Saga Box Set", "assumed", "isbn", ["box set"]]]);
  expect(gc.hidden.map((h) => h.title)).toEqual(["Grupo Ascenso"]);
});

test("a hidden box set claimed by two works is rescued into other as a duplicate row", async () => {
  const g = await grouping();
  const gc = compare(g, [
    w("My Box", "read", { linkedBookId: "HC-GRP-BOX" }), w("My Other Box", "want_to_read", { isbnBookId: "HC-GRP-BOX" }),
  ]);
  const other = gc.groups.find((x) => x.kind === "other")!;
  expect(other.rows.map((r) => [r.member.title, r.kind, (r.member as { tags?: string[] }).tags]))
    .toEqual([["Group Saga Box Set", "duplicate", ["box set"]]]);
  expect(gc.hidden.map((h) => h.title)).toEqual(["Grupo Ascenso"]);
});

test("strays join an existing other group, after its visible rows", () => {
  const gm = (title: string, group: GroupKind, n: number | null): GroupedMember => ({
    externalId: `B-${title}`, title, authors: ["Group Testauthor"], position: group === "main" ? n : null,
    releaseDate: null, releaseYear: 2020, group, groupName: null, groupPosition: n, tags: [], compilation: false, anthology: false,
  });
  const g: SeriesGrouping = {
    groups: [
      { kind: "main", name: null, members: [gm("Built One", "main", 1)] },
      { kind: "other", name: null, members: [gm("Zed Visible", "other", null)] },
    ],
    hidden: [{ member: { ...gm("Aardvark Edition", "other", null), position: null }, reason: "other edition" }],
    tagged: [],
  };
  const gc = compare(g, [w("My Aardvark", "read", { linkedBookId: "B-Aardvark Edition" })]);
  expect(gc.groups.map((x) => x.kind)).toEqual(["main", "other"]);
  // The stray sorts before the visible row by title, but comes after it.
  expect(titlesIn(gc, "other")).toEqual(["Zed Visible", "Aardvark Edition"]);
  // Only the stray is marked rescued, so the page withholds its member-bound actions.
  expect(gc.groups[1].rows.map((r) => (r.member as GroupedMember).rescued)).toEqual([undefined, true]);
});

test("each group kind has its heading", () => {
  expect(groupLabel({ kind: "main", name: null })).toBe("Main series");
  expect(groupLabel({ kind: "spinoff", name: "Side" })).toBe("Spinoff: Side");
  expect(groupLabel({ kind: "stories", name: null })).toBe("Short stories & novellas");
  expect(groupLabel({ kind: "other", name: null })).toBe("Other books in this world");
});

test("an owned anthology that is only a tag shows in other, tagged anthology", async () => {
  const g = await grouping();
  const owned = compare(g, [w("My Mixed", "read", { linkedBookId: "HC-GRP-MIX" })]);
  expect(owned.groups.find((x) => x.kind === "other")?.rows.map((r) => [r.member.title, (r.member as { tags?: string[] }).tags]))
    .toEqual([["Mixed Tales", ["anthology"]]]);
  // Positive control: with no owning work Mixed Tales is in no group (and is not a hidden entry either).
  const plain = compare(g, []);
  expect(plain.groups.flatMap((x) => x.rows.map((r) => r.member.title))).not.toContain("Mixed Tales");
  expect(plain.hidden.map((h) => h.title)).not.toContain("Mixed Tales");
  expect(plain.groups.flatMap((x) => x.rows.map((r) => r.member.title))).toContain("Group Interlude");
});

test("an unlinked owned work at a story's in-between number pairs to it by position", async () => {
  const g = await grouping();
  const at = (position: number) => compare(g, [w("Some Novella", "read", { position })]);
  const stories = at(2.5).groups.find((x) => x.kind === "stories")!;
  expect(stories.rows.map((r) => [r.member.title, r.kind, "via" in r ? r.via : null])).toEqual([["Group Interlude", "assumed", "position"]]);
  // The story's main-series position stays null: the in-between number is only used to pair.
  expect(stories.rows[0].member.position).toBeNull();
  // Positive control: at another number it does not pair.
  const off = at(7);
  expect(off.groups.find((x) => x.kind === "stories")!.rows.map((r) => r.kind)).toEqual(["missing"]);
  expect(off.extras.map((x) => x.title)).toEqual(["Some Novella"]);
});

function contentsGrouping(mainTitles: string[]): SeriesGrouping {
  const gm2 = (title: string, group: GroupKind, n: number, compilation = false): GroupedMember => ({
    externalId: `B-${title}`, title, authors: ["Group Testauthor"], position: group === "main" ? n : null,
    releaseDate: null, releaseYear: 2020, group, groupName: null, groupPosition: n, tags: [], compilation, anthology: false,
  });
  return {
    groups: [
      { kind: "main", name: null, members: mainTitles.map((t, i) => gm2(t, "main", i + 1)) },
      { kind: "stories", name: null, members: [gm2("SS1", "stories", 1.5), gm2("CC", "stories", 2.5, true)] },
    ],
    hidden: [], tagged: [],
  };
}
const linked = (title: string, status: string, o: Partial<LibraryWork> = {}) => w(title, status, { linkedBookId: `B-${title}`, ...o });

test("next up never names a contained story; an unread collection is named instead", () => {
  const c = linked("CC", "want_to_read");
  const gc = applyContents(compare(contentsGrouping(["MM1"]), [linked("MM1", "read"), c]), { [c.workId]: ["B-SS1"] });
  expect(gc.groups.flatMap((x) => x.rows).find((r) => r.member.title === "SS1")!.kind).toBe("contained");
  const next = seriesStanding(gc);
  expect(next.main).toBeNull();
  expect(next.also).toMatchObject({ title: "CC", workId: c.workId });
});

test("a contained main member that's next unread names its collection in main", () => {
  const c = linked("CC", "want_to_read");
  const gc = applyContents(compare(contentsGrouping(["MM1", "MM2"]), [linked("MM1", "read"), c]), { [c.workId]: ["B-MM2"] });
  expect(gc.groups[0].rows[1].kind).toBe("contained");
  const next = seriesStanding(gc);
  expect(next.main).toEqual({ title: "CC", workId: c.workId });
  expect(next.also).toBeNull();
});

test("next up names the collection of a typed story, not the story", () => {
  const g = built(["Built One"], ["Built Side"]);
  const done = w("Built Side", "read");
  const unread = w("Built Side", "want_to_read", { collection: true });
  const gc = applyContents(
    compare(g, [w("Built One", "read"), done, unread]), {}, { [unread.workId]: [{ id: 1, title: "Typed Tale", position: 0.5 }] },
  );
  expect(gc.groups.find((x) => x.kind === "spinoff")!.rows.map((r) => r.kind)).toEqual(["duplicate", "typed"]);
  expect(seriesStanding(gc).also).toEqual({
    title: "Built Side", workId: unread.workId, groupName: "Spinoff: Built Spin",
  });
});

// ---- kinds override Hardcover's grouping ----
const inGroup = (gc: GroupedComparison, kind: string, name: string | null = null) =>
  gc.groups.find((x) => x.kind === kind && x.name === name);

test("an owned main row with kind stories moves to the stories group; unset stays (positive control)", () => {
  const g = built(["Built One", "Built Two"]);
  const kept = applyKinds(compare(g, [w("Built One", "read"), w("Built Two", "read")]));
  expect(titlesIn(kept, "main")).toEqual(["Built One", "Built Two"]);
  const moved = applyKinds(compare(g, [w("Built One", "read"), w("Built Two", "read", { kind: "stories" })]));
  expect(titlesIn(moved, "main")).toEqual(["Built One"]);
  expect(titlesIn(moved, "stories")).toEqual(["Built Two"]);
  expect(groupLabel(inGroup(moved, "stories")!)).toBe("Short stories & novellas");
  expect(progress(moved)).toEqual([["main", 1, 1], ["stories", 1, 1]]);
});

test("a spinoff-kind row lands in an unnamed group after the Hardcover-named spinoff", () => {
  const gc = applyKinds(compare(built(["Built One", "Built Two"], ["Built Side"]), [w("Built Two", "read", { kind: "spinoff" })]));
  expect(gc.groups.map((x) => [x.kind, x.name])).toEqual([["main", null], ["spinoff", "Built Spin"], ["spinoff", null]]);
  expect(titlesIn({ ...gc, groups: [gc.groups[2]] }, "spinoff")).toEqual(["Built Two"]);
  expect(groupLabel(gc.groups[2])).toBe("Side stories");
});

test("moved rows follow the group's rows, ordered by position, then year, then title", () => {
  const g = built(["Built One", "Built Two", "Built Three"], ["Built Side"]);
  const gc = applyKinds(compare(g, [
    w("Built Three", "read", { kind: "spinoff", position: 5 }), w("Built One", "read", { kind: "spinoff", position: 2 }),
    w("Built Two", "read", { kind: "spinoff" }),
  ]));
  expect(gc.groups.find((x) => x.kind === "spinoff" && x.name === null)!.rows.map((r) => r.member.title))
    .toEqual(["Built One", "Built Three", "Built Two"]);
});

test("a moved numbered row lands among the target's numbered rows; an unnumbered one goes after them", () => {
  const gs = built(["Built One", "Built Three"], ["Built Mid", "Built Loose"]);
  const gc = applyKinds(compare(gs, [
    w("Built Mid", "read", { kind: "main", position: 1.5 }), w("Built Loose", "read", { kind: "main" }),
  ]));
  expect(titlesIn(gc, "main")).toEqual(["Built One", "Built Mid", "Built Three", "Built Loose"]);
});

test("an extra with a kind leaves extras and is listed, counted, in that group's unlisted", () => {
  const extra = w("Stray", "read", { kind: "other" });
  const plain = w("Stray Two", "want_to_read");
  const cmp = compare(built(["Built One"]), [w("Built One", "read"), extra, plain]);
  expect(cmp.extras.map((x) => x.title)).toEqual(["Stray", "Stray Two"]);
  const gc = applyKinds(cmp);
  expect(gc.extras).toEqual([]);
  expect(inGroup(gc, "main")!.unlisted.map((x) => x.title)).toEqual(["Stray Two"]);
  const other = inGroup(gc, "other")!;
  expect(other.unlisted.map((x) => x.title)).toEqual(["Stray"]);
  expect([other.rows.length, other.read, other.total]).toEqual([0, 1, 1]);
  expect(gc.groups.map((x) => x.kind)).toEqual(["main", "other"]);
});

test("an inList work with a kind moves to that group's unlisted and leaves inList", () => {
  const gc = applyKinds(compare(built(["Built One"], ["Built Side"]), [
    w("Built One", "read"), w("Omnibus", "want_to_read", { kind: "stories", inHardcoverList: true }),
  ]));
  expect(gc.inList).toEqual([]);
  expect(inGroup(gc, "stories")!.unlisted.map((x) => x.title)).toEqual(["Omnibus"]);
  expect(gc.groups.map((x) => x.kind)).toEqual(["main", "spinoff", "stories"]);
});

test("an unpaired book with no kind joins the main group's unlisted and counts toward read/total", () => {
  const gc = applyKinds(compare(built(["Built One", "Built Two"]), [
    w("Built One", "read"), w("Loose Read", "read", { position: 5 }),
    w("Omnibus", "want_to_read", { inHardcoverList: true }),
  ]));
  const main = inGroup(gc, "main")!;
  expect(main.unlisted.map((x) => x.title).sort()).toEqual(["Loose Read", "Omnibus"]);
  expect([main.read, main.total]).toEqual([2, 4]);
  expect(gc.extras).toEqual([]);
  expect(gc.inList).toEqual([]);
});

test("an unpaired book can be Next up", () => {
  const gc = applyKinds(compare(built(["Built One"]), [
    w("Built One", "read"), w("Loose Unread", "want_to_read", { position: 2 }),
  ]));
  expect(seriesStanding(gc).main?.title).toBe("Loose Unread");
});

test("a kept number is the row's number", () => {
  const row = (kept: LibraryWork["kept"]): CompareRow => {
    const m = { externalId: "B1", title: "T", authors: [], position: 4, releaseDate: null, releaseYear: 2020,
      group: "main", groupName: null, groupPosition: 4, tags: [], compilation: false, anthology: false } as GroupedMember;
    return { kind: "owned", member: m, work: w("T", "read", { position: 3, linkedBookId: "B1", kept }), via: "link", positionDiffers: true };
  };
  expect(rowNumber(row({ bookId: "B1", position: 4 }))).toBe(3);
  expect(rowNumber(row(null))).toBe(4);
});

function keptThree(extra: LibraryWork[] = []) {
  return applyKinds(compare(built(["Built One", "Built Two", "Built Three"]), [
    w("Built One", "read", { position: 1, linkedBookId: "B-Built One" }),
    w("Built Two", "read", { position: 2, linkedBookId: "B-Built Two" }),
    w("Built Three", "read", { position: 1.5, linkedBookId: "B-Built Three", kept: { bookId: "B-Built Three", position: 3 } }),
    ...extra,
  ]));
}

test("a kept row sits where its kept number puts it, not where Hardcover's does", () => {
  const gc = keptThree();
  expect(titlesIn(gc, "main")).toEqual(["Built One", "Built Three", "Built Two"]);
});

test("an unpaired book is placed next to a kept row by number", () => {
  const gc = keptThree([w("Loose", "read", { position: 1.7 })]);
  expect(groupEntries(inGroup(gc, "main")!).map((e) => (e.kind === "row" ? e.row.member.title : e.work.title)))
    .toEqual(["Built One", "Built Three", "Loose", "Built Two"]);
});

test("groupLabel names an unnamed spinoff group Side stories", () => {
  expect(groupLabel({ kind: "spinoff", name: null })).toBe("Side stories");
  expect(groupLabel({ kind: "spinoff", name: "Khaavren" })).toBe("Spinoff: Khaavren");
});

/** Black Science as the library had it on 2026-12-17: Hardcover numbers 2, 3, 4 and 9; Vol. 1 hidden as another
 * edition; Vol. 6 linked to a French edition Hardcover files as #26 in a single-issues spinoff; Vols. 7 and 8 linked
 * to books outside the list. The user numbered and set Main series on 1, 6, 7 and 8. */
function blackScience(): GroupedComparison {
  const gm = (id: string, title: string, group: GroupKind, n: number | null): GroupedMember => ({
    externalId: id, title, authors: ["Group Testauthor"], position: group === "main" ? n : null,
    releaseDate: null, releaseYear: 2015, group, groupName: group === "spinoff" ? "Single Issues" : null,
    groupPosition: n, tags: [], compilation: false, anthology: false,
  });
  const g: SeriesGrouping = {
    groups: [
      { kind: "main", name: null, members: [gm("BS2", "Vol. 2", "main", 2), gm("BS3", "Vol. 3", "main", 3), gm("BS4", "Vol. 4", "main", 4), gm("BS9", "Vol. 9", "main", 9)] },
      { kind: "spinoff", name: "Single Issues", members: [gm("BS-T6", "Tome 6 (French)", "spinoff", 26)] },
    ],
    hidden: [{ member: gm("BS1", "Vol. 1", "main", null), reason: "other edition" }],
    tagged: [],
  };
  return applyKinds(compare(g, [
    w("Black Science Volume 1", "read", { linkedBookId: "BS1", position: 1, kind: "main" }),
    w("Vol. 2", "want_to_read", { linkedBookId: "BS2", position: 2 }),
    w("Vol. 3", "read", { linkedBookId: "BS3", position: 3 }),
    w("Vol. 4", "want_to_read", { linkedBookId: "BS4", position: 4 }),
    w("Black Science Volume 6", "want_to_read", { linkedBookId: "BS-T6", position: 6, kind: "main" }),
    w("Black Science Volume 7", "read", { linkedBookId: "BS7-elsewhere", position: 7, kind: "main" }),
    w("Black Science Volume 8", "read", { linkedBookId: "BS8-elsewhere", position: 8, kind: "main" }),
    w("Vol. 9", "want_to_read", { linkedBookId: "BS9", position: 9 }),
  ]));
}

test("the main series reads in the user's number order, books Hardcover doesn't list included", () => {
  const main = blackScience().groups.find((x) => x.kind === "main")!;
  expect(groupEntries(main).map((e) => [entryNumber(e), e.kind === "row" ? e.row.member.title : e.work.title])).toEqual([
    [1, "Vol. 1"], [2, "Vol. 2"], [3, "Vol. 3"], [4, "Vol. 4"], [6, "Tome 6 (French)"],
    [7, "Black Science Volume 7"], [8, "Black Science Volume 8"], [9, "Vol. 9"],
  ]);
});

test("next up follows that order: after the last read (Vol. 8, not listed by Hardcover) comes Vol. 9", () => {
  expect(seriesStanding(blackScience()).main?.title).toBe("Vol. 9");
});

test("shownGroups leaves out a group whose books are all dismissed, and keeps one with only an unlisted book", () => {
  const g = built(["One"]);
  const story = { ...g.groups[0].members[0], externalId: "B-Tale", title: "Tale", position: null, group: "stories" as const, groupPosition: 1.5 };
  g.groups.push({ kind: "stories", name: null, members: [story] });
  const kinds = (gc: GroupedComparison) => shownGroups(gc).map((x) => x.kind);
  expect(kinds(compare(g, []))).toEqual(["main", "stories"]);
  const gone = compare(g, [], [dismissed("Tale", 1)]);
  expect(gone.groups.map((x) => x.kind)).toEqual(["main", "stories"]);
  expect(kinds(gone)).toEqual(["main"]);
  expect(kinds(applyKinds(compare(g, [w("Stray", "read", { kind: "stories", linkedBookId: null })], [dismissed("Tale", 1)])))).toEqual(["main", "stories"]);
});

const NOW = new Date("2026-12-24T12:00:00Z");
/** built() with a release date or year on some of its books. */
function dated(main: string[], spin: string[], dates: Record<string, { releaseDate?: string | null; releaseYear?: number | null }>): SeriesGrouping {
  const g = built(main, spin);
  return { ...g, groups: g.groups.map((x) => ({ ...x, members: x.members.map((m) => ({ ...m, ...dates[m.title] })) })) };
}

test("next up skips an unpublished main book and moves on to the other groups", () => {
  const g = built(["One", "Two"], ["Side"]);
  const works = (unpublished: boolean) => [linked("One", "read"), linked("Two", "want_to_read", { unpublished })];
  expect(seriesStanding(compare(g, works(true)), NOW)).toEqual({
    main: null, also: { title: "Side", workId: null, groupName: "Spinoff: Built Spin" }, waiting: { title: "Two", workId: expect.any(Number) },
  });
  expect(seriesStanding(compare(g, works(false)), NOW).main?.title).toBe("Two");
});

test("next up skips an unpublished book for a later main one that is out", () => {
  const gc = compare(built(["One", "Two", "Three"]), [linked("One", "read"), linked("Two", "want_to_read", { unpublished: true })]);
  expect(seriesStanding(gc, NOW).main?.title).toBe("Three");
});

test("a book you don't own is skipped by its Hardcover date, or its year when January 1 stands for one", () => {
  const next = (d: { releaseDate?: string | null; releaseYear?: number | null }) =>
    seriesStanding(compare(dated(["One", "Two"], [], { Two: d }), [linked("One", "read")]), NOW);
  expect(next({ releaseDate: "2026-12-25", releaseYear: 2026 })).toEqual({ main: null, also: null, waiting: { title: "Two", workId: null } });
  expect(next({ releaseDate: "2027-01-01", releaseYear: 2027 }).main).toBeNull();
  // Out today, out this year on an unknown day, or with no date at all: readable.
  expect(next({ releaseDate: "2026-12-24", releaseYear: 2026 }).main?.title).toBe("Two");
  expect(next({ releaseDate: "2026-01-01", releaseYear: 2026 }).main?.title).toBe("Two");
  expect(next({ releaseDate: null, releaseYear: null }).main?.title).toBe("Two");
});

test("your own answer that a book is out beats a later Hardcover date, and a book you are reading is never skipped", () => {
  const g = dated(["One", "Two"], [], { Two: { releaseDate: "2027-05-05", releaseYear: 2027 } });
  const next = (status: string, unpublished: boolean | null) =>
    seriesStanding(compare(g, [linked("One", "read"), linked("Two", status, { unpublished })]), NOW).main?.title ?? null;
  expect(next("want_to_read", false)).toBe("Two");
  expect(next("want_to_read", null)).toBeNull();
  expect(next("in_progress", true)).toBe("Two");
});

test("in another group, next up is the first unread after the furthest read one, then the gap", () => {
  const g = built(["One"], ["S1", "S2", "S3"]);
  const also = (...read: string[]) => seriesStanding(compare(g, [linked("One", "read"), ...read.map((t) => linked(t, "read"))]), NOW).also?.title;
  expect(also("S2")).toBe("S3");
  expect(also("S2", "S3")).toBe("S1");
});

test("read up to is the furthest numbered read main book, whatever was read elsewhere", () => {
  const g = built(["One", "Two", "Three", "Four"], ["Side"]);
  const works = [linked("One", "read"), linked("Three", "read"), linked("Four", "abandoned"), linked("Side", "read")];
  expect(readUpTo(compare(g, works))?.title).toBe("Three");
  expect(readUpTo(compare(g, [linked("Side", "read")]))).toBeNull();
});

test("your own title names a book you own; two copies and a book you don't own keep Hardcover's", () => {
  const own = (title: string, hc: string) => w(title, "want_to_read", { linkedBookId: `B-${hc}` });
  const gc = compare(built(["One", "Two", "Three"]), [own("My One", "One"), own("Copy A", "Two"), own("Copy B", "Two")]);
  expect(gc.groups[0].rows.map(rowTitle)).toEqual(["My One", "Two", "Three"]);
  expect(seriesStanding(gc, NOW).main?.title).toBe("My One");
});
