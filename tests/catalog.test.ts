import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import { ingestCandidate, upsertLibraryEntry, addConsumptionEvent } from "../app/lib/catalog.server";
import { series, seriesWork, work } from "../app/db/schema";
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

test("ingestCandidate reuses series whose normalized name matches", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "S1", title: "Storm Front", authors: ["Jim Butcher"], isbns: [],
    seriesName: "The Dresden files", seriesPosition: 1,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "S2", title: "Cold Days", authors: ["Jim Butcher"], isbns: [],
    seriesName: "Dresden files.", seriesPosition: 14,
  });
  const rows = db.select().from(series).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].name).toBe("The Dresden files");
  const links = db.select().from(seriesWork).where(eq(seriesWork.seriesId, rows[0].id)).all();
  expect(links).toHaveLength(2);
});

test("ingestCandidate honors candidate mediaType", () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "sjpl", externalId: "movie:big", title: "Big", authors: [], isbns: [], mediaType: "movie",
  });
  const [w] = db.select().from(work).where(eq(work.id, workId)).all();
  expect(w.mediaType).toBe("movie");
});

test("ingestCandidate keeps book and movie series separate by mediaType", () => {
  const db = createTestDb();
  ingestCandidate(db, {
    provider: "t", externalId: "MT1", title: "Dune", authors: ["Frank Herbert"],
    isbns: [], seriesName: "Dune",
  });
  ingestCandidate(db, {
    provider: "t", externalId: "MT2", title: "Dune Part Two", authors: [],
    isbns: [], seriesName: "Dune", mediaType: "movie",
  });
  ingestCandidate(db, {
    provider: "t", externalId: "MT3", title: "Dune", authors: [],
    isbns: [], seriesName: "The Dune", mediaType: "movie",
  });
  const rows = db.select().from(series).all().map((s) => s.mediaType).sort();
  expect(rows).toEqual(["book", "movie"]);
});
