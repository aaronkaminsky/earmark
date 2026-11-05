import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { release, series, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { listInboxCandidates, runReleaseCheck } from "../app/lib/releases.server";
import { addSeriesMember, dismissSeriesMember, linkWorkToMember, loadComparison } from "../app/lib/series-compare.server";
import { allRows } from "../app/lib/series-standing";
import type { MetadataProvider, SeriesMember, SeriesSource } from "../app/providers/types";

// The release rows here come from a real runReleaseCheck, not hand inserts, so a drift between the
// check's matchKey and the comparison actions' memberKey would leave rows in the inbox.
const SERIES = { externalId: "77", name: "Canon Saga", slug: "canon-saga" };
const member = (pos: number, title: string): SeriesMember =>
  ({ externalId: `HB${pos}`, title, authors: ["Canon Author"], position: pos, releaseDate: null, releaseYear: 2001 });
const MEMBERS = [member(1, "Canon One"), member(2, "Canon Two"), member(3, "Canon Three"), member(4, "Canon Four")];
const src: SeriesSource = {
  name: "stub",
  async booksByIsbn(isbns) { return new Map(isbns.filter((i) => i === "9780000000011").map((i) => [i, { bookId: "HB1", series: [SERIES] }])); },
  async listMembers() { return MEMBERS; },
  async findSeries() { return null; },
};
const none: MetadataProvider = { name: "stub", async searchWorks() { return []; }, async lookupByIsbn() { return null; } };

test("comparison actions settle the inbox rows a real check created, and a re-check brings none back", async () => {
  const db = createTestDb();
  for (const b of [{ t: "Canon One", i: "9780000000011", p: 1 }, { t: "Canon Two Deluxe", i: "9780000000099", p: 9 }]) {
    const { workId } = ingestCandidate(db, { provider: "t", externalId: b.t, title: b.t, authors: ["Canon Author"], isbns: [b.i],
      seriesName: "Canon Saga", seriesPosition: b.p });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const id = db.select().from(series).all()[0].id;
  setSeriesFollowStatus(db, id, "active");
  await runReleaseCheck(db, [none], { seriesSource: src });
  const inbox = () => listInboxCandidates(db).map((r) => r.title).sort();
  expect(inbox()).toEqual(["Canon Four", "Canon Three", "Canon Two"]);

  const deluxe = db.select().from(work).all().find((w) => w.title === "Canon Two Deluxe")!.id;
  await linkWorkToMember(db, src, id, deluxe, "HB2"); // "Same as..."
  await addSeriesMember(db, src, id, "HB3", "read");
  await dismissSeriesMember(db, src, id, "HB4");
  expect(inbox()).toEqual([]);

  await runReleaseCheck(db, [none], { seriesSource: src });
  expect(inbox()).toEqual([]);
  expect(db.select().from(release).all()).toHaveLength(3);
  const c = (await loadComparison(db, src, id, { cacheOnly: true }))!;
  expect(allRows(c).map((r) => r.kind)).toEqual(["owned", "owned", "owned", "dismissed"]);
  expect(c.extras).toEqual([]);
  expect(c.inList).toEqual([]);
});
