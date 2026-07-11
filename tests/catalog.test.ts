import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { ingestCandidate, upsertLibraryEntry, addConsumptionEvent } from "../app/lib/catalog.server";
import type { WorkCandidate } from "../app/providers/types";

const candidate: WorkCandidate = {
  provider: "openlibrary",
  externalId: "/works/OL16810307W",
  title: "The Incrementalists",
  authors: ["Steven Brust", "Skyler White"],
  firstPublicationYear: 2013,
  isbns: ["9780765334220", "0765334224"],
  seriesName: "Incrementalists",
  seriesPosition: 1,
};

test("ingestCandidate creates the full graph once, then reuses", () => {
  const db = createTestDb();
  const first = ingestCandidate(db, candidate);
  expect(first.created).toBe(true);
  const again = ingestCandidate(db, candidate);
  expect(again).toEqual({ workId: first.workId, created: false });

  const counts = db.$client.prepare(
    `SELECT (SELECT count(*) FROM work) w, (SELECT count(*) FROM creator) c,
            (SELECT count(*) FROM series) s, (SELECT count(*) FROM edition) e`,
  ).get() as { w: number; c: number; s: number; e: number };
  expect(counts).toEqual({ w: 1, c: 2, s: 1, e: 1 });
});

test("ingestCandidate matches an existing work via ISBN from a different provider", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, candidate);
  const viaGoogle = ingestCandidate(db, { ...candidate, provider: "googlebooks", externalId: "9UdGAAAAQBAJ" });
  expect(viaGoogle).toEqual({ workId, created: false });
});

test("upsertLibraryEntry and events", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, candidate);
  const a = upsertLibraryEntry(db, workId, { status: "read" });
  const b = upsertLibraryEntry(db, workId, { rating: 5 });
  expect(a.existed).toBe(false);
  expect(b).toEqual({ entryId: a.entryId, existed: true });
  addConsumptionEvent(db, workId, { source: "sjpl", rawData: "{}" });
  const n = db.$client.prepare("SELECT count(*) n FROM consumption_event").get() as { n: number };
  expect(n.n).toBe(1);
});
