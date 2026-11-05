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
