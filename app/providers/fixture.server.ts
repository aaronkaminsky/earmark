import type { CacheOpts, MetadataProvider, SeriesMember, SeriesSource, WorkCandidate } from "./types";

const incrementalists: WorkCandidate = {
  provider: "fixture", externalId: "F-INC", title: "The Incrementalists",
  authors: ["Steven Brust", "Skyler White"], firstPublicationYear: 2013,
  isbns: ["9780765334220", "0765334224"],
};
const duneBooks: WorkCandidate[] = [
  { provider: "fixture", externalId: "F-D1", title: "Dune", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 1 },
  { provider: "fixture", externalId: "F-D2", title: "Dune Messiah", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 2 },
  { provider: "fixture", externalId: "F-D3", title: "Children of Dune", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 3 },
  { provider: "fixture", externalId: "F-D4", title: "God Emperor of Dune", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 4, firstPublicationYear: new Date().getFullYear() },
];
const dragaeraBooks: WorkCandidate[] = [
  { provider: "fixture", externalId: "F-DR1", title: "Jhereg", authors: ["Steven Brust"], isbns: [] },
  { provider: "fixture", externalId: "F-DR2", title: "Yendi", authors: ["Steven Brust"], isbns: [] },
  { provider: "fixture", externalId: "F-DR3", title: "Teckla", authors: ["Steven Brust"], isbns: [] },
];
// Reserved for the release-triage inbox e2e spec's bulk-dismiss test, so it can always import
// one book and get exactly two new candidates on check, regardless of what other specs sharing
// the e2e database have already imported/added under "Frank Herbert" or "Steven Brust".
const triageBooks: WorkCandidate[] = [
  { provider: "fixture", externalId: "F-TR1", title: "Triage Awakening", authors: ["Triage Testauthor"], isbns: [], seriesName: "Triage Chronicles", seriesPosition: 1 },
  { provider: "fixture", externalId: "F-TR2", title: "Triage Reckoning", authors: ["Triage Testauthor"], isbns: [], seriesName: "Triage Chronicles", seriesPosition: 2 },
  { provider: "fixture", externalId: "F-TR3", title: "Triage Ascendant", authors: ["Triage Testauthor"], isbns: [], seriesName: "Triage Chronicles", seriesPosition: 3 },
];
// Reserved for e2e/releases-groups.spec.ts: one book is imported and the other five arrive as
// candidates — enough rows to make a short viewport scroll, independent of other specs' data.
const shelfBooks: WorkCandidate[] = ["One", "Two", "Three", "Four", "Five", "Six"].map((n, i) => ({
  provider: "fixture", externalId: `F-SH${i + 1}`, title: `Shelf ${n}`, authors: ["Shelf Testauthor"],
  isbns: [], seriesName: "Shelf Saga", seriesPosition: i + 1,
}));
// Reserved for e2e/hardcover.spec.ts: the only series the fixture series source knows. Book 1 is
// imported by the spec; books 2-4 must then arrive from the series source, not author search.
export const CANON_ISBN = "9780000000101";
export const CANON_SERIES_ID = "9001";
export const CANON_SLUG = "canon-saga";
const canonBookOne: WorkCandidate = {
  provider: "fixture", externalId: "F-CN1", title: "Canon Dawn", authors: ["Canon Testauthor"],
  isbns: [CANON_ISBN], seriesName: "Canon Saga", seriesPosition: 1,
};
const canonMembers: SeriesMember[] = ["Canon Dawn", "Canon Rising", "Canon Fall", "Canon End"].map((title, i) => ({
  externalId: `HC-CANON-${i + 1}`, title, authors: ["Canon Testauthor"], position: i + 1,
  releaseDate: null, releaseYear: 2020 + i,
}));
const canonMatch = { externalId: CANON_SERIES_ID, name: "Canon Saga", slug: CANON_SLUG };

export function fixtureProvider(): MetadataProvider {
  return {
    name: "fixture",
    async searchWorks({ title, author }) {
      if (title?.toLowerCase().includes("dune")) return duneBooks;
      if (author === "Frank Herbert") return duneBooks;
      if (author === "Steven Brust") return dragaeraBooks;
      if (author === "Triage Testauthor") return triageBooks;
      if (author === "Shelf Testauthor") return shelfBooks;
      const dragaeraMatch = dragaeraBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (dragaeraMatch) return [dragaeraMatch];
      const triageMatch = triageBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (triageMatch) return [triageMatch];
      const shelfMatch = shelfBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (shelfMatch) return [shelfMatch];
      if (author === "Canon Testauthor" || title?.toLowerCase() === "canon dawn") return [canonBookOne];
      return [];
    },
    async lookupByIsbn(isbn) {
      if (isbn === CANON_ISBN) return canonBookOne;
      return incrementalists.isbns.includes(isbn) ? incrementalists : null;
    },
  };
}

export function fixtureSeriesSource(): SeriesSource {
  return {
    name: "fixture",
    async booksByIsbn(isbns, _opts?: CacheOpts) {
      return new Map(isbns.filter((i) => i === CANON_ISBN)
        .map((i) => [i, { bookId: "HC-CANON-1", series: [canonMatch] }]));
    },
    async listMembers(seriesId, _opts?: CacheOpts) {
      return seriesId === CANON_SERIES_ID ? [...canonMembers] : null;
    },
    async findSeries(ref) {
      return ("id" in ref ? String(ref.id) === CANON_SERIES_ID : ref.slug === CANON_SLUG) ? canonMatch : null;
    },
  };
}
