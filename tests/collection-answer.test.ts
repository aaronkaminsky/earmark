import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, series, seriesWork } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { hardcoverSaysCollection } from "../app/lib/collection-answer.server";
import type { GroupedMember, GroupKind, SeriesGrouping } from "../app/lib/series-groups";
import type { ListOpts, SeriesSource } from "../app/providers/types";

const gm = (id: string, group: GroupKind, flags: Partial<GroupedMember> = {}): GroupedMember => ({
  externalId: id, title: id, authors: ["A"], position: 1, releaseDate: null, releaseYear: 2001,
  group, groupName: null, groupPosition: 1, tags: [], compilation: false, anthology: false, ...flags,
});
const grouping = (...members: GroupedMember[]): SeriesGrouping => ({
  groups: [...new Set(members.map((m) => m.group))].map((kind) => ({ kind, name: null, members: members.filter((m) => m.group === kind) })),
  hidden: [], tagged: [],
});

function stub(byHcSeries: Record<string, SeriesGrouping | undefined>) {
  const seen: ListOpts[] = [];
  const source: SeriesSource = {
    name: "stub",
    async booksByIsbn() { return new Map(); },
    async listMembers() { return undefined; },
    async listGrouping(id, opts = {}) { seen.push(opts); return byHcSeries[id]; },
    async findSeries() { return null; },
  };
  return { source, seen };
}

function setup(seriesNames: string[], link: string | null = "B1") {
  const db = createTestDb();
  let workId = 0;
  seriesNames.forEach((name, i) => {
    if (i === 0) workId = ingestCandidate(db, { provider: "t", externalId: "W1", title: "Story Book", authors: ["A"], isbns: [], seriesName: name, seriesPosition: 1 }).workId;
    else db.insert(series).values({ name, mediaType: "book" }).run();
    const s = db.select().from(series).all().find((x) => x.name === name)!;
    if (i > 0) db.insert(seriesWork).values({ seriesId: s.id, workId, position: i + 1 }).run();
    db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 100 + i, hardcoverName: name, hardcoverSlug: name }).where(eq(series.id, s.id)).run();
  });
  if (link) db.insert(externalId).values({ entityType: "work", entityId: workId, provider: "hardcover", value: link }).run();
  return { db, workId };
}

test("a flagged member in stories counts", async () => {
  const { db, workId } = setup(["S1"]);
  const { source, seen } = stub({ "100": grouping(gm("B1", "stories", { compilation: true })) });
  expect(await hardcoverSaysCollection(db, source, workId)).toBe(true);
  expect(seen[0].cacheOnly).toBe(true);
});

test("an anthology outside main counts", async () => {
  const { db, workId } = setup(["S1"]);
  const { source } = stub({ "100": grouping(gm("B1", "spinoff", { anthology: true })) });
  expect(await hardcoverSaysCollection(db, source, workId)).toBe(true);
});

test("the same member in main does not count", async () => {
  const { db, workId } = setup(["S1"]);
  const { source } = stub({ "100": grouping(gm("B1", "main", { compilation: true })) });
  expect(await hardcoverSaysCollection(db, source, workId)).toBe(false);
});

test("a stories member that is not flagged does not count", async () => {
  const { db, workId } = setup(["S1"]);
  const { source } = stub({ "100": grouping(gm("B1", "stories")) });
  expect(await hardcoverSaysCollection(db, source, workId)).toBe(false);
});

test("flagged outside main in one series and in main in another counts", async () => {
  const { db, workId } = setup(["S1", "S2"]);
  const { source } = stub({
    "100": grouping(gm("B1", "main", { compilation: true })),
    "101": grouping(gm("B1", "stories", { compilation: true })),
  });
  expect(await hardcoverSaysCollection(db, source, workId)).toBe(true);
});

test("no hardcover link is false", async () => {
  const { db, workId } = setup(["S1"], null);
  const { source } = stub({ "100": grouping(gm("B1", "stories", { compilation: true })) });
  expect(await hardcoverSaysCollection(db, source, workId)).toBe(false);
});

test("an uncached series is false, asked cache-only", async () => {
  const { db, workId } = setup(["S1"]);
  const { source, seen } = stub({});
  expect(await hardcoverSaysCollection(db, source, workId)).toBe(false);
  expect(seen).toHaveLength(1);
  expect(seen[0].cacheOnly).toBe(true);
});

test("a null source is false", async () => {
  const { db, workId } = setup(["S1"]);
  expect(await hardcoverSaysCollection(db, null, workId)).toBe(false);
});

test("the second of two hardcover links is the flagged member", async () => {
  const { db, workId } = setup(["S1"]);
  db.insert(externalId).values({ entityType: "work", entityId: workId, provider: "hardcover", value: "B2" }).run();
  const { source } = stub({ "100": grouping(gm("B1", "main"), gm("B2", "stories", { compilation: true })) });
  expect(await hardcoverSaysCollection(db, source, workId)).toBe(true);
});
