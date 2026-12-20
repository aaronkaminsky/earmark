import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { groupSeries, visibleMembers, type GroupKind, type SeriesGrouping } from "../app/lib/series-groups";
import type { RawSeriesEntry } from "../app/lib/series-match";
import { parseSeriesEntries } from "../app/providers/hardcover.server";

function load(seriesId: string) {
  const data = JSON.parse(readFileSync(`tests/fixtures/hardcover/series-${seriesId}.json`, "utf8"));
  return parseSeriesEntries(seriesId, data)!;
}

function titles(g: SeriesGrouping, kind: GroupKind, name?: string): string[] {
  const group = g.groups.find((x) => x.kind === kind && (name === undefined || x.name === name));
  return group ? group.members.map((m) => m.title) : [];
}

function member(g: SeriesGrouping, title: string) {
  return visibleMembers(g).find((m) => m.title === title)!;
}

function reason(g: SeriesGrouping, title: string) {
  return g.hidden.find((h) => h.member.title === title)?.reason;
}

test("Dragaera: Vlad Taltos is the main series, the Khaavren Romances a spinoff, the rest other or hidden", () => {
  const g = groupSeries("9980", load("9980"), "volumes");
  expect(titles(g, "main")).toEqual(["Jhereg", "Yendi", "Teckla", "Taltos", "Phoenix", "Athyra", "Orca", "Dragon", "Issola",
    "Dzur", "Jhegaala", "Iorich", "Tiassa", "Hawk", "Vallista", "Tsalmoth: A Vlad Taltos Novel", "Lyorn"]);
  // Taltos (18 readers) beats The Book of Taltos (121, a compilation) at #4: out-of-order readers.
  expect(titles(g, "spinoff", "The Khaavren Romances")).toEqual(
    ["The Phoenix Guards", "Five Hundred Years After", "The Paths of the Dead", "The Lord of Castle Black", "Sethra Lavode"]);
  expect(member(g, "The Paths of the Dead")).toMatchObject({ groupPosition: 3.1, tags: ["The Viscount of Adrilankha #1"] });
  expect(titles(g, "other")).toEqual(["Brokedown Palace", "The Baron of Magister Valley", "The Desecrator"].sort());
  expect(g.hidden).toHaveLength(16);
  expect(reason(g, "The Book of Jhereg")).toBe("other edition");
  expect(reason(g, "Steven Brust's Jhereg - The Graphic Novel")).toBe("adaptation");
  expect(reason(g, "Baron of Magister Valley")).toBe("few readers");
  expect(g.groups.map((x) => x.kind)).toEqual(["main", "spinoff", "other"]);
});

test("Locke & Key: compilation-flagged volumes are the main series in volumes mode; Issues empties it", () => {
  const vol = groupSeries("3404", load("3404"), "volumes");
  expect(titles(vol, "main")).toEqual([1, 2, 3, 4, 5, 6].map((n) => expect.stringContaining(`Vol. ${n}:`)));
  expect(titles(vol, "other")).toEqual(["Locke & Key: Heaven and Earth", "Locke & Key: The Golden Age"]);
  expect(member(vol, "Locke & Key: Heaven and Earth").tags).toEqual(["collection"]);
  expect(vol.hidden).toHaveLength(23);
  expect(reason(vol, "Locke & Key: Omnibus 1")).toBe("box set");
  expect(reason(vol, "Locke & Key: Master Edition, Volume 1")).toBe("other edition");
  expect(reason(vol, "Добро пожаловать в Лавкрафт")).toBe("few readers");
  const iss = groupSeries("3404", load("3404"), "issues");
  expect(visibleMembers(iss)).toEqual([]);
  expect(iss.hidden).toHaveLength(31);
});

test("Gideon Falls: non-compilation volumes are the main series and every translation is hidden", () => {
  const g = groupSeries("13036", load("13036"), "volumes");
  expect(titles(g, "main")).toHaveLength(6);
  expect(g.groups.map((x) => x.kind)).toEqual(["main"]);
  expect(g.hidden).toHaveLength(11);
  expect(reason(g, "Gideon Falls. Tom 1. Czarna Stodoła")).toBe("few readers");
});

