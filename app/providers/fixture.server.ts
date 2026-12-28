import { groupSeries, visibleMembers } from "../lib/series-groups";
import type { RawSeriesEntry } from "../lib/series-match";
import type { BookHit, CacheOpts, IsbnMembership, ListOpts, SourceDetails, MetadataProvider, SeriesSource, ScreenShow, ScreenSource, WorkCandidate } from "./types";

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
// Reserved for e2e/tidy.spec.ts: a series link with no position (no seriesPosition), so the
// book shows up under Tidy up's "Series links with no position" data gap.
const tidygapBook: WorkCandidate = {
  provider: "fixture", externalId: "F-TG1", title: "Tidygap One", authors: ["Tidygap Testauthor"],
  isbns: [], seriesName: "Tidygap Saga",
};
// Reserved for e2e/series-kinds.spec.ts: two books in one series, neither with a position, whose
// titles match up to the colon (so they pair as possible duplicates). Found only by exact title.
const kindcheckBooks: WorkCandidate[] = ["Kindcheck Saga", "Kindcheck Saga: Sidestep, Vol. 1"].map((title, i) => ({
  provider: "fixture", externalId: `F-KC${i + 1}`, title, authors: ["Kindcheck Testauthor"],
  isbns: [], seriesName: "Kindcheck Saga",
}));
// Reserved for e2e/series-list.spec.ts: a followable series for the row menu cycle.
const rowmenuBook: WorkCandidate = {
  provider: "fixture", externalId: "F-RM1", title: "Rowmenu One", authors: ["Rowmenu Testauthor"],
  isbns: [], seriesName: "Rowmenu Saga", seriesPosition: 1,
};
// Reserved for e2e/command-palette.spec.ts: a unique book, series and creator to find by name.
const paletteBook: WorkCandidate = {
  provider: "fixture", externalId: "F-PAL1", title: "Paletteer One", authors: ["Palette Testauthor"],
  isbns: [], seriesName: "Paletteer Saga", seriesPosition: 1,
};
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
type EntryInput = { id: string; title: string; position: number | null; usersCount?: number; releaseYear: number | null;
  authors: string[]; compilation?: boolean; memberships?: RawSeriesEntry["book"]["memberships"] };
