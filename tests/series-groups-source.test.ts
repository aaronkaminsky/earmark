import { expect, test } from "vitest";
import {
  CANON_SERIES_ID, COMPARE_SERIES_ID, GROUP_ISBN, GROUP_SERIES_ID, GROUP_SLUG, fixtureProvider, fixtureSeriesSource,
} from "../app/providers/fixture.server";

test("the fixture source groups Group Saga into main, spinoff and stories, tagging and hiding as designed", async () => {
  const src = fixtureSeriesSource();
  const g = (await src.listGrouping!(GROUP_SERIES_ID))!;
  expect(g.groups.map((x) => x.kind)).toEqual(["main", "spinoff", "stories"]);
  expect(g.groups.map((x) => x.members.map((m) => m.title))).toEqual([
    ["Group Dawn", "Group Rising"], ["Group Side One", "Group Side Two"], ["Group Interlude"],
  ]);
  expect(g.groups[1].name).toBe("Group Side Stories");
  expect(g.groups[2].members[0].tags).toEqual(["in the anthology Mixed Tales"]);
  expect(g.tagged.map((m) => m.title)).toEqual(["Mixed Tales"]);
  expect(g.hidden.map((h) => [h.member.title, h.reason]).sort()).toEqual([
    ["Group Saga Box Set", "box set"], ["Grupo Ascenso", "other edition"],
  ]);
  const members = (await src.listMembers(GROUP_SERIES_ID))!;
  expect(members).toHaveLength(5);
  expect(members.map((m) => m.title)).not.toContain("Grupo Ascenso");
  expect(members.map((m) => m.title)).toContain("Group Rising"); // positive control at the same position
});

test("the fixture source honours the track mode: Issues drops compilation-flagged Group Rising for its translation", async () => {
  const src = fixtureSeriesSource();
  const titlesAt2 = (ms: { title: string; position: number | null }[]) => ms.filter((m) => m.position === 2).map((m) => m.title);
  expect(titlesAt2((await src.listMembers(GROUP_SERIES_ID, { mode: "volumes" }))!)).toEqual(["Group Rising"]);
  expect(titlesAt2((await src.listMembers(GROUP_SERIES_ID, { mode: "issues" }))!)).toEqual(["Grupo Ascenso"]);
  const issues = (await src.listGrouping!(GROUP_SERIES_ID, { mode: "issues" }))!;
  expect(issues.hidden.map((h) => [h.member.title, h.reason])).toContainEqual(["Group Rising", "other edition"]);
});

test("Canon and Compare still group into a single main series, positions 1-4", async () => {
  const src = fixtureSeriesSource();
  for (const id of [CANON_SERIES_ID, COMPARE_SERIES_ID]) {
    const g = (await src.listGrouping!(id))!;
    expect(g.groups.map((x) => x.kind)).toEqual(["main"]);
    expect(g.hidden).toEqual([]);
    expect((await src.listMembers(id))!.map((m) => m.position)).toEqual([1, 2, 3, 4]);
  }
});

test("Group Saga is reachable by ISBN, id, slug and title; unknown series are null", async () => {
  const src = fixtureSeriesSource();
  const match = { externalId: GROUP_SERIES_ID, name: "Group Saga", slug: GROUP_SLUG };
  expect([...(await src.booksByIsbn([GROUP_ISBN])).entries()]).toEqual([[GROUP_ISBN, { bookId: "HC-GRP-1", series: [match] }]]);
  expect(await src.findSeries({ id: Number(GROUP_SERIES_ID) })).toEqual(match);
  expect(await src.findSeries({ slug: GROUP_SLUG })).toEqual(match);
  expect((await fixtureProvider().searchWorks({ title: "Group Dawn" })).map((w) => w.isbns)).toEqual([[GROUP_ISBN]]);
  expect(await src.listGrouping!("424242")).toBeNull();
  expect(await src.listMembers("424242")).toBeNull();
});

test("a cache-only grouping is undefined until a normal call has listed the series", async () => {
  const src = fixtureSeriesSource();
  expect(await src.listGrouping!("777", { cacheOnly: true })).toBeUndefined();
  await src.listGrouping!(GROUP_SERIES_ID);
  expect((await src.listGrouping!(GROUP_SERIES_ID, { cacheOnly: true }))?.groups).toHaveLength(3);
});