test("Dresden: 19 main books, 38 stories with anthology tags, box sets and translations hidden", () => {
  const g = groupSeries("990", load("990"), "volumes");
  expect(titles(g, "main")).toHaveLength(19);
  expect(member(g, "Dead Beat").tags).toEqual([]); // the authorless 0-reader translation at #7 must not tag it
  expect(titles(g, "stories")).toHaveLength(38);
  // The Warrior (48) is the row; Mean Streets (114, 4 authors) is its tag: out-of-order readers.
  expect(member(g, "The Warrior")).toMatchObject({ group: "stories", groupPosition: 10.3, tags: ["in the anthology Mean Streets"] });
  expect(titles(g, "stories")).not.toContain("Mean Streets");
  expect(member(g, "Side Jobs: Stories from The Dresden Files").tags).toEqual(["collection"]);
  expect(member(g, "Shadowed Souls").tags).toEqual(["anthology"]);
  expect(member(g, "Blood Lite")).toMatchObject({ group: "stories", tags: ["anthology"] });
  expect(titles(g, "stories")).toEqual(expect.arrayContaining(["A Fistful of Warlocks", "Jury Duty", "The Law", "Christmas Eve"]));
  expect(g.hidden).toHaveLength(47);
  expect(reason(g, "The Dresden Files Collection 1-6")).toBe("box set");
  expect(reason(g, "Tormenta")).toBe("other edition");
  // The authorless 0-reader translation at #7 is a sibling of the representative: other edition, not few readers.
  expect(reason(g, "Барабаны зомби")).toBe("other edition");
});

test("hidden members carry no position; main members carry their main number", () => {
  const g = groupSeries("9980", load("9980"), "volumes");
  expect(member(g, "Jhereg").position).toBe(1);
  expect(g.hidden.length).toBeGreaterThan(0);
  expect(g.hidden.every((h) => h.member.position === null)).toBe(true);
});

test("Dresden: an anthology folded into a tag is listed in tagged, not in a group or hidden", () => {
  const g = groupSeries("990", load("990"), "volumes");
  const taggedTitles = g.tagged.map((m) => m.title);
  expect(taggedTitles).toContain("Mean Streets");
  expect(visibleMembers(g).map((m) => m.title)).not.toContain("Mean Streets");
  expect(g.hidden.map((h) => h.member.title)).not.toContain("Mean Streets");
  expect(g.tagged.every((m) => m.position === null)).toBe(true);
  // Positive control: the row Mean Streets tags is visible and not itself tagged.
  expect(member(g, "The Warrior").tags).toContain("in the anthology Mean Streets");
  expect(taggedTitles).not.toContain("The Warrior");
});

function entry(id: number, title: string, position: number | null,
  memberships: RawSeriesEntry["book"]["memberships"] = []): RawSeriesEntry {
  return {
    position,
    book: {
      id, title, releaseYear: null, releaseDate: null, compilation: false, usersCount: 50,
      authors: ["Saga Author"], memberships,
    },
  };
}

test("a spinoff needs a series shared by at least 2 surviving entries", () => {
  const g = groupSeries("1", [
    entry(1, "Book One", 1),
    entry(2, "Book Two", 2),
    entry(3, "Side A", null, [{ seriesId: "50", name: "Side Tales", position: 1 }]),
    entry(4, "Side B", null, [{ seriesId: "50", name: "Side Tales", position: 2 }]),
    entry(5, "Loner", null, [{ seriesId: "60", name: "Lone Series", position: 1 }]),
  ], "volumes");
  // Positive control: two survivors sharing a series form a spinoff.
  expect(titles(g, "spinoff", "Side Tales")).toEqual(["Side A", "Side B"]);
  expect(titles(g, "other")).toEqual(["Loner"]);
  expect(g.groups.some((x) => x.name === "Lone Series")).toBe(false);
});

type EntryOpts = { readers?: number; authors?: string[]; compilation?: boolean;
  memberships?: RawSeriesEntry["book"]["memberships"] };
function e(id: number, title: string, position: number | null, o: EntryOpts = {}): RawSeriesEntry {
  return {
    position,
    book: {
      id, title, releaseYear: null, releaseDate: null, compilation: o.compilation ?? false, usersCount: o.readers ?? 50,
      authors: o.authors ?? ["Saga Author"], memberships: o.memberships ?? [],
    },
  };
}

test("rule 4: an authorless 100-reader entry represents its number over a 3-reader sibling", () => {
  // Descender #2 Machine Moon has no authors on Hardcover.
  const g = groupSeries("1", [
    e(1, "Book One", 1),
    e(2, "Vol. 2 reprint", 2, { readers: 3 }),
    e(3, "Machine Moon", 2, { readers: 100, authors: [] }),
  ], "volumes");
  expect(titles(g, "main")).toEqual(["Book One", "Machine Moon"]);
  expect(reason(g, "Vol. 2 reprint")).toBe("other edition");
});

test("rule 4: a 3-author 28-reader entry represents its number", () => {
  // Runaways #5 Escape to New York lists writer, artist and colorist.
  const g = groupSeries("1", [
    e(1, "Book One", 1),
    e(2, "Escape Reprint", 5, { readers: 2 }),
    e(3, "Escape to New York", 5, { readers: 28, authors: ["Writer", "Artist", "Colorist"] }),
  ], "volumes");
  expect(titles(g, "main")).toEqual(["Book One", "Escape to New York"]);
  expect(member(g, "Escape to New York").tags).toEqual([]);
  expect(reason(g, "Escape Reprint")).toBe("other edition");
});

