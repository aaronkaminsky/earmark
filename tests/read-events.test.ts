import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, libraryEntry, release, series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";
import { addReleaseToLibrary, addReleasesToSeries } from "../app/lib/releases.server";
import type { WorkCandidate } from "../app/providers/types";

function seedRelease(db: ReturnType<typeof createTestDb>, title: string) {
  ingestCandidate(db, { provider: "t", externalId: "seed", title: "Seed One", authors: ["Ev Author"], isbns: [],
    seriesName: "Ev Saga", seriesPosition: 1 });
  const s = db.select().from(series).all().find((x) => x.name === "Ev Saga")!;
  setSeriesFollowStatus(db, s.id, "active");
  const c: WorkCandidate = { provider: "hardcover", externalId: `HB-${title}`, title, authors: ["Ev Author"], isbns: [] };
  return db.insert(release).values({ followId: getSeriesFollow(db, s.id)!.id, title, provider: "hardcover",
    providerRef: c.externalId, matchKey: title.toLowerCase(), rawData: JSON.stringify(c) }).returning().get().id;
}
const eventsFor = (db: ReturnType<typeof createTestDb>, workId: number) =>
  db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).all();

test("adding a release as read records one dated manual event; want_to_read records none", async () => {
  const db = createTestDb();
  const readId = addReleaseToLibrary(db, seedRelease(db, "Ev Read"), { status: "read", linkSeries: true });
  const wantId = addReleaseToLibrary(db, seedRelease(db, "Ev Want"), { status: "want_to_read", linkSeries: true });
  expect(eventsFor(db, readId).map((e) => e.source)).toEqual(["manual"]);
  expect(eventsFor(db, readId)[0].occurredAt).not.toBeNull();
  expect(eventsFor(db, wantId)).toEqual([]);
});

test("a preserved existing entry records no event (bulk add-to-series)", async () => {
  const db = createTestDb();
  const relId = seedRelease(db, "Ev Kept");
  const { workId } = ingestCandidate(db, { provider: "hardcover", externalId: "HB-Ev Kept", title: "Ev Kept", authors: ["Ev Author"], isbns: [] });
  upsertLibraryEntry(db, workId, { status: "read" });
  addReleasesToSeries(db, [relId]);
  expect(eventsFor(db, workId)).toEqual([]);
});

test("preserveExistingStatus with a read status keeps the read entry and records no event", () => {
  const db = createTestDb();
  const relId = seedRelease(db, "Ev Kept Read");
  const { workId } = ingestCandidate(db, { provider: "hardcover", externalId: "HB-Ev Kept Read", title: "Ev Kept Read", authors: ["Ev Author"], isbns: [] });
  upsertLibraryEntry(db, workId, { status: "read" });
  addReleaseToLibrary(db, relId, { status: "read", linkSeries: true, preserveExistingStatus: true });
  expect(eventsFor(db, workId)).toEqual([]);
  expect(db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get()!.status).toBe("read");
});
