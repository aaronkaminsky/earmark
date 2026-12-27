import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { edition, externalId } from "../app/db/schema";
import { addConsumptionEvent, ingestCandidate, mergeWorks, upsertLibraryEntry } from "../app/lib/catalog.server";
import { mergePreview, workSnapshot } from "../app/lib/work-maintenance.server";

const mk = (db: ReturnType<typeof createTestDb>, ext: string, title: string, extra: object = {}) =>
  ingestCandidate(db, { provider: "openlibrary", externalId: ext, title, authors: ["Snap Author"], isbns: [], ...extra }).workId;

test("workSnapshot gathers the work's details; lastReadAt is the latest dated event regardless of insert order", () => {
  const db = createTestDb();
  const id = mk(db, "/works/OLSNAP1W", "Snap One", { isbns: ["9780000000035"], seriesName: "Snap Series", seriesPosition: 2, firstPublicationYear: 2001 });
  upsertLibraryEntry(db, id, { status: "in_progress", rating: 3, notes: "n" });
  addConsumptionEvent(db, id, { source: "manual", occurredAt: "2022-06-01" });
  addConsumptionEvent(db, id, { source: "manual", occurredAt: "2019-01-01" });
  addConsumptionEvent(db, id, { source: "sjpl" });

  expect(workSnapshot(db, id)).toEqual({
    id, title: "Snap One", mediaType: "book", firstPublicationYear: 2001,
    authors: ["Snap Author"], isbns: ["9780000000035"], editionCount: 1,
    entry: { status: "in_progress", rating: 3, notes: "n", statusOverridden: false },
    eventCount: 3, lastReadAt: "2022-06-01",
    series: [{ seriesId: expect.any(Number), seriesName: "Snap Series", position: 2 }],
    links: [{ provider: "openlibrary", value: "/works/OLSNAP1W" }],
  });
});

test("workSnapshot of a work with only undated events has a count but no date; a missing work is null", () => {
  const db = createTestDb();
  const id = mk(db, "/works/OLSNAP2W", "Snap Two");
  addConsumptionEvent(db, id, { source: "sjpl" });
  expect(workSnapshot(db, id)).toMatchObject({ eventCount: 1, lastReadAt: null, entry: null });
  expect(workSnapshot(db, 9999)).toBeNull();
});

test("mergePreview defaults to keeping the work with more events, even when that is the higher id", () => {
  const db = createTestDb();
  const low = mk(db, "/works/OLMP1W", "Merge Low");
  const high = mk(db, "/works/OLMP2W", "Merge High");
  addConsumptionEvent(db, high, { source: "manual" });
  addConsumptionEvent(db, high, { source: "manual" });
  expect(mergePreview(db, low, high)!.defaultKeepId).toBe(high);
  expect(mergePreview(db, high, low)!.defaultKeepId).toBe(high);
});

test("mergePreview breaks an event tie toward the lower id, whichever page it is opened from", () => {
  const db = createTestDb();
  const low = mk(db, "/works/OLMP3W", "Tie Low");
  const high = mk(db, "/works/OLMP4W", "Tie High");
  expect(mergePreview(db, high, low)!.defaultKeepId).toBe(low);
  expect(mergePreview(db, low, high)!.defaultKeepId).toBe(low);
});

test("mergePreview computes one outcome per choice of kept work", () => {
  const db = createTestDb();
  const a = mk(db, "/works/OLMP5W", "Outcome A", { seriesName: "Outcome Series" });
  const b = mk(db, "/works/OLMP6W", "Outcome B", { seriesName: "Outcome Series", seriesPosition: 3 });
  // An unrelated series on a third work: the outcome must not pull it in.
  ingestCandidate(db, { provider: "t", externalId: "OUTX", title: "Other Series Holder", authors: [], isbns: [], seriesName: "Unrelated Series", seriesPosition: 1 });
  upsertLibraryEntry(db, a, { status: "want_to_read", rating: 2 });
  upsertLibraryEntry(db, b, { status: "read", rating: 4 });
  addConsumptionEvent(db, b, { source: "manual" });

  const p = mergePreview(db, a, b)!;
  expect(p.current.id).toBe(a);
  expect(p.other.id).toBe(b);
  expect(p.outcomes[a].entry).toMatchObject({ status: "read", rating: 2 });
  expect(p.outcomes[b].entry).toMatchObject({ status: "read", rating: 4 });
  expect(p.outcomes[a].eventCount).toBe(1);
  expect(p.outcomes[a].series).toEqual([{ seriesId: expect.any(Number), seriesName: "Outcome Series", position: 3 }]);
});

test("mergePreview is null for the same id or a missing work", () => {
  const db = createTestDb();
  const a = mk(db, "/works/OLMP7W", "Lonely");
  expect(mergePreview(db, a, a)).toBeNull();
  expect(mergePreview(db, a, 9999)).toBeNull();
});

test("mergePreview outcome keeps the kept work's series position, not the dropped one's", () => {
  const db = createTestDb();
  const a = mk(db, "/works/OLMP8W", "Pos A", { seriesName: "Position Series", seriesPosition: 1 });
  const b = mk(db, "/works/OLMP9W", "Pos B", { seriesName: "Position Series", seriesPosition: 3 });
  const p = mergePreview(db, a, b)!;
  expect(p.outcomes[a].series).toEqual([{ seriesId: expect.any(Number), seriesName: "Position Series", position: 1 }]);
  expect(p.outcomes[b].series).toEqual([{ seriesId: expect.any(Number), seriesName: "Position Series", position: 3 }]);
});

test("mergePreview lists every creator, ISBN and id the kept book ends up with, as the merge leaves them", () => {
  const db = createTestDb();
  const a = mk(db, "/works/OLMI1W", "Ids A", { authors: ["Ada Quill"], isbns: ["9780000000035"] });
  const b = mk(db, "/works/OLMI2W", "Ids B", { authors: ["Ada Quill", "Zed Marlow"], isbns: ["9780000000042"] });
  db.insert(externalId).values({ entityType: "work", entityId: b, provider: "hardcover", value: "77" }).run();

  const { outcomes } = mergePreview(db, a, b)!;
  expect(outcomes[a]).toMatchObject({
    authors: ["Ada Quill", "Zed Marlow"],
    isbns: ["9780000000035", "9780000000042"],
    links: [{ value: "/works/OLMI1W" }, { value: "/works/OLMI2W" }, { provider: "hardcover", value: "77" }],
  });
  expect(outcomes[b].isbns).toEqual(["9780000000042", "9780000000035"]);

  mergeWorks(db, a, b);
  const after = workSnapshot(db, a)!;
  expect([...after.authors].sort()).toEqual([...outcomes[a].authors].sort());
  expect([...after.isbns].sort()).toEqual([...outcomes[a].isbns].sort());
  expect(after.links.map((l) => l.value).sort()).toEqual(outcomes[a].links.map((l) => l.value).sort());
});

test("an ISBN both books have is listed once", () => {
  const db = createTestDb();
  const a = mk(db, "/works/OLMI3W", "Same A", { isbns: ["9780000000035"] });
  const b = mk(db, "/works/OLMI4W", "Same B");
  db.insert(edition).values({ workId: b, isbn13: "9780000000035" }).run();
  expect(mergePreview(db, a, b)!.outcomes[a].isbns).toEqual(["9780000000035"]);
});
