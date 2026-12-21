import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, pairingRejection, release, series, seriesWork, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";
import { matchKey } from "../app/lib/normalize";
import { keepPosition, markUnlistedOk, rejectPairing } from "../app/lib/series-answers.server";
import { loadComparison } from "../app/lib/series-compare.server";
import { setSeriesKind } from "../app/lib/series.server";
import { allRows, type GroupedComparison } from "../app/lib/series-standing";
import { GROUP_SERIES_ID, fixtureSeriesSource } from "../app/providers/fixture.server";
import type { CacheOpts, SeriesMember, SeriesSource } from "../app/providers/types";

const member = (pos: number, title: string): SeriesMember =>
  ({ externalId: `HB${pos}`, title, authors: ["Load Author"], position: pos, releaseDate: null, releaseYear: 2001 });

function stub(members: SeriesMember[] | undefined, isbnBooks: Record<string, string> = {}) {
  const seen: CacheOpts[] = [];
  const source: SeriesSource = {
    name: "stub",
    async booksByIsbn(isbns, opts = {}) {
      seen.push(opts);
      return new Map(isbns.filter((i) => isbnBooks[i]).map((i) => [i, { bookId: isbnBooks[i], series: [] }]));
    },
    async listMembers(_id, opts = {}) { seen.push(opts); return members; },
    async findSeries() { return null; },
  };
  return { source, seen };
}

function seed(db: ReturnType<typeof createTestDb>, books: { title: string; isbn: string; pos: number | null }[]) {
  for (const b of books) {
    const { workId } = ingestCandidate(db, { provider: "t", externalId: b.title, title: b.title, authors: ["Load Author"],
      isbns: [b.isbn], seriesName: "Load Saga", seriesPosition: b.pos ?? undefined });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const id = db.select().from(series).all().find((s) => s.name === "Load Saga")!.id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 77, hardcoverName: "Load Saga", hardcoverSlug: "load-saga" })
    .where(eq(series.id, id)).run();
  return id;
}

const unlisted = (c: GroupedComparison) => c.groups.flatMap((g) => g.unlisted);

test("an unmatched series is null without asking the source", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Load One", isbn: "9780000000400", pos: 1 }]);
  db.update(series).set({ hardcoverStatus: "unmatched", hardcoverSeriesId: null }).where(eq(series.id, id)).run();
  const { source, seen } = stub([member(1, "Load One")]);
  expect(await loadComparison(db, source, id, { cacheOnly: true })).toBeNull();
  expect(seen).toEqual([]);
});

test("cacheOnly is passed through, and uncached members give null", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Load One", isbn: "9780000000400", pos: 1 }]);
  const { source, seen } = stub(undefined);
  expect(await loadComparison(db, source, id, { cacheOnly: true })).toBeNull();
  expect(seen).toEqual([{ cacheOnly: true, mode: "volumes", shown: new Set() }]);
});

test("the series' track mode is passed through", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Load One", isbn: "9780000000400", pos: 1 }]);
  db.update(series).set({ trackMode: "issues" }).where(eq(series.id, id)).run();
  const { source, seen } = stub(undefined);
  await loadComparison(db, source, id, { cacheOnly: true });
  expect(seen).toEqual([{ cacheOnly: true, mode: "issues", shown: new Set() }]);
});