test("rule 4: the most-read entry at a number represents it though not by the series' author", () => {
  // Runaways #8 Dead End Kids is by Joss Whedon; the top entry's author is someone else.
  const g = groupSeries("1", [
    e(1, "Book One", 1, { readers: 1000 }),
    e(2, "Kids Reprint", 8, { readers: 2 }),
    e(3, "Dead End Kids", 8, { readers: 200, authors: ["Guest Writer"] }),
  ], "volumes");
  expect(titles(g, "main")).toEqual(["Book One", "Dead End Kids"]);
  expect(reason(g, "Dead End Kids")).toBeUndefined();
  expect(reason(g, "Kids Reprint")).toBe("other edition");
});

test("rule 4: a 0-reader edition loses to a 1,700-reader compilation in Volumes mode, wins in Issues", () => {
  // Jack Reacher #1: Killing Floor is flagged a compilation; a Polish edition has 0 readers.
  const input = [
    e(1, "Poziom śmierci", 1, { readers: 0 }),
    e(2, "Killing Floor", 1, { readers: 1700, compilation: true }),
    e(3, "Die Trying", 2),
  ];
  const vol = groupSeries("1", input, "volumes");
  expect(titles(vol, "main")).toEqual(["Killing Floor", "Die Trying"]);
  expect(reason(vol, "Poziom śmierci")).toBe("other edition");
  // Issues mode excludes compilations, so the 0-reader entry is the only eligible one (tier 3).
  const iss = groupSeries("1", input, "issues");
  expect(titles(iss, "main")).toEqual(["Poziom śmierci", "Die Trying"]);
  expect(reason(iss, "Killing Floor")).toBe("other edition");
});

test("rule 4: a well-read non-compilation beats a more-read compilation (tier 1 before tier 2)", () => {
  const g = groupSeries("1", [
    e(1, "The Book of Taltos", 4, { readers: 121, compilation: true }),
    e(2, "Taltos", 4, { readers: 18 }),
    e(3, "Jhereg", 1),
  ], "volumes");
  expect(titles(g, "main")).toEqual(["Jhereg", "Taltos"]);
  expect(reason(g, "The Book of Taltos")).toBe("other edition");
});

test("rule 4 siblings: a 3+-author well-read sibling at a main number is the representative's anthology tag", () => {
  const g = groupSeries("1", [
    e(1, "Book One", 1),
    e(2, "Zero Translation", 2, { readers: 0, authors: [] }),
    e(3, "Book Two", 2),
    e(4, "Big Anthology", 3, { readers: 20, authors: ["A1", "A2", "A3", "A4"] }),
    e(5, "Book Three", 3),
    e(6, "Three Hands", 4, { readers: 5, authors: ["A1", "A2", "A3"] }),
    e(7, "Book Four", 4),
    e(8, "Few Hands", 5, { readers: 4, authors: ["A1", "A2", "A3", "A4"] }),
    e(9, "Two Hands", 5, { readers: 20, authors: ["A1", "A2"] }),
    e(10, "Book Five", 5),
  ], "volumes");
  expect(titles(g, "main")).toEqual(["Book One", "Book Two", "Book Three", "Book Four", "Book Five"]);
  expect(member(g, "Book Three").tags).toEqual(["in the anthology Big Anthology"]);
  expect(member(g, "Book Four").tags).toEqual(["in the anthology Three Hands"]);
  expect(g.tagged.map((m) => m.title).sort()).toEqual(["Big Anthology", "Three Hands"]);
  // Positive controls: an authorless 0-reader sibling, a 4-reader one and a 2-author one are other editions, with no tag.
  expect(member(g, "Book Two").tags).toEqual([]);
  expect(member(g, "Book Five").tags).toEqual([]);
  expect(reason(g, "Zero Translation")).toBe("other edition");
  expect(reason(g, "Few Hands")).toBe("other edition");
  expect(reason(g, "Two Hands")).toBe("other edition");
});

test("rule 4: two same-titled anthology siblings give the representative one tag", () => {
  const g = groupSeries("1", [
    e(1, "Book One", 1),
    e(2, "Big Anthology", 2, { readers: 20, authors: ["A1", "A2", "A3"] }),
    e(3, "Big Anthology", 2, { readers: 10, authors: ["A1", "A2", "A3"] }),
    e(4, "Book Two", 2, { readers: 60 }),
  ], "volumes");
  expect(member(g, "Book Two").tags).toEqual(["in the anthology Big Anthology"]);
});

