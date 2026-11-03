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
// Reserved for e2e/release-check-progress.spec.ts: an author search that takes a few seconds, so
// the spec can see the Check button's in-progress state. The spec archives the follow when done,
// so later specs' checks don't pay the delay.
const slowBooks: WorkCandidate[] = ["Slow Dawn", "Slow Rising"].map((title, i) => ({
  provider: "fixture", externalId: `F-SL${i + 1}`, title, authors: ["Slow Testauthor"],
  isbns: [], seriesName: "Slow Saga", seriesPosition: i + 1,
}));
const SLOW_SEARCH_MS = 3000;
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

// Reserved for e2e/series-compare.spec.ts and tests/routes.series-compare.test.ts: a second series the
// fixture series source knows. Book 1 resolves by ISBN; the "Deluxe" import is really book 2 but
// matches nothing, so it lands in the comparison's extras.
export const COMPARE_ISBN = "9780000000301";
export const COMPARE_EXTRA_ISBN = "9780000000318";
export const COMPARE_SERIES_ID = "9002";
export const COMPARE_SLUG = "compare-saga";
const compareBookOne: WorkCandidate = {
  provider: "fixture", externalId: "F-CP1", title: "Compare Dawn", authors: ["Compare Testauthor"],
  isbns: [COMPARE_ISBN], seriesName: "Compare Saga", seriesPosition: 1,
};
const compareExtra: WorkCandidate = {
  provider: "fixture", externalId: "F-CPX", title: "Compare Rising Deluxe Edition", authors: ["Compare Testauthor"],
  isbns: [COMPARE_EXTRA_ISBN], seriesName: "Compare Saga", seriesPosition: 9,
};
const compareMembers: SeriesMember[] = ["Compare Dawn", "Compare Rising", "Compare Fall", "Compare End"].map((title, i) => ({
  externalId: `HC-CMP-${i + 1}`, title, authors: ["Compare Testauthor"], position: i + 1, releaseDate: null, releaseYear: 2010 + i,
}));
const compareMatch = { externalId: COMPARE_SERIES_ID, name: "Compare Saga", slug: COMPARE_SLUG };

// Reserved for e2e/library-maintenance.spec.ts: three standalone books with distinct titles, so the
// import makes three works the spec then removes and merges.
const maintBooks: WorkCandidate[] = ["Maint Original", "Maint Copy", "Maint Omnibus"].map((title, i) => ({
  provider: "fixture", externalId: `F-MT${i + 1}`, title, authors: ["Maint Testauthor"], isbns: [],
}));

export function fixtureProvider(): MetadataProvider {
  return {
    name: "fixture",
    async searchWorks({ title, author }) {
      const slowHit = slowBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (slowHit) return [slowHit];
      if (author === "Slow Testauthor") {
        await new Promise((r) => setTimeout(r, SLOW_SEARCH_MS));
        return slowBooks;
      }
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
      const maintHit = maintBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (maintHit) return [maintHit];
      if (author === "Maint Testauthor") return maintBooks;
      if (author === "Canon Testauthor" || title?.toLowerCase() === "canon dawn") return [canonBookOne];
      if (author === "Compare Testauthor") return [compareBookOne, compareExtra];
      const compareHit = [compareBookOne, compareExtra].find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (compareHit) return [compareHit];
      return [];
    },
    async lookupByIsbn(isbn) {
      if (isbn === CANON_ISBN) return canonBookOne;
      if (isbn === COMPARE_ISBN) return compareBookOne;
      if (isbn === COMPARE_EXTRA_ISBN) return compareExtra;
      return incrementalists.isbns.includes(isbn) ? incrementalists : null;
    },
  };
}

// Like the real source's cache: a series' list is "cached" once a normal (not cache-only) call has
// listed it, so a cache-only page load before then sees undefined. Module-level, per process.
const listedSeries = new Set<string>();

export function fixtureSeriesSource(): SeriesSource {
  return {
    name: "fixture",
    async booksByIsbn(isbns, _opts?: CacheOpts) {
      const found = new Map<string, { bookId: string; series: typeof canonMatch[] }>();
      if (isbns.includes(CANON_ISBN)) found.set(CANON_ISBN, { bookId: "HC-CANON-1", series: [canonMatch] });
      if (isbns.includes(COMPARE_ISBN)) found.set(COMPARE_ISBN, { bookId: "HC-CMP-1", series: [compareMatch] });
      return found;
    },
    async listMembers(seriesId, opts?: CacheOpts) {
      if (opts?.cacheOnly && !listedSeries.has(seriesId)) return undefined;
      listedSeries.add(seriesId);
      if (seriesId === COMPARE_SERIES_ID) return [...compareMembers];
      return seriesId === CANON_SERIES_ID ? [...canonMembers] : null;
    },
    async findSeries(ref) {
      if ("id" in ref ? String(ref.id) === COMPARE_SERIES_ID : ref.slug === COMPARE_SLUG) return compareMatch;
      return ("id" in ref ? String(ref.id) === CANON_SERIES_ID : ref.slug === CANON_SLUG) ? canonMatch : null;
    },
  };
}