test("works carry their link, ISBN book and the follow's release states", async () => {
  const db = createTestDb();
  const id = seed(db, [
    { title: "Load One", isbn: "9780000000400", pos: 1 },
    { title: "Load Two Special", isbn: "9780000000401", pos: null },
    { title: "Load Stray", isbn: "9780000000402", pos: 7 },
  ]);
  const one = db.select().from(externalId).all().find((x) => x.value === "Load One")!.entityId;
  db.insert(externalId).values({ entityType: "work", entityId: one, provider: "hardcover", value: "HB1" }).run();
  setSeriesFollowStatus(db, id, "active");
  db.insert(release).values({ followId: getSeriesFollow(db, id)!.id, title: "Load Three", provider: "hardcover",
    providerRef: "HB3", matchKey: matchKey("Load Three", "Load Author"), state: "dismissed" }).run();
  const { source, seen } = stub([member(1, "Load One"), member(2, "Load Two"), member(3, "Load Three"), member(4, "Load Four")],
    { "9780000000401": "HB2" });
  const c = (await loadComparison(db, source, id, { cacheOnly: false }))!;
  expect(allRows(c).map((r) => [r.member.title, r.kind])).toEqual([
    ["Load One", "owned"], ["Load Two", "assumed"], ["Load Three", "dismissed"], ["Load Four", "missing"],
  ]);
  expect(unlisted(c).map((x) => x.title)).toEqual(["Load Stray"]);
  expect(seen.every((o) => o.cacheOnly === false)).toBe(true);
});

test("cacheOnly reaches the ISBN lookups; an uncached ISBN gives no identity", async () => {
  const db = createTestDb();
  const id = seed(db, [
    { title: "Load One", isbn: "9780000000410", pos: 1 },
    { title: "Load Zed", isbn: "9780000000411", pos: null },
  ]);
  const { source, seen } = stub([member(1, "Load One")], { "9780000000410": "HB1" });
  const c = (await loadComparison(db, source, id, { cacheOnly: true }))!;
  expect(seen).toEqual([{ cacheOnly: true, mode: "volumes", shown: new Set() }, { cacheOnly: true }]);
  expect(allRows(c).map((r) => [r.member.title, r.kind, r.kind === "assumed" ? r.via : null])).toEqual([
    ["Load One", "assumed", "isbn"],
  ]);
  expect(unlisted(c).map((x) => x.title)).toEqual(["Load Zed"]);
});

test("a work whose ISBN book lists this Hardcover series is in the list, not an extra", async () => {
  const db = createTestDb();
  const id = seed(db, [
    { title: "Load One", isbn: "9780000000430", pos: 1 },
    { title: "Load Omnibus", isbn: "9780000000431", pos: null },
    { title: "Load Stray", isbn: "9780000000432", pos: 7 },
  ]);
  const inSeries = { externalId: "77", name: "Load Saga", slug: "load-saga" };
  const elsewhere = { externalId: "999", name: "Other", slug: "other" };
  const books: Record<string, { bookId: string; series: typeof inSeries[] }> = {
    "9780000000431": { bookId: "HB-OMNI", series: [elsewhere, inSeries] },
    "9780000000432": { bookId: "HB-STRAY", series: [elsewhere] },
  };
  const source: SeriesSource = {
    name: "stub",
    async booksByIsbn(isbns) { return new Map(isbns.filter((i) => books[i]).map((i) => [i, books[i]])); },
    async listMembers() { return [member(1, "Load One")]; },
    async findSeries() { return null; },
  };
  const c = (await loadComparison(db, source, id, { cacheOnly: true }))!;
  expect(unlisted(c).map((x) => x.title).sort()).toEqual(["Load Omnibus", "Load Stray"]);
  expect(unlisted(c).find((x) => x.title === "Load Omnibus")!.inHardcoverList).toBe(true);
  expect(unlisted(c).find((x) => x.title === "Load Stray")!.inHardcoverList).toBe(false);
});

test("a release on another follow does not mark this series' member", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Load One", isbn: "9780000000420", pos: 1 }]);
  setSeriesFollowStatus(db, id, "active");
  db.insert(release).values({ followId: getSeriesFollow(db, id)!.id, title: "Load Three", provider: "hardcover",
    providerRef: "HB3", matchKey: matchKey("Load Three", "Load Author"), state: "dismissed" }).run();
  db.insert(series).values({ name: "Other Saga", hardcoverStatus: "manual", hardcoverSeriesId: 88 }).run();
  const otherId = db.select().from(series).all().find((s) => s.name === "Other Saga")!.id;
  setSeriesFollowStatus(db, otherId, "active");
  db.insert(release).values({ followId: getSeriesFollow(db, otherId)!.id, title: "Load Four", provider: "hardcover",
    providerRef: "HB4x", matchKey: matchKey("Load Four", "Load Author"), state: "dismissed" }).run();
  const { source } = stub([member(1, "Load One"), member(2, "Load Two"), member(3, "Load Three"), member(4, "Load Four")]);
  const c = (await loadComparison(db, source, id, { cacheOnly: false }))!;
  const four = allRows(c).find((r) => r.member.title === "Load Four")!;
  expect(four.kind).toBe("missing");
  expect(four.kind === "missing" && four.release).toBeNull();
  const three = allRows(c).find((r) => r.member.title === "Load Three")!;
  expect(three.kind).toBe("dismissed");
});