test("rule 1: the series' authors are the most-read entry's, not the first entry's", () => {
  const g = groupSeries("1", [
    e(1, "Fan Retelling", null, { readers: 10, authors: ["Other"] }),
    e(2, "Book One", 1, { readers: 900, authors: ["Main Author"] }),
    e(3, "Book Two", 2, { readers: 800, authors: ["Main Author"] }),
    e(4, "Side Book", null, { readers: 30, authors: ["Main Author"] }),
  ], "volumes");
  expect(reason(g, "Fan Retelling")).toBe("adaptation");
  expect(titles(g, "main")).toEqual(["Book One", "Book Two"]);
  // Positive control: an unnumbered entry by the series' author stays.
  expect(titles(g, "other")).toEqual(["Side Book"]);
});

test("rule 3: with no numbering of its own, the main group is the sub-series shared by the most entries", () => {
  const small = (n: number) => [{ seriesId: "S", name: "Small", position: n }];
  const big = (n: number) => [{ seriesId: "B", name: "Big", position: n }];
  const g = groupSeries("1", [
    e(1, "Small One", null, { memberships: small(1) }),
    e(2, "Small Two", null, { memberships: small(2) }),
    e(3, "Big One", null, { memberships: big(1) }),
    e(4, "Big Two", null, { memberships: big(2) }),
    e(5, "Big Three", null, { memberships: big(3) }),
  ], "volumes");
  expect(titles(g, "main")).toEqual(["Big One", "Big Two", "Big Three"]);
  expect(titles(g, "spinoff", "Small")).toEqual(["Small One", "Small Two"]);
});

test("rule 3: a membership held by only one entry never becomes the main group", () => {
  const g = groupSeries("1", [
    e(1, "Solo One", null, { memberships: [{ seriesId: "S", name: "Solo", position: 1 }] }),
    e(2, "Loose Book", null),
  ], "volumes");
  expect(g.groups.map((x) => x.kind)).toEqual(["other"]);
  expect(titles(g, "other")).toEqual(["Loose Book", "Solo One"]);
});

test("groups come in order main, stories, other whatever the input order", () => {
  const g = groupSeries("1", [
    e(1, "Loose Book", null),
    e(2, "Interlude", 1.5),
    e(3, "Book Two", 2),
    e(4, "Book One", 1),
  ], "volumes");
  expect(g.groups.map((x) => x.kind)).toEqual(["main", "stories", "other"]);
});

test("within a group, members are by number with the unnumbered last, then by title", () => {
  const g = groupSeries("1", [
    e(1, "Book One", 1), e(2, "Book Two", 2),
    e(3, "Zed Story", 1.5), e(4, "Alpha Story", 1.5), e(5, "Early Story", 0.5),
    e(6, "Anthology Late", null, { authors: [] }), e(7, "Anthology Early", null, { authors: [] }),
  ], "volumes");
  expect(titles(g, "stories")).toEqual(["Early Story", "Alpha Story", "Zed Story", "Anthology Early", "Anthology Late"]);
});

test("spinoffs come largest first, then by name", () => {
  const ms = (id: string, name: string, n: number) => [{ seriesId: id, name, position: n }];
  const g = groupSeries("1", [
    e(1, "Book One", 1), e(2, "Book Two", 2),
    e(3, "Gamma A", null, { memberships: ms("G", "Gamma", 1) }), e(4, "Gamma B", null, { memberships: ms("G", "Gamma", 2) }),
    e(5, "Zeta A", null, { memberships: ms("Z", "Zeta", 1) }), e(6, "Zeta B", null, { memberships: ms("Z", "Zeta", 2) }),
    e(7, "Zeta C", null, { memberships: ms("Z", "Zeta", 3) }),
    e(8, "Beta A", null, { memberships: ms("B", "Beta", 1) }), e(9, "Beta B", null, { memberships: ms("B", "Beta", 2) }),
  ], "volumes");
  expect(g.groups.map((x) => x.name)).toEqual([null, "Zeta", "Beta", "Gamma"]);
});

test("duplicate: of two unnumbered entries with the same normalized title, the most-read stays", () => {
  // "The Foo" and "Foo!" differ only by case, a leading "The" and punctuation; the less-read comes first.
  const g = groupSeries("1", [
    e(1, "Book One", 1), e(2, "Book Two", 2),
    e(3, "The Foo", null, { readers: 10 }),
    e(4, "Foo!", null, { readers: 40 }),
  ], "volumes");
  expect(titles(g, "other")).toEqual(["Foo!"]);
  expect(reason(g, "The Foo")).toBe("duplicate");
});

