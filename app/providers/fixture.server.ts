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
      return [];
    },
    async lookupByIsbn(isbn) {
      return incrementalists.isbns.includes(isbn) ? incrementalists : null;
    },
  };
}
