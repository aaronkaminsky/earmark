import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import { series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { seriesProgress } from "../app/lib/series.server";

test("seriesProgress orders works and finds last-read / next-up", () => {
  const db = createTestDb();
  const mk = (n: number, title: string) =>
    ingestCandidate(db, {
      provider: "t", externalId: `W${n}`, title, authors: ["A"], isbns: [],
      seriesName: "Dune Chronicles", seriesPosition: n,
    }).workId;
  const w1 = mk(1, "Dune");
  const w2 = mk(2, "Dune Messiah");
  const w3 = mk(3, "Children of Dune");
  upsertLibraryEntry(db, w1, { status: "read" });
  upsertLibraryEntry(db, w2, { status: "read" });

  const [s] = db.select().from(series).where(eq(series.name, "Dune Chronicles")).all();
  const p = seriesProgress(db, s.id);
  expect(p.works.map((w) => w.title)).toEqual(["Dune", "Dune Messiah", "Children of Dune"]);
  expect(p.lastReadWorkId).toBe(w2);
  expect(p.nextUnreadWorkId).toBe(w3);
});

test("fully read series has no next-up", () => {
  const db = createTestDb();
  const w = ingestCandidate(db, {
    provider: "t", externalId: "X1", title: "Solo", authors: [], isbns: [],
    seriesName: "Solo Series", seriesPosition: 1,
  }).workId;
  upsertLibraryEntry(db, w, { status: "read" });
  const [s] = db.select().from(series).where(eq(series.name, "Solo Series")).all();
  const p = seriesProgress(db, s.id);
  expect(p.lastReadWorkId).toBe(w);
  expect(p.nextUnreadWorkId).toBeNull();
});