test("duplicate: an unnumbered entry or a story titled like a main row is hidden", () => {
  const g = groupSeries("1", [
    e(1, "Book One", 1), e(2, "Book Two", 2),
    e(3, "Book One", null, { readers: 500 }),
    e(4, "book two!", 1.5, { readers: 500 }),
    e(5, "Book Three", null),
    e(6, "Interlude", 1.5),
  ], "volumes");
  expect(reason(g, "book two!")).toBe("duplicate");
  expect(g.hidden.filter((h) => h.member.title === "Book One").map((h) => h.reason)).toEqual(["duplicate"]);
  // Positive controls: distinct titles stay, as other and as a story.
  expect(titles(g, "other")).toEqual(["Book Three"]);
  expect(titles(g, "stories")).toEqual(["Interlude"]);
});

test("duplicate: an unnumbered entry titled like a kept story is hidden", () => {
  const g = groupSeries("1", [
    e(1, "Book One", 1), e(2, "Book Two", 2),
    e(3, "Interlude", null, { readers: 500 }),
    e(4, "Interlude", 1.5, { readers: 6 }),
  ], "volumes");
  expect(titles(g, "stories")).toEqual(["Interlude"]);
  expect(g.hidden.map((h) => [h.member.externalId, h.reason])).toEqual([["3", "duplicate"]]);
});

test("duplicate: an entry whose base title is a kept row's title is hidden", () => {
  // Kingkiller and Revelation Space: ", Book 1" / ", part 1" copies of the main books.
  const g = groupSeries("1", [
    e(1, "The Name of the Wind", 1), e(2, "The Wise Man's Fear", 2), e(3, "Revelation Space", 3),
    e(4, "The Name of the Wind, Book 1", 1.1, { readers: 400 }),
    e(5, "The Wise Man's Fear, VOLUME 2", null, { readers: 400 }),
    e(6, "Revelation Space, part 1", null, { readers: 400 }),
    e(7, "Revelation Space - The Graphic Novel", null, { readers: 400 }),
    e(8, "The Name of the Wind: Tenth Anniversary Edition", null, { readers: 400 }),
    e(9, "Revelation Space, part 2b", null, { readers: 400 }),
    e(10, "Chasm City", null),
  ], "volumes");
  for (const t of ["The Name of the Wind, Book 1", "The Wise Man's Fear, VOLUME 2", "Revelation Space, part 1",
    "Revelation Space - The Graphic Novel", "The Name of the Wind: Tenth Anniversary Edition"]) {
    expect(reason(g, t)).toBe("duplicate");
  }
  // Positive controls: a distinct title, and a suffix that isn't ", part N", stay.
  expect(titles(g, "other")).toEqual(["Chasm City", "Revelation Space, part 2b"]);
  expect(titles(g, "stories")).toEqual([]);
});

test("duplicate: of two stories sharing a base title, the most-read stays", () => {
  // Jack Reacher 19.1: "Good and Valuable Consideration" and its subtitled edition, less-read first.
  const plain = e(1, "Good and Valuable Consideration", 19.1, { readers: 30 });
  const subtitled = e(2, "Good and Valuable Consideration: Jack Reacher vs. Nick Heller", 19.1, { readers: 60 });
  const mains = [e(10, "Killing Floor", 1), e(11, "Die Trying", 2)];
  const g = groupSeries("1", [...mains, plain, subtitled], "volumes");
  expect(titles(g, "stories")).toEqual([subtitled.book.title]);
  expect(reason(g, plain.book.title)).toBe("duplicate");
  // Readers swapped: the plain title stays instead.
  const swapped = groupSeries("1", [...mains, { ...plain, book: { ...plain.book, usersCount: 90 } }, subtitled], "volumes");
  expect(titles(swapped, "stories")).toEqual([plain.book.title]);
  expect(reason(swapped, subtitled.book.title)).toBe("duplicate");
});

test("duplicate: titles that share only a base title are different books", () => {
  // Locke & Key: every volume's base title is "Locke & Key", as is Heaven and Earth's.
  const g = groupSeries("1", [
    e(1, "Locke & Key, Vol. 1: Welcome to Lovecraft", 1), e(2, "Locke & Key, Vol. 2: Head Games", 2),
    e(3, "Locke & Key: Heaven and Earth", null),
  ], "volumes");
  expect(titles(g, "other")).toEqual(["Locke & Key: Heaven and Earth"]);
  expect(g.hidden).toEqual([]);
});