test("a source with only listMembers gives a main group of the positioned members, the rest in other", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Load One", isbn: "9780000000440", pos: 1 }]);
  const loose = { ...member(9, "Load Loose"), externalId: "HB-LOOSE", position: null };
  // Out of order on purpose: the main group is sorted by position.
  const { source } = stub([member(2, "Load Two"), loose, member(1, "Load One")]);
  const c = (await loadComparison(db, source, id, { cacheOnly: false }))!;
  expect(c.groups.map((g) => [g.kind, g.name, g.rows.map((r) => r.member.title), g.read, g.total])).toEqual([
    ["main", null, ["Load One", "Load Two"], 1, 2],
    ["other", null, ["Load Loose"], 0, 1],
  ]);
  expect(c.hidden).toEqual([]);
  expect(c.trackMode).toBe("volumes");
});

function seedGroupSaga(db: ReturnType<typeof createTestDb>, linkTo: string | null) {
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "my-box", title: "My Group Box", authors: ["Group Testauthor"],
    isbns: [], seriesName: "Group Saga" });
  upsertLibraryEntry(db, workId, { status: "want_to_read" });
  if (linkTo) db.insert(externalId).values({ entityType: "work", entityId: workId, provider: "hardcover", value: linkTo }).run();
  const id = db.select().from(series).all().find((s) => s.name === "Group Saga")!.id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: Number(GROUP_SERIES_ID), hardcoverName: "Group Saga",
    hardcoverSlug: "group-saga" }).where(eq(series.id, id)).run();
  return id;
}

test("an owned box set, hidden by the grouping, appears in other tagged box set", async () => {
  const db = createTestDb();
  const id = seedGroupSaga(db, "HC-GRP-BOX");
  const c = (await loadComparison(db, fixtureSeriesSource(), id, { cacheOnly: false }))!;
  expect(c.groups.map((g) => g.kind)).toEqual(["main", "spinoff", "stories", "other"]);
  const other = c.groups.at(-1)!;
  expect(other.rows.map((r) => [r.member.title, r.kind, (r.member as { tags?: string[] }).tags])).toEqual([
    ["Group Saga Box Set", "owned", ["box set"]],
  ]);
  expect(unlisted(c)).toEqual([]);
  expect(c.hidden.map((h) => h.title)).toEqual(["Grupo Ascenso"]);
});

test("positive control: the same box set unowned is in no group, and listed in hidden", async () => {
  const db = createTestDb();
  const id = seedGroupSaga(db, null);
  const c = (await loadComparison(db, fixtureSeriesSource(), id, { cacheOnly: false }))!;
  expect(c.groups.map((g) => g.kind)).toEqual(["main", "spinoff", "stories"]);
  expect(allRows(c).map((r) => r.member.title)).not.toContain("Group Saga Box Set");
  expect(c.hidden.map((h) => [h.title, h.reason]).sort()).toEqual([["Group Saga Box Set", "box set"], ["Grupo Ascenso", "other edition"]]);
  expect(unlisted(c).map((x) => x.title)).toEqual(["My Group Box"]);
});

test("a work linked to an anthology that is only a tag appears in other, tagged anthology", async () => {
  const db = createTestDb();
  const id = seedGroupSaga(db, "HC-GRP-MIX");
  const c = (await loadComparison(db, fixtureSeriesSource(), id, { cacheOnly: false }))!;
  expect(c.groups.at(-1)!.rows.map((r) => [r.member.title, r.kind, (r.member as { tags?: string[] }).tags])).toEqual([
    ["Mixed Tales", "owned", ["anthology"]],
  ]);
});

