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