test("box set: a 2-in-1 edition and a title ending in collection are box sets; Collected Stories is not", () => {
  const g = groupSeries("1", [
    e(1, "Book One", 1), e(2, "Book Two", 2),
    e(3, "Paper Girls (2-in-1 Edition), Book One", 1),
    e(4, "The Revelation Space Collection", null),
    e(5, "The Saga Collection.", 0.1),
    e(6, "Collected Stories", null),
    e(7, "A Collection of Tales", null),
  ], "volumes");
  expect(reason(g, "Paper Girls (2-in-1 Edition), Book One")).toBe("box set");
  expect(reason(g, "The Revelation Space Collection")).toBe("box set");
  expect(reason(g, "The Saga Collection.")).toBe("box set");
  // Positive controls: "collection" mid-title, or "Collected", is not a box set.
  expect(titles(g, "other")).toEqual(["A Collection of Tales", "Collected Stories"]);
  expect(titles(g, "main")).toEqual(["Book One", "Book Two"]);
});

test("an Untitled placeholder is hidden as placeholder, before any other rule", () => {
  const g = groupSeries("1", [
    e(3, "Untitled", 3, { readers: 14 }),
    e(1, "Alpha", 1, { readers: 100 }),
    e(4, "Untitled Hill 3 Of 3", null, { readers: 40 }),
    e(2, "Beta", 2, { readers: 90 }),
  ], "volumes");
  expect(reason(g, "Untitled")).toBe("placeholder");
  expect(reason(g, "Untitled Hill 3 Of 3")).toBe("placeholder");
  expect(titles(g, "main")).toEqual(["Alpha", "Beta"]);
  // Positive control: the visible titles are there, and no Untitled title is visible.
  expect(visibleMembers(g).map((m) => m.title)).toEqual(expect.arrayContaining(["Alpha", "Beta"]));
  expect(visibleMembers(g).map((m) => m.title).filter((t) => t.startsWith("Untitled"))).toEqual([]);
});

test("only a leading Untitled word is a placeholder", () => {
  const g = groupSeries("1", [
    e(1, "Book One", 1), e(2, "Book Two", 2),
    e(4, "Untitledness", 2.6, { readers: 60 }),
    e(5, "untitled", 4, { readers: 20 }),
    e(3, "The Untitled Project", 2.5, { readers: 60 }),
  ], "volumes");
  // Positive control: the mid-title and non-word matches stay visible in the stories group.
  expect(titles(g, "stories")).toEqual(["The Untitled Project", "Untitledness"]);
  expect(reason(g, "The Untitled Project")).toBeUndefined();
  expect(reason(g, "Untitledness")).toBeUndefined();
  expect(reason(g, "untitled")).toBe("placeholder");
});

test("an Untitled box set is a placeholder, not a box set", () => {
  const g = groupSeries("1", [
    e(1, "Alpha", 1, { readers: 100 }),
    e(2, "Beta", 2, { readers: 90 }),
    e(3, "Untitled Box Set 1-3", null, { readers: 40 }),
  ], "volumes");
  expect(reason(g, "Untitled Box Set 1-3")).toBe("placeholder");
  // Positive control: the same title without the Untitled lead is a box set.
  const h = groupSeries("1", [
    e(1, "Alpha", 1, { readers: 100 }), e(2, "Beta", 2, { readers: 90 }), e(3, "Hill Box Set 1-3", null, { readers: 40 }),
  ], "volumes");
  expect(reason(h, "Hill Box Set 1-3")).toBe("box set");
});

test("a few-readers story put back joins the stories group", () => {
  const input = [
    e(1, "Alpha", 1), e(2, "Beta", 2),
    e(7, "Late Story", 1.7, { readers: 40 }),
    e(5, "Early Story", 1.5, { readers: 3 }),
  ];
  const before = groupSeries("1", input, "volumes");
  expect(reason(before, "Early Story")).toBe("few readers");
  expect(titles(before, "stories")).toEqual(["Late Story"]);
  const g = groupSeries("1", input, "volumes", new Set(["5"]));
  expect(titles(g, "stories")).toEqual(["Early Story", "Late Story"]);
  expect(member(g, "Early Story").shown).toBe(true);
  expect(member(g, "Late Story").shown).toBeUndefined();
  expect(g.hidden).toEqual([]);
});

test("a placeholder, a box set and an adaptation put back are not hidden", () => {
  const input = [
    e(1, "Alpha", 1, { readers: 100 }), e(2, "Beta", 2, { readers: 90 }),
    e(3, "Untitled Hill 3 Of 3", null),
    e(4, "Hill Box Set 1-3", null),
    e(5, "Fan Retelling", null, { authors: ["Someone Else"] }),
  ];
  const before = groupSeries("1", input, "volumes");
  expect(before.hidden.map((h) => h.reason).sort()).toEqual(["adaptation", "box set", "placeholder"]);
  const g = groupSeries("1", input, "volumes", new Set(["3", "4", "5"]));
  expect(g.hidden).toEqual([]);
  expect(titles(g, "other")).toEqual(["Fan Retelling", "Hill Box Set 1-3", "Untitled Hill 3 Of 3"]);
  expect(titles(g, "main")).toEqual(["Alpha", "Beta"]);
});

