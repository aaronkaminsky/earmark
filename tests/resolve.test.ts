import { expect, test } from "vitest";
import { detectMovie, resolvePhotoRecord, resolveSjplRecord, type SjplRecord } from "../app/lib/resolve.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
import type { MetadataProvider, WorkCandidate } from "../app/providers/types";

const dune: WorkCandidate = {
  provider: "fake", externalId: "W1", title: "Dune", authors: ["Frank Herbert"], isbns: [],
};
const duneMessiah: WorkCandidate = { ...dune, externalId: "W2", title: "Dune Messiah" };

function fake(overrides: Partial<MetadataProvider>): MetadataProvider {
  return {
    name: "fake",
    searchWorks: async () => [],
    lookupByIsbn: async () => null,
    ...overrides,
  };
}

const rec = (r: Partial<SjplRecord>): SjplRecord =>
  ({ title: null, authors: [], isbns: [], series: [], ...r });

test("ISBN hit wins", async () => {
  const p = fake({ lookupByIsbn: async () => dune });
  const r = await resolveSjplRecord(rec({ title: "Dune / Frank Herbert.", isbns: ["9780441013593."] }), [p]);
  expect(r).toMatchObject({ kind: "auto", method: "isbn" });
});

test("exact title+author match is auto", async () => {
  const p = fake({ searchWorks: async () => [duneMessiah, dune] });
  const r = await resolveSjplRecord(
    rec({ title: "Dune / Frank Herbert.", authors: ["Herbert, Frank."] }), [p]);
  expect(r).toMatchObject({ kind: "auto", method: "title_author", candidate: { externalId: "W1" } });
});

test("near matches go to needs_review", async () => {
  const p = fake({ searchWorks: async () => [duneMessiah] });
  const r = await resolveSjplRecord(rec({ title: "Dune / F. H.", authors: ["Herbert, Frank."] }), [p]);
  expect(r.kind).toBe("needs_review");
});

test("provider errors degrade to unresolved, never throw", async () => {
  const p = fake({
    searchWorks: async () => { throw new Error("boom"); },
    lookupByIsbn: async () => { throw new Error("boom"); },
  });
  const r = await resolveSjplRecord(rec({ title: "Dune", isbns: ["9780441013593"] }), [p]);
  expect(r).toMatchObject({ kind: "unresolved" });
});

test("no title is unresolved", async () => {
  const r = await resolveSjplRecord(rec({}), [fake({})]);
  expect(r).toMatchObject({ kind: "unresolved", error: "no title" });
});

test("auto resolution fills in series from SJPL record when candidate lacks it", async () => {
  const p = fake({ lookupByIsbn: async () => dune });
  const r = await resolveSjplRecord(
    rec({
      title: "Dune / Frank Herbert.",
      isbns: ["9780441013593."],
      series: ["Dune chronicles ; bk. 1."],
    }),
    [p],
  );
  expect(r).toMatchObject({
    kind: "auto",
    candidate: { seriesName: "Dune chronicles", seriesPosition: 1 },
  });
});

test("detectMovie recognizes videorecording markers and cleans title", () => {
  const c = detectMovie({
    title: "Big [videorecording] / Twentieth Century Fox ; director, Penny Marshall.",
    authors: [], isbns: [], series: [],
  });
  expect(c).toMatchObject({ provider: "sjpl", title: "Big", mediaType: "movie" });
  expect(detectMovie({ title: "Dune / Frank Herbert.", authors: [], isbns: [], series: [] })).toBeNull();
});

test("resolveSjplRecord resolves movies directly without providers", async () => {
  const r = await resolveSjplRecord(
    { title: "Split [DVD] / Universal.", authors: [], isbns: [], series: [] },
    [],
  );
  expect(r).toMatchObject({ kind: "auto", method: "direct" });
});