const rawEntry = (x: EntryInput): RawSeriesEntry => ({
  position: x.position,
  book: { id: x.id, title: x.title, releaseYear: x.releaseYear, releaseDate: null, compilation: x.compilation ?? false,
    usersCount: x.usersCount ?? 100, authors: x.authors, memberships: x.memberships ?? [] },
});
const canonEntries: RawSeriesEntry[] = ["Canon Dawn", "Canon Rising", "Canon Fall", "Canon End"].map((title, i) => rawEntry({
  id: `HC-CANON-${i + 1}`, title, authors: ["Canon Testauthor"], position: i + 1, releaseYear: 2020 + i,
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
const compareEntries: RawSeriesEntry[] = ["Compare Dawn", "Compare Rising", "Compare Fall", "Compare End"].map((title, i) => rawEntry({
  id: `HC-CMP-${i + 1}`, title, authors: ["Compare Testauthor"], position: i + 1, releaseYear: 2010 + i,
}));
const compareMatch = { externalId: COMPARE_SERIES_ID, name: "Compare Saga", slug: COMPARE_SLUG };

// Reserved for the grouped series page: one series that exercises every group and hidden reason —
// a main series with a translation at #2, a novella tagged by the anthology sharing its number, a
// two-book spinoff, and a box set. Group Rising is flagged a compilation, so Issues mode (which
// excludes compilations) makes the translation #2 instead.
export const GROUP_ISBN = "9780000000325";
export const GROUP_SERIES_ID = "9003";
export const GROUP_SLUG = "group-saga";
const GROUP_AUTHOR = "Group Testauthor";
const groupBookOne: WorkCandidate = {
  provider: "fixture", externalId: "F-GR1", title: "Group Dawn", authors: [GROUP_AUTHOR],
  isbns: [GROUP_ISBN], seriesName: "Group Saga", seriesPosition: 1,
};
const sideStories = (position: number) => [{ seriesId: "9004", name: "Group Side Stories", position }];
const groupEntries: RawSeriesEntry[] = [
  { id: "HC-GRP-1", title: "Group Dawn", position: 1, usersCount: 100 },
  { id: "HC-GRP-2", title: "Group Rising", position: 2, usersCount: 90, compilation: true },
  { id: "HC-GRP-2-ES", title: "Grupo Ascenso", position: 2, usersCount: 0 },
  { id: "HC-GRP-INT", title: "Group Interlude", position: 2.5, usersCount: 40 },
  { id: "HC-GRP-MIX", title: "Mixed Tales", position: 2.5, usersCount: 60, compilation: true,
    authors: [GROUP_AUTHOR, "Other One", "Other Two"] },
  { id: "HC-GRP-S1", title: "Group Side One", position: null, usersCount: 30, memberships: sideStories(1) },
  { id: "HC-GRP-S2", title: "Group Side Two", position: null, usersCount: 25, memberships: sideStories(2) },
  { id: "HC-GRP-BOX", title: "Group Saga Box Set", position: null, usersCount: 10, compilation: true },
].map((x, i) => rawEntry({ authors: [GROUP_AUTHOR], releaseYear: 2015 + i, ...x }));
const groupMatch = { externalId: GROUP_SERIES_ID, name: "Group Saga", slug: GROUP_SLUG };

// Reserved for e2e/series-contents.spec.ts: a main series, three short stories, a collection
// (Tales Collected, the imported book) that can contain some of them, and a placeholder entry.
export const TALES_ISBN = "9780000000349";
export const TALES_SERIES_ID = "9005";
export const TALES_SLUG = "tales-saga";
const TALES_AUTHOR = "Tales Testauthor";
const talesCollected: WorkCandidate = {
  provider: "fixture", externalId: "F-TL1", title: "Tales Collected", authors: [TALES_AUTHOR],
  isbns: [TALES_ISBN], seriesName: "Tales Saga", seriesPosition: 2.5,
};
const talesEntries: RawSeriesEntry[] = [
  { id: "HC-TLS-1", title: "Tales One", position: 1, usersCount: 100 },
  { id: "HC-TLS-2", title: "Tales Two", position: 2, usersCount: 90 },
  { id: "HC-TLS-A", title: "Tale Alpha", position: 1.5, usersCount: 40 },
  { id: "HC-TLS-B", title: "Tale Beta", position: 1.7, usersCount: 35 },
  { id: "HC-TLS-G", title: "Tale Gamma", position: 2.2, usersCount: 30 },
  { id: "HC-TLS-COL", title: "Tales Collected", position: 2.5, usersCount: 50, compilation: true },
  { id: "HC-TLS-UNT", title: "Untitled", position: 3, usersCount: 14 },
].map((x, i) => rawEntry({ authors: [TALES_AUTHOR], releaseYear: 2015 + i, ...x }));
const talesMatch = { externalId: TALES_SERIES_ID, name: "Tales Saga", slug: TALES_SLUG };

// Reserved for e2e/series-declutter.spec.ts: a main series, two stories, a barely-read story (hidden)
// and a collection (Fold Collected, the imported book).
export const FOLD_ISBN = "9780000000356";
export const FOLD_SERIES_ID = "9006";
export const FOLD_SLUG = "fold-saga";
const FOLD_AUTHOR = "Fold Testauthor";
const foldCollected: WorkCandidate = {
  provider: "fixture", externalId: "F-FD1", title: "Fold Collected", authors: [FOLD_AUTHOR],
  isbns: [FOLD_ISBN], seriesName: "Fold Saga", seriesPosition: 2.5,
};
const foldEntries: RawSeriesEntry[] = [
  { id: "HC-FLD-1", title: "Fold One", position: 1, usersCount: 100 },
  { id: "HC-FLD-2", title: "Fold Two", position: 2, usersCount: 90 },
  { id: "HC-FLD-A", title: "Fold Alpha", position: 1.5, usersCount: 40 },
  { id: "HC-FLD-B", title: "Fold Beta", position: 1.7, usersCount: 35 },
  { id: "HC-FLD-F", title: "Fold Faint", position: 1.8, usersCount: 3 },
  { id: "HC-FLD-COL", title: "Fold Collected", position: 2.5, usersCount: 50, compilation: true },
].map((x, i) => rawEntry({ authors: [FOLD_AUTHOR], releaseYear: 2015 + i, ...x }));
const foldMatch = { externalId: FOLD_SERIES_ID, name: "Fold Saga", slug: FOLD_SLUG };

// Reserved for e2e/series-collection-flag.spec.ts: a main series, a story, and an owned book (Flag Vault,
// the imported book) that Hardcover does not flag as a collection.
export const FLAG_ISBN = "9780000000363";
export const FLAG_SERIES_ID = "9007";
export const FLAG_SLUG = "flag-saga";
const FLAG_AUTHOR = "Flag Testauthor";
const flagVault: WorkCandidate = {
  provider: "fixture", externalId: "F-FL1", title: "Flag Vault", authors: [FLAG_AUTHOR],
  isbns: [FLAG_ISBN], seriesName: "Flag Saga", seriesPosition: 2.5,
};
const flagEntries: RawSeriesEntry[] = [
  { id: "HC-FLG-1", title: "Flag One", position: 1, usersCount: 100 },
  { id: "HC-FLG-2", title: "Flag Two", position: 2, usersCount: 90 },
  { id: "HC-FLG-T", title: "Flag Tale", position: 2.2, usersCount: 30 },
  { id: "HC-FLG-V", title: "Flag Vault", position: 2.5, usersCount: 50 },
].map((x, i) => rawEntry({ authors: [FLAG_AUTHOR], releaseYear: 2015 + i, ...x }));
const flagMatch = { externalId: FLAG_SERIES_ID, name: "Flag Saga", slug: FLAG_SLUG };

// Reserved for e2e/series-bulk.spec.ts
export const BULK_ISBN = "9780000000370";
export const BULK_SERIES_ID = "9008";
export const BULK_SLUG = "bulk-saga";
const BULK_AUTHOR = "Bulk Testauthor";
const bulkThree: WorkCandidate = {
  provider: "fixture", externalId: "F-BK3", title: "Bulk Three", authors: [BULK_AUTHOR],
  isbns: [BULK_ISBN], seriesName: "Bulk Saga", seriesPosition: 3,
};
const bulkEntries: RawSeriesEntry[] = [
  { id: "HC-BLK-1", title: "Bulk One", position: 1, usersCount: 100 },
  { id: "HC-BLK-2", title: "Bulk Two", position: 2, usersCount: 90 },
  { id: "HC-BLK-3", title: "Bulk Three", position: 3, usersCount: 80 },
  { id: "HC-BLK-A", title: "Bulk Tale A", position: 2.2, usersCount: 40 },
  { id: "HC-BLK-B", title: "Bulk Tale B", position: 2.4, usersCount: 35 },
].map((x, i) => rawEntry({ authors: [BULK_AUTHOR], releaseYear: 2015 + i, ...x }));
const bulkMatch = { externalId: BULK_SERIES_ID, name: "Bulk Saga", slug: BULK_SLUG };

// Reserved for e2e/series-suggest.spec.ts: an author whose books say nothing about their series. The
// first is imported, the others arrive on the backlist; Suggest Two is in two series.
export const SUGGEST_AUTHOR = "Suggest Testauthor";
const suggestBooks: WorkCandidate[] = ["One", "Two", "Alone"].map((n, i) => ({
  provider: "fixture", externalId: `F-SG${i + 1}`, title: `Suggest ${n}`, authors: [SUGGEST_AUTHOR], isbns: [`978000000040${i}`],
}));
const suggestSeries = (position: number) => ({ externalId: "9009", name: "Suggest Saga", slug: "suggest-saga", position });
const suggestFound = new Map<string, IsbnMembership>([
  ["9780000000400", { bookId: "HC-SG-1", series: [suggestSeries(1)] }],
  ["9780000000401", { bookId: "HC-SG-2", series: [
    { externalId: "9010", name: "Suggest Universe", slug: "suggest-universe", position: 7 }, suggestSeries(2)] }],
  ["9780000000402", { bookId: "HC-SG-3", series: [] }],
]);

// Reserved for e2e/book-details.spec.ts: a book with a plot.
const PLOT_ISBN = "9780000000417";
const plotBook: WorkCandidate = {
  provider: "fixture", externalId: "F-PL1", title: "Plot Keeper", authors: ["Plot Testauthor"], isbns: [PLOT_ISBN],
};
const plotDetails: SourceDetails = {
  bookId: "HC-PL-1", headline: "Every book has one.", pages: 212, tags: ["Mystery", "Fiction"], rating: 4.24, ratingsCount: 31,
  description: "<p>A librarian finds that the plots of the books in her care are going missing, one by one.</p>",
};

// Reserved for e2e/row-plots.spec.ts: the first is added, the others arrive on the backlist; only Row Two has a plot.
const ROW_AUTHOR = "Row Testauthor";
const rowBooks: WorkCandidate[] = ["One", "Two", "Three"].map((n, i) => ({
  provider: "fixture", externalId: `F-RW${i + 1}`, title: `Row ${n}`, authors: [ROW_AUTHOR], isbns: [`978000000042${i}`],
}));
const rowDetails: SourceDetails = {
  ...plotDetails, bookId: "HC-RW-2", tags: ["Adventure"],
  description: `A cartographer walks the edge of the map to see who keeps moving it. ${"Every night the border shifts a little closer to home. ".repeat(6)}`,
};
// Plot Keeper's two books on Hardcover: its ISBN is the first's, and this other ISBN the second's.
const annotatedDetails: SourceDetails = {
  bookId: "HC-PL-2", headline: "Now with notes.", pages: 340, tags: ["Reference"], rating: 3.5, ratingsCount: 12,
  description: "<p>The plots are still going missing, and this time the footnotes have something to say about it.</p>",
};
const PLOT_BOOKS: BookHit[] = [["HC-PL-1", "Plot Keeper", 2019], ["HC-PL-2", "Plot Keeper: Annotated", 2021]].map(([bookId, title, year]) => ({
  bookId: String(bookId), title: String(title), authors: ["Plot Testauthor"], year: Number(year), slug: String(title).toLowerCase().replace(/\W+/g, "-"), coverUrl: null,
}));
const ANNOTATED_ISBN = "9780000000514";

const detailsFound = new Map([[PLOT_ISBN, plotDetails], [rowBooks[1].isbns[0], rowDetails]]);

const seriesEntries = new Map([[CANON_SERIES_ID, canonEntries], [COMPARE_SERIES_ID, compareEntries], [GROUP_SERIES_ID, groupEntries], [TALES_SERIES_ID, talesEntries], [FOLD_SERIES_ID, foldEntries], [FLAG_SERIES_ID, flagEntries], [BULK_SERIES_ID, bulkEntries]]);
const seriesMatches = [canonMatch, compareMatch, groupMatch, talesMatch, foldMatch, flagMatch, bulkMatch];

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
      if (title?.toLowerCase() === tidygapBook.title.toLowerCase()) return [tidygapBook];
      if (title?.toLowerCase() === rowmenuBook.title.toLowerCase()) return [rowmenuBook];
      if (title?.toLowerCase() === paletteBook.title.toLowerCase()) return [paletteBook];
      const kindcheckHit = kindcheckBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (kindcheckHit) return [kindcheckHit];
      const dragaeraMatch = dragaeraBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (dragaeraMatch) return [dragaeraMatch];
      const triageMatch = triageBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (triageMatch) return [triageMatch];
      const shelfMatch = shelfBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (shelfMatch) return [shelfMatch];
      const maintHit = maintBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (maintHit) return [maintHit];
      if (author === "Maint Testauthor") return maintBooks;
      if (title?.toLowerCase() === plotBook.title.toLowerCase()) return [plotBook];
      const suggestHit = suggestBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (suggestHit) return [suggestHit];
      const rowHit = rowBooks.find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (rowHit) return [rowHit];
      if (author === ROW_AUTHOR) return rowBooks;
      if (author === SUGGEST_AUTHOR) return suggestBooks;
      if (author === "Canon Testauthor" || title?.toLowerCase() === "canon dawn") return [canonBookOne];
      if (author === "Compare Testauthor") return [compareBookOne, compareExtra];
      const compareHit = [compareBookOne, compareExtra].find((b) => b.title.toLowerCase() === title?.toLowerCase());
      if (compareHit) return [compareHit];
      if (title?.toLowerCase() === groupBookOne.title.toLowerCase()) return [groupBookOne];
      if (title?.toLowerCase() === talesCollected.title.toLowerCase()) return [talesCollected];
      if (title?.toLowerCase() === foldCollected.title.toLowerCase()) return [foldCollected];
      if (title?.toLowerCase() === flagVault.title.toLowerCase()) return [flagVault];
      if (title?.toLowerCase() === bulkThree.title.toLowerCase()) return [bulkThree];
      return [];
    },
    async lookupByIsbn(isbn) {
      if (isbn === CANON_ISBN) return canonBookOne;
      if (isbn === COMPARE_ISBN) return compareBookOne;
      if (isbn === GROUP_ISBN) return groupBookOne;
      if (isbn === TALES_ISBN) return talesCollected;
      if (isbn === FOLD_ISBN) return foldCollected;
      if (isbn === FLAG_ISBN) return flagVault;
      if (isbn === BULK_ISBN) return bulkThree;
      if (isbn === COMPARE_EXTRA_ISBN) return compareExtra;
      return incrementalists.isbns.includes(isbn) ? incrementalists : null;
    },
  };
}