test("a put-back duplicate stays", () => {
  const input = [
    e(1, "Alpha", 1), e(2, "Beta", 2),
    e(4, "Twin Tale", null, { readers: 10 }),
    e(3, "Twin Tale", null, { readers: 30 }),
  ];
  const before = groupSeries("1", input, "volumes");
  expect(reason(before, "Twin Tale")).toBe("duplicate");
  expect(before.hidden[0].member.externalId).toBe("4");
  const g = groupSeries("1", input, "volumes", new Set(["4"]));
  expect(g.hidden).toEqual([]);
  expect(g.groups.find((x) => x.kind === "other")!.members.map((m) => m.externalId).sort()).toEqual(["3", "4"]);
});

test("a put-back entry that loses its main number goes to Other tagged #N", () => {
  const input = [
    e(1, "Alpha", 1), e(2, "Beta", 2),
    e(11, "Third Reprint", 3, { readers: 10 }),
    e(10, "Third", 3, { readers: 100 }),
  ];
  const before = groupSeries("1", input, "volumes");
  expect(reason(before, "Third Reprint")).toBe("other edition");
  const g = groupSeries("1", input, "volumes", new Set(["11"]));
  expect(titles(g, "main")).toEqual(["Alpha", "Beta", "Third"]);
  expect(g.hidden).toEqual([]);
  expect(titles(g, "other")).toEqual(["Third Reprint"]);
  expect(member(g, "Third Reprint")).toMatchObject({ tags: ["#3"], shown: true, group: "other" });
});

test("a shown box set never wins the representative of its number", () => {
  const input = [
    e(1, "Alpha", 1), e(2, "Beta", 2),
    e(20, "Hill Box Set 1-3", 3, { readers: 500 }),
    e(10, "Third", 3, { readers: 100 }),
  ];
  const before = groupSeries("1", input, "volumes");
  expect(reason(before, "Hill Box Set 1-3")).toBe("box set");
  expect(titles(before, "main")).toEqual(["Alpha", "Beta", "Third"]);
  const g = groupSeries("1", input, "volumes", new Set(["20"]));
  expect(titles(g, "main")).toEqual(["Alpha", "Beta", "Third"]);
  expect(g.hidden).toEqual([]);
  expect(titles(g, "other")).toEqual(["Hill Box Set 1-3"]);
  expect(member(g, "Hill Box Set 1-3")).toMatchObject({ tags: ["#3"], shown: true });
});

test("a shown anthology sharing a number with a story stays a story row", () => {
  const input = [
    e(1, "Alpha", 1), e(2, "Beta", 2),
    e(5, "Solo Story", 2.5, { readers: 40 }),
    e(6, "Many Hands", 2.5, { readers: 30, authors: ["A", "B", "C"] }),
  ];
  const before = groupSeries("1", input, "volumes");
  expect(titles(before, "stories")).toEqual(["Solo Story"]);
  expect(before.tagged.map((m) => m.title)).toEqual(["Many Hands"]);
  const g = groupSeries("1", input, "volumes", new Set(["6"]));
  expect(titles(g, "stories")).toEqual(["Many Hands", "Solo Story"]);
  expect(member(g, "Many Hands")).toMatchObject({ shown: true, tags: ["anthology"] });
});

test("shown does not change the representative", () => {
  const input = [
    e(1, "Alpha", 1), e(2, "Beta", 2),
    e(11, "Third Reprint", 3, { readers: 10 }),
    e(10, "Third", 3, { readers: 100 }),
  ];
  const g = groupSeries("1", input, "volumes", new Set(["10"]));
  expect(titles(g, "main")).toEqual(["Alpha", "Beta", "Third"]);
  expect(member(g, "Third").shown).toBe(true);
  expect(reason(g, "Third Reprint")).toBe("other edition");
  expect(titles(g, "other")).toEqual([]);
});

test("groupSeries carries coverUrl onto the member", () => {
  const entries = load("9980");
  entries.find((e) => e.book.title === "Jhereg")!.book.coverUrl = "https://assets.hardcover.app/jhereg.jpg";
  const g = groupSeries("9980", entries, "volumes");
  expect(member(g, "Jhereg").coverUrl).toBe("https://assets.hardcover.app/jhereg.jpg");
  expect(member(g, "Yendi").coverUrl ?? null).toBeNull();
});

const crowdedIssues = ["665725", "665724", "665603", "665593", "665592", "665723"];
const vol = (e: RawSeriesEntry): RawSeriesEntry => ({ ...e, book: { ...e.book, compilation: true } });