test("an unavailable provider is reported on an unresolved record", async () => {
  const p = fake({
    searchWorks: async () => { throw new ProviderUnavailableError("googlebooks", 30_000, "cooling"); },
    lookupByIsbn: async () => { throw new ProviderUnavailableError("googlebooks", 30_000, "cooling"); },
  });
  const r = await resolveSjplRecord(rec({ title: "Dune", isbns: ["9780441013593"] }), [p]);
  expect(r.kind).toBe("unresolved");
  expect(r.unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 30_000 }]);
});

test("an unavailable provider is reported alongside another provider's near matches", async () => {
  const down = fake({
    name: "googlebooks",
    searchWorks: async () => { throw new ProviderUnavailableError("googlebooks", 30_000, "cooling"); },
  });
  const up = fake({ name: "openlibrary", searchWorks: async () => [duneMessiah] });
  const r = await resolveSjplRecord(rec({ title: "Dune / F. H.", authors: ["Herbert, Frank."] }), [down, up]);
  expect(r.kind).toBe("needs_review");
  expect(r.unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 30_000 }]);
});

test("a clean resolution reports no outage", async () => {
  const p = fake({ lookupByIsbn: async () => dune });
  const r = await resolveSjplRecord(rec({ title: "Dune / Frank Herbert.", isbns: ["9780441013593."] }), [p]);
  expect(r.unavailable).toEqual([]);
});

test("a plain provider error is a failure but not an outage", async () => {
  const p = fake({ searchWorks: async () => { throw new Error("boom"); } });
  const r = await resolveSjplRecord(rec({ title: "Dune", authors: ["Herbert, Frank."] }), [p]);
  expect(r.kind).toBe("unresolved");
  expect(r.unavailable).toEqual([]);
});

test("resolvePhotoRecord auto-matches an exact title and author", async () => {
  const p = fake({ searchWorks: async () => [duneMessiah, dune] });
  const r = await resolvePhotoRecord({ title: "Dune", authors: ["Frank Herbert"] }, [p]);
  expect(r).toMatchObject({ kind: "auto", method: "title_author", candidate: { externalId: "W1" } });
  expect(r.unavailable).toEqual([]);
});

test("resolvePhotoRecord sends near matches to review", async () => {
  const p = fake({ searchWorks: async () => [duneMessiah] });
  const r = await resolvePhotoRecord({ title: "Dune", authors: ["Frank Herbert"] }, [p]);
  expect(r.kind).toBe("needs_review");
});

test("resolvePhotoRecord is unresolved when nothing comes back", async () => {
  const p = fake({ searchWorks: async () => [] });
  const r = await resolvePhotoRecord({ title: "A Book Nobody Stocks", authors: [] }, [p]);
  expect(r.kind).toBe("unresolved");
});

test("resolvePhotoRecord searches on title alone when no author was legible", async () => {
  const seen: unknown[] = [];
  const p = fake({ searchWorks: async (q) => { seen.push(q); return [dune]; } });
  await resolvePhotoRecord({ title: "Dune", authors: [] }, [p]);
  expect(seen).toEqual([{ title: "Dune", author: undefined }]);
});

test("resolvePhotoRecord rejects a book with no usable title", async () => {
  const r = await resolvePhotoRecord({ title: "   ", authors: [] }, [fake({})]);
  expect(r).toMatchObject({ kind: "unresolved", error: "no title" });
});

test("resolvePhotoRecord reports an unavailable provider", async () => {
  const down = fake({
    name: "googlebooks",
    searchWorks: async () => { throw new ProviderUnavailableError("googlebooks", 30_000, "cooling"); },
  });
  const r = await resolvePhotoRecord({ title: "Dune", authors: ["Frank Herbert"] }, [down]);
  expect(r.kind).toBe("unresolved");
  expect(r.unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 30_000 }]);
});