// Like the real source's cache: a series' list is "cached" once a normal (not cache-only) call has
// listed it, so a cache-only page load before then sees undefined. Module-level, per process.
const listedSeries = new Set<string>();

export function fixtureSeriesSource(): SeriesSource {
  async function listGrouping(seriesId: string, opts: ListOpts = {}) {
    if (opts.cacheOnly && !listedSeries.has(seriesId)) return undefined;
    listedSeries.add(seriesId);
    const entries = seriesEntries.get(seriesId);
    return entries ? groupSeries(seriesId, entries, opts.mode ?? "volumes", opts.shown) : null;
  }

  return {
    name: "fixture",
    async booksByIsbn(isbns, _opts?: CacheOpts) {
      const found = new Map<string, { bookId: string; series: typeof canonMatch[] }>();
      if (isbns.includes(CANON_ISBN)) found.set(CANON_ISBN, { bookId: "HC-CANON-1", series: [canonMatch] });
      if (isbns.includes(COMPARE_ISBN)) found.set(COMPARE_ISBN, { bookId: "HC-CMP-1", series: [compareMatch] });
      if (isbns.includes(GROUP_ISBN)) found.set(GROUP_ISBN, { bookId: "HC-GRP-1", series: [groupMatch] });
      if (isbns.includes(TALES_ISBN)) found.set(TALES_ISBN, { bookId: "HC-TLS-COL", series: [talesMatch] });
      if (isbns.includes(FOLD_ISBN)) found.set(FOLD_ISBN, { bookId: "HC-FLD-COL", series: [foldMatch] });
      if (isbns.includes(FLAG_ISBN)) found.set(FLAG_ISBN, { bookId: "HC-FLG-V", series: [flagMatch] });
      if (isbns.includes(BULK_ISBN)) found.set(BULK_ISBN, { bookId: "HC-BLK-3", series: [bulkMatch] });
      if (isbns.includes(PLOT_ISBN)) found.set(PLOT_ISBN, { bookId: "HC-PL-1", series: [] });
      if (isbns.includes(ANNOTATED_ISBN)) found.set(ANNOTATED_ISBN, { bookId: "HC-PL-2", series: [] });
      return found;
    },
    async detailsById(ids) { return new Map([plotDetails, annotatedDetails].filter((d) => ids.includes(d.bookId)).map((d) => [d.bookId, d])); },
    async findBooks(query) { return query.toLowerCase().includes("plot keeper") ? PLOT_BOOKS : []; },
    async bookByRef(ref) { return PLOT_BOOKS.find((b) => ("id" in ref ? b.bookId === ref.id : b.slug === ref.slug)) ?? null; },
    async detailsByIsbn(isbns) { return new Map([...detailsFound].filter(([isbn]) => isbns.includes(isbn))); },
    async seriesByIsbn(isbns) {
      return new Map([...suggestFound].filter(([isbn]) => isbns.includes(isbn)));
    },
    listGrouping,
    async listMembers(seriesId, opts = {}) {
      const grouping = await listGrouping(seriesId, opts);
      return grouping ? visibleMembers(grouping) : grouping;
    },
    async findSeries(ref) {
      return seriesMatches.find((m) => ("id" in ref ? String(ref.id) === m.externalId : ref.slug === m.slug)) ?? null;
    },
  };
}

