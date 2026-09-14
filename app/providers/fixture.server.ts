import type { MetadataProvider, WorkCandidate } from "./types";

const incrementalists: WorkCandidate = {
  provider: "fixture", externalId: "F-INC", title: "The Incrementalists",
  authors: ["Steven Brust", "Skyler White"], firstPublicationYear: 2013,
  isbns: ["9780765334220", "0765334224"],
};
const duneBooks: WorkCandidate[] = [
  { provider: "fixture", externalId: "F-D1", title: "Dune", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 1 },
  { provider: "fixture", externalId: "F-D2", title: "Dune Messiah", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 2 },
  { provider: "fixture", externalId: "F-D3", title: "Children of Dune", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 3 },
  { provider: "fixture", externalId: "F-D4", title: "God Emperor of Dune", authors: ["Frank Herbert"], isbns: [], seriesName: "Dune Chronicles", seriesPosition: 4, firstPublicationYear: 2026 },
];
const dragaeraBooks: WorkCandidate[] = [
  { provider: "fixture", externalId: "F-DR1", title: "Jhereg", authors: ["Steven Brust"], isbns: [], firstPublicationYear: 1983 },
  { provider: "fixture", externalId: "F-DR2", title: "Yendi", authors: ["Steven Brust"], isbns: [], firstPublicationYear: 1984 },
  { provider: "fixture", externalId: "F-DR3", title: "Teckla", authors: ["Steven Brust"], isbns: [], firstPublicationYear: 1987 },
];
// Reserved for the release-triage inbox e2e spec's bulk-dismiss test, so it can always import
// one book and get exactly two new candidates on check, regardless of what other specs sharing
// the e2e database have already imported/added under "Frank Herbert" or "Steven Brust".
const triageBooks: WorkCandidate[] = [
  { provider: "fixture", externalId: "F-TR1", title: "Triage Awakening", authors: ["Triage Testauthor"], isbns: [], seriesName: "Triage Chronicles", seriesPosition: 1 },
  { provider: "fixture", externalId: "F-TR2", title: "Triage Reckoning", authors: ["Triage Testauthor"], isbns: [], seriesName: "Triage Chronicles", seriesPosition: 2 },
  { provider: "fixture", externalId: "F-TR3", title: "Triage Ascendant", authors: ["Triage Testauthor"], isbns: [], seriesName: "Triage Chronicles", seriesPosition: 3 },
];

export function fixtureProvider(): MetadataProvider {
  return {
    name: "fixture",
    async searchWorks({ title, author }) {
      if (title?.toLowerCase().includes("dune")) return duneBooks;
      if (author === "Frank Herbert") return duneBooks;
      if (author === "Steven Brust") return dragaeraBooks;
      if (author === "Triage Testauthor") return triageBooks;
      const dragaeraMatch = dragaeraBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (dragaeraMatch) return [dragaeraMatch];
      const triageMatch = triageBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (triageMatch) return [triageMatch];
      return [];
    },
    async lookupByIsbn(isbn) {
      return incrementalists.isbns.includes(isbn) ? incrementalists : null;
    },
  };
}