test("Crowded: in Volumes mode the issues are hidden and the volumes are 1 and 2", () => {
  const g = groupSeries("13035", load("13035"), "volumes");
  expect(titles(g, "main")).toEqual(["Crowded, Vol. 1: Soft Apocalypse", "Crowded, Vol. 2: Glitter Dystopia"]);
  expect(member(g, "Crowded, Vol. 2: Glitter Dystopia").position).toBe(2);
  expect(reason(g, "Crowded #3")).toBe("single issue");
  expect(g.hidden.filter((h) => h.reason === "single issue")).toHaveLength(6);
});

test("an issue title after a comma or with a decimal is a single issue", () => {
  const g = groupSeries("1", [
    vol(entry(1, "Saga, Vol. 1", 1)), entry(2, "Saga, #7", 7), entry(3, "Saga #8.5", 8.5), vol(entry(4, "Saga, Vol. 2", 7)),
  ], "volumes");
  expect(reason(g, "Saga, #7")).toBe("single issue");
  expect(reason(g, "Saga #8.5")).toBe("single issue");
  expect(titles(g, "main")).toEqual(["Saga, Vol. 1", "Saga, Vol. 2"]);
  expect(member(g, "Saga, Vol. 2").position).toBe(2);
});

test("a compilation titled with #N is not a single issue", () => {
  const g = groupSeries("1", [vol(entry(1, "Saga Deluxe #1", 1)), vol(entry(2, "Saga, Vol. 2", 2))], "volumes");
  expect(g.hidden).toEqual([]);
});

test("Issues mode keeps single issues", () => {
  const g = groupSeries("13035", load("13035"), "issues");
  expect(reason(g, "Crowded #3")).toBeUndefined();
  expect(titles(g, "main")).toContain("Crowded #3");
});

test("a put-back issue stays, and with every issue put back nothing is renumbered", () => {
  const g = groupSeries("13035", load("13035"), "volumes", new Set(crowdedIssues));
  expect(g.hidden.filter((h) => h.reason === "single issue")).toEqual([]);
  expect(visibleMembers(g).find((m) => m.title === "Crowded #3")).toBeDefined();
  expect(member(g, "Crowded, Vol. 2: Glitter Dystopia").position).toBe(7);
});

test("without issues, a Vol. N title keeps Hardcover's number", () => {
  const g = groupSeries("1", [
    entry(1, "Hammer", 1), entry(2, "Hammer: Book Two", 2), vol(entry(3, "Hammer Library Edition, Vol. 2", 3)),
  ], "volumes");
  expect(member(g, "Hammer Library Edition, Vol. 2").position).toBe(3);
});

test("where issues were hidden, volumes without a number in the title are numbered in Hardcover's order", () => {
  const g = groupSeries("1", [
    vol(entry(1, "Alex + Ada", 1)), entry(2, "Alex + Ada #1", 1), entry(3, "Alex + Ada #6", 6),
    vol({ ...entry(4, "Alex + Ada", 6), book: { ...entry(4, "Alex + Ada", 6).book, id: 4 } }), vol(entry(5, "Alex + Ada", 11)), entry(6, "Alex + Ada #12", 12),
  ], "volumes");
  expect(visibleMembers(g).filter((m) => m.group === "main").map((m) => [m.externalId, m.position])).toEqual([["1", 1], ["4", 2], ["5", 3]]);
});

test("one issue put back while the rest stay hidden is listed outside the main series and doesn't take a volume's number", () => {
  const g = groupSeries("13035", load("13035"), "volumes", new Set(["665724"]));
  expect(titles(g, "main")).toEqual(["Crowded, Vol. 1: Soft Apocalypse", "Crowded, Vol. 2: Glitter Dystopia"]);
  expect(member(g, "Crowded, Vol. 2: Glitter Dystopia").position).toBe(2);
  expect(titles(g, "other")).toContain("Crowded #2");
  expect(g.hidden.filter((h) => h.reason === "single issue")).toHaveLength(5);
});

test("a well-read issue put back doesn't push the volume out of its number", () => {
  const g = groupSeries("1", [
    vol(entry(1, "Saga, Vol. 1", 1)), entry(2, "Saga #1", 1), entry(3, "Saga #2", 2), vol(entry(4, "Saga, Vol. 2", 7)), entry(5, "Saga #7", 7),
  ], "volumes", new Set(["3"]));
  expect(titles(g, "main")).toEqual(["Saga, Vol. 1", "Saga, Vol. 2"]);
  expect(member(g, "Saga, Vol. 2").position).toBe(2);
  expect(titles(g, "other")).toContain("Saga #2");
});