// Reserved for e2e/movies-tv.spec.ts. The plots are long enough to be kept.
const lights: ScreenShow = {
  id: 501, title: "Harbor Lights", year: 2019, posterUrl: null, overview: "A lighthouse keeper and her brother look into the wrecks along their coast.",
  // The fifth is still to come.
  seasons: [2019, 2020, 2021, 2022, new Date().getFullYear() + 1].map((y, i) => ({
    id: 5010 + i + 1, number: i + 1, episodes: 10 - i, releaseDate: `${y}-03-01`, posterUrl: null,
    overview: `In year ${i + 1} the keeper finds out who has been moving the lights along the coast.`,
  })),
};
const ferry = { id: 601, title: "Night Ferry", releaseDate: "2021-06-04", posterUrl: null, overview: "The last crossing of the year is late, and nobody on board will say why." };

// Reserved for e2e/history.spec.ts: a show and a film the other specs don't add.
const roads: ScreenShow = {
  id: 502, title: "Salt Roads", year: 2015, posterUrl: null, overview: "A driver takes the coast road each winter to see who still lives along it.",
  seasons: [1, 2].map((n) => ({ id: 5020 + n, number: n, episodes: 5 - n, releaseDate: `${2014 + n}-10-01`, posterUrl: null, overview: `Winter ${n} on the coast road, and fewer lights on than there were the year before.` })),
};
const years = { id: 602, title: "Salt Years", releaseDate: "2012-02-03", posterUrl: null, overview: "Three sisters run the last salt works in the bay until the sea wall goes." };
const SHOWS = [lights, roads];
const FILMS = [ferry, years];

/** Films and shows for tests and the e2e run. */
export function fixtureScreenSource(): ScreenSource {
  return {
    name: "fixture",
    async search(query, { kind } = {}) {
      const q = query.toLowerCase();
      return [
        ...SHOWS.map((s) => ({ kind: "tv" as const, id: s.id, title: s.title, year: s.year, posterUrl: null, overview: s.overview })),
        ...FILMS.map((f) => ({ kind: "movie" as const, id: f.id, title: f.title, year: Number(f.releaseDate.slice(0, 4)), posterUrl: null, overview: f.overview })),
      ].filter((h) => h.title.toLowerCase().includes(q) && (!kind || h.kind === kind));
    },
    async movie(id) { return FILMS.find((f) => f.id === id) ?? null; },
    async show(id) { return SHOWS.find((s) => s.id === id) ?? null; },
    async episodes(showId, season) {
      const s = SHOWS.find((x) => x.id === showId)?.seasons.find((x) => x.number === season);
      return s ? Array.from({ length: s.episodes ?? 0 }, (_, i) => ({ number: i + 1, name: `Winter ${season}.${i + 1}` })) : null;
    },
  };
}