test("a work with two links, a hidden edition's first, is owned on the visible row", async () => {
  const db = createTestDb();
  const id = seedGroupSaga(db, "HC-GRP-2-ES");
  const workId = db.select().from(externalId).all().find((x) => x.value === "HC-GRP-2-ES")!.entityId;
  db.insert(externalId).values({ entityType: "work", entityId: workId, provider: "hardcover", value: "HC-GRP-2" }).run();
  const c = (await loadComparison(db, fixtureSeriesSource(), id, { cacheOnly: false }))!;
  expect(allRows(c).find((r) => r.member.title === "Group Rising")).toMatchObject({ kind: "owned", work: { workId } });
  expect(allRows(c).map((r) => r.member.title)).not.toContain("Grupo Ascenso");
  expect(c.hidden.map((h) => h.title)).toContain("Grupo Ascenso");
});

test("positive control: with only the hidden edition's link, the work is rescued into other", async () => {
  const db = createTestDb();
  const id = seedGroupSaga(db, "HC-GRP-2-ES");
  const c = (await loadComparison(db, fixtureSeriesSource(), id, { cacheOnly: false }))!;
  expect(allRows(c).find((r) => r.member.title === "Group Rising")!.kind).toBe("missing");
  expect(c.groups.at(-1)!.rows.map((r) => [r.member.title, r.kind])).toEqual([["Grupo Ascenso", "owned"]]);
});

test("hidden entries carry their book id", async () => {
  const db = createTestDb();
  const id = seedGroupSaga(db, null);
  const c = (await loadComparison(db, fixtureSeriesSource(), id, { cacheOnly: false }))!;
  const grouping = (await fixtureSeriesSource().listGrouping!(GROUP_SERIES_ID))!;
  expect(c.hidden.length).toBeGreaterThan(0);
  expect(c.hidden.map((h) => [h.title, h.bookId]).sort()).toEqual(
    grouping.hidden.map((h) => [h.member.title, h.member.externalId]).sort());
  expect(c.hidden.every((h) => h.bookId !== "" && h.bookId != null)).toBe(true);
});

test("a kind set on a series membership moves its book to that group, re-tallied; clearing it puts it back", async () => {
  const db = createTestDb();
  const id = seedGroupSaga(db, "HC-GRP-1");
  const workId = db.select().from(externalId).all().find((x) => x.value === "HC-GRP-1")!.entityId;
  const load = async () => (await loadComparison(db, fixtureSeriesSource(), id, { cacheOnly: false }))!;
  const tally = (c: Awaited<ReturnType<typeof load>>, kind: string) => c.groups.find((g) => g.kind === kind && g.name === null)!;
  const before = await load();
  expect(tally(before, "main").rows.map((r) => r.member.title)).toContain("Group Dawn");
  expect(tally(before, "stories").rows.map((r) => r.member.title)).not.toContain("Group Dawn");

  setSeriesKind(db, id, workId, "stories");
  const moved = await load();
  expect(tally(moved, "main").rows.map((r) => r.member.title)).not.toContain("Group Dawn");
  const stories = tally(moved, "stories");
  expect(stories.rows.map((r) => r.member.title)).toContain("Group Dawn");
  expect([stories.read, stories.total]).toEqual([tally(before, "stories").read, tally(before, "stories").total + 1]);
  expect(tally(moved, "main").total).toBe(tally(before, "main").total - 1);

  setSeriesKind(db, id, workId, null);
  const back = await load();
  expect(tally(back, "main").rows.map((r) => r.member.title)).toContain("Group Dawn");
  expect(tally(back, "stories").total).toBe(tally(before, "stories").total);
});

