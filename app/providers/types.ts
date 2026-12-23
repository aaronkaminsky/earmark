import type { SeriesGrouping, TrackMode } from "../lib/series-groups";

export interface WorkCandidate {
  provider: string;
  externalId: string;
  title: string;
  authors: string[];
  firstPublicationYear?: number;
  isbns: string[];
  coverUrl?: string;
  language?: string;
  seriesName?: string;
  seriesPosition?: number;
  mediaType?: "book" | "movie" | "tv" | "podcast";
}

export interface MetadataProvider {
  name: string;
  searchWorks(q: { title?: string; author?: string; backlist?: boolean }): Promise<WorkCandidate[]>;
  lookupByIsbn(isbn: string): Promise<WorkCandidate | null>;
}

/** A book in a series as a series source lists it, already reduced to one book per position. */
export interface SeriesMember {
  externalId: string;
  title: string;
  authors: string[];
  position: number | null;
  releaseDate: string | null;
  releaseYear: number | null;
  /** The source's cover image for the book, when it has one. */
  coverUrl?: string | null;
}

export interface SeriesMatch { externalId: string; name: string; slug: string }

/** What a series source knows about one ISBN: the book it belongs to and that book's series. */
export interface IsbnBook { bookId: string; series: SeriesMatch[] }

/** One ISBN's book and every series it is in, with its number in each. */
export interface IsbnMembership { bookId: string; series: (SeriesMatch & { position: number | null })[] }

export type CacheOpts = { cacheOnly?: boolean };
export type ListOpts = CacheOpts & { mode?: TrackMode; shown?: ReadonlySet<string> };

/** Answers "which books are in this series", which no MetadataProvider can. */
export interface SeriesSource {
  name: string;
  /** Keyed by the ISBN passed in; ISBNs the source does not know (or, with cacheOnly, has not cached) are absent. */
  booksByIsbn(isbns: string[], opts?: CacheOpts): Promise<Map<string, IsbnBook>>;
  /** Like booksByIsbn, but asks about many ISBNs at once and says where the book sits in each series.
   *  Optional, like listGrouping. */
  seriesByIsbn?(isbns: string[]): Promise<Map<string, IsbnMembership>>;
  /** The visible members of the series' grouping (every group, nothing hidden) — see groupSeries.
   *  null: the series does not exist. undefined: only with cacheOnly, when the list is not cached. */
  listMembers(seriesId: string, opts?: ListOpts): Promise<SeriesMember[] | null | undefined>;
  /** The full grouping, hidden entries included; null and undefined as for listMembers. Optional so
   *  that a source which only lists members still satisfies the interface. */
  listGrouping?(seriesId: string, opts?: ListOpts): Promise<SeriesGrouping | null | undefined>;
  findSeries(ref: { id: number } | { slug: string }): Promise<SeriesMatch | null>;
  /** Release dates for books by the source's own ids; ids it does not know are absent. Optional, like listGrouping. */
  booksById?(ids: string[], opts?: CacheOpts): Promise<Map<string, BookRelease>>;
}

export type BookRelease = { releaseDate: string | null; releaseYear: number | null };
