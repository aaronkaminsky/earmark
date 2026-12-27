import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { mergeCandidates } from "../app/lib/merge-search.server";

type Extra = { authors?: string[]; seriesName?: string };
function library() {
  const db = createTestDb();
  let n = 0;
  const add = (title: string, extra: Extra = {}) => {
    const id = ingestCandidate(db, { provider: "t", externalId: `S${++n}`, title, authors: ["Ada Quill"], isbns: [], ...extra }).workId;
    upsertLibraryEntry(db, id, { status: "read" });
    return id;
  };
  const titles = (q: string, current: number) => mergeCandidates(db, q, current).rows.map((r) => r.title);
  return { db, add, titles };
}

test("the best matches come first, whatever was updated last", () => {
  const { add, titles } = library();
  const current = add("Current");
  add("Fog");
  add("Fog Bank");
  add("The Long Fog");
  add("Foghorn");
  add("Salt Roads", { seriesName: "Fog Cycle" });
  expect(titles("fog", current)).toEqual(["Fog", "Fog Bank", "The Long Fog", "Foghorn", "Salt Roads"]);
});

test("equal matches are ordered by how like this book they are, then by number", () => {
  const { add, titles } = library();
  const current = add("Harbor Lights Omnibus");
  add("Harbor Arch");
  add("Harbor Lights 10");
  add("Harbor Lights 2");
  expect(titles("harbor", current)).toEqual(["Harbor Lights 2", "Harbor Lights 10", "Harbor Arch"]);
});

test("part of a word is enough, accents don't matter, and words may come from title, author and series", () => {
  const { add, titles } = library();
  const current = add("Current");
  add("Café Harbor", { authors: ["Zed Marlow"], seriesName: "Night Ferry" });
  for (const q of ["harb", "cafe", "harbor marl", "marlow ferry"]) expect(titles(q, current)).toEqual(["Café Harbor"]);
  expect(titles("harbor quill", current)).toEqual([]);
  expect(titles("!!", current)).toEqual([]);
});

test("ten are listed with the full count, without this book", () => {
  const { db, add } = library();
  const current = add("Fog 0");
  for (let i = 1; i <= 12; i++) add(`Fog ${i}`);
  const { rows, total } = mergeCandidates(db, "fog", current);
  expect(rows).toHaveLength(10);
  expect(total).toBe(12);
  expect(rows.map((r) => r.workId)).not.toContain(current);
});

test("something with no status is found too", () => {
  const { db, add } = library();
  const current = add("Current");
  ingestCandidate(db, { provider: "t", externalId: "BARE", title: "Night Ferry", authors: ["Ada Quill"], isbns: [] });
  expect(mergeCandidates(db, "night", current).rows).toMatchObject([{ title: "Night Ferry", authors: ["Ada Quill"], status: null }]);
});