test("a kind on a work that is not in Hardcover's list shows in that group's unlisted", async () => {
  const db = createTestDb();
  const id = seedGroupSaga(db, "HC-GRP-1");
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "my-stray", title: "My Stray Tale", authors: ["Group Testauthor"],
    isbns: [], seriesName: "Group Saga" });
  upsertLibraryEntry(db, workId, { status: "read" });
  setSeriesKind(db, id, workId, "stories");
  const c = (await loadComparison(db, fixtureSeriesSource(), id, { cacheOnly: false }))!;
  expect(c.groups.find((g) => g.kind === "stories" && g.name === null)!.unlisted.map((w) => w.title)).toEqual(["My Stray Tale"]);
  expect(unlisted(c).map((w) => w.title)).toEqual(["My Stray Tale"]);
});

test("loadComparison fills rejected, kept, unlistedOk, alsoIn and isbn", async () => {
  const db = createTestDb();
  const id = seed(db, [
    { title: "Load One", isbn: "9780000000400", pos: 1 },
    { title: "Load Two", isbn: "9780000000401", pos: 2 },
    { title: "Load Stray", isbn: "9780000000402", pos: 7 },
  ]);
  const wid = (title: string) => db.select().from(externalId).all().find((x) => x.value === title)!.entityId;
  rejectPairing(db, id, wid("Load One"), "HB9");
  keepPosition(db, id, wid("Load Two"), "HB2", 5);
  markUnlistedOk(db, id, wid("Load Stray"));
  const other = db.insert(series).values({ name: "Aardvark Cycle" }).returning().get();
  db.insert(seriesWork).values({ seriesId: other.id, workId: wid("Load One"), position: 3 }).run();
  const { source } = stub([member(1, "Load One"), member(2, "Load Two")]);
  const c = (await loadComparison(db, source, id, { cacheOnly: false }))!;
  const byTitle = new Map([...allRows(c).flatMap((r) => ("work" in r ? [r.work] : [])), ...unlisted(c)].map((x) => [x.title, x]));
  expect(byTitle.get("Load One")).toMatchObject({
    rejected: ["HB9"], kept: null, unlistedOk: false, isbn: "9780000000400",
    alsoIn: [{ seriesId: other.id, name: "Aardvark Cycle", position: 3 }],
  });
  expect(byTitle.get("Load Two")).toMatchObject({ rejected: [], kept: { bookId: "HB2", position: 5 }, unlistedOk: false, alsoIn: [] });
  expect(byTitle.get("Load Stray")).toMatchObject({ unlistedOk: true });
});

test("a rejected link never hides a valid one", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Load One", isbn: "9780000000400", pos: 1 }]);
  const one = db.select().from(externalId).all().find((x) => x.value === "Load One")!.entityId;
  db.insert(externalId).values({ entityType: "work", entityId: one, provider: "hardcover", value: "HB1" }).run();
  db.insert(externalId).values({ entityType: "work", entityId: one, provider: "hardcover", value: "HB2" }).run();
  db.insert(pairingRejection).values({ workId: one, hardcoverBookId: "HB1" }).run();
  const { source } = stub([member(1, "Load One"), member(2, "Load Two")]);
  const c = (await loadComparison(db, source, id, { cacheOnly: false }))!;
  expect(allRows(c).map((r) => [r.member.title, r.kind])).toEqual([["Load One", "missing"], ["Load Two", "owned"]]);
});

test("a work's is_collection column reaches the comparison as null, false or true", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Load Unset", isbn: "9780000000410", pos: null }, { title: "Load No", isbn: "9780000000411", pos: null },
    { title: "Load Yes", isbn: "9780000000412", pos: null }]);
  const setFlag = (title: string, v: boolean) => db.update(work).set({ isCollection: v }).where(eq(work.title, title)).run();
  setFlag("Load No", false);
  setFlag("Load Yes", true);
  const { source } = stub([member(1, "Load Elsewhere")]);
  const c = (await loadComparison(db, source, id, { cacheOnly: true }))!;
  const flags = Object.fromEntries(unlisted(c).map((w) => [w.title, w.collection]));
  expect(flags).toEqual({ "Load Unset": null, "Load No": false, "Load Yes": true });
});