/** A provider that answers only the exact searches listed, like Open Library's phrase search, and records what it was asked. */
function phrase(answers: Record<string, WorkCandidate[]>) {
  const asked: string[] = [];
  const p = fake({
    searchWorks: async ({ title, author }) => {
      const q = `${title}|${author ?? ""}`;
      asked.push(q);
      return answers[q] ?? [];
    },
  });
  return { p, asked };
}
const book = (externalId: string, title: string, ...authors: string[]): WorkCandidate =>
  ({ provider: "fake", externalId, title, authors, isbns: [] });

test("a photo search that finds nothing is repeated without the author's title", async () => {
  const { p } = phrase({ "Unmasking AI|Joy Buolamwini": [book("U", "Unmasking AI", "Joy Buolamwini")] });
  const r = await resolvePhotoRecord({ title: "Unmasking AI", authors: ["Dr. Joy Buolamwini"] }, [p]);
  expect(r).toMatchObject({ kind: "needs_review", candidates: [{ externalId: "U", loose: true }] });
});

test("an author whose name includes Dr. is searched as printed first", async () => {
  const { p, asked } = phrase({ "Hop on Pop|Dr. Seuss": [book("H", "Hop on Pop", "Dr. Seuss")] });
  const r = await resolvePhotoRecord({ title: "Hop on Pop", authors: ["Dr. Seuss"] }, [p]);
  expect(r).toMatchObject({ kind: "auto", candidate: { externalId: "H" } });
  expect(asked).toEqual(["Hop on Pop|Dr. Seuss"]);
});

test("a subtitle is dropped on the second try, and only books with that main title are offered", async () => {
  const { p } = phrase({ "Illusionology|": [
    book("I1", "Illusionology", "Albert Schafer"), book("S", "Stock Market Illusionology", "Anthony Campos"),
    book("I2", "Illusionology: Secrets", "Emily Hawkins"),
  ] });
  const r = await resolvePhotoRecord({ title: "Illusionology: The Secret Science of Magic", authors: [] }, [p]);
  expect(r.kind === "needs_review" && r.candidates.map((c) => [c.externalId, c.loose])).toEqual([["I1", true], ["I2", true]]);
});

test("a numbered volume is found by its series name, and only the same number is offered", async () => {
  const { p } = phrase({ "Morning Glories|Spencer": [
    book("V", "Morning Glories", "Nick Spencer"), book("V1", "Morning Glories Vol. 1", "Nick Spencer"),
    book("V13", "Morning Glories Vol. 13", "Nick Spencer"), book("C", "Morning Glories Compendium Volume 3", "Nick Spencer"),
    book("V3", "Morning Glories Vol. 3", "Nick Spencer"), book("V3b", "Morning glories, Volume 3: P.E.", "Nick Spencer"),
    book("R", "Morning Glories Vol. 3-5", "Nick Spencer"),
  ] });
  const r = await resolvePhotoRecord({ title: "Morning Glories 3", authors: ["Spencer", "Eisma"] }, [p]);
  expect(r.kind === "needs_review" && r.candidates.map((c) => c.externalId)).toEqual(["V3", "V3b"]);
});

test("a volume the source lacks stays unmatched instead of offering another one", async () => {
  const { p, asked } = phrase({ "Saga|Vaughan": [book("S1", "Saga", "Brian K. Vaughan"), book("S2", "Saga, Volume 2", "Brian K. Vaughan")] });
  const r = await resolvePhotoRecord({ title: "Saga: Volume 6", authors: ["Vaughan"] }, [p]);
  expect(r.kind).toBe("unresolved");
  expect(asked).toEqual(["Saga: Volume 6|Vaughan", "Saga|Vaughan"]);
});

test("a source that is down is not asked again in other words", async () => {
  let calls = 0;
  const down = fake({ searchWorks: async () => { calls++; throw new ProviderUnavailableError("fake", 30_000, "down"); } });
  const r = await resolvePhotoRecord({ title: "Illusionology: Magic", authors: ["Dr. Who"] }, [down]);
  expect([r.kind, calls]).toEqual(["unresolved", 1]);
});
