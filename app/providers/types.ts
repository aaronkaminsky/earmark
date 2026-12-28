import type { MediaType } from "../lib/media";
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
  mediaType?: MediaType;
  /** The raw plot, when a search result carries one. */
  description?: string;
  /** Found by a looser search than the title as scanned, so it is offered but not ticked. */
  loose?: boolean;
}

export interface MetadataProvider {
  name: string;
  searchWorks(q: { title?: string; author?: string; backlist?: boolean; limit?: number }): Promise<WorkCandidate[]>;
  lookupByIsbn(isbn: string): Promise<WorkCandidate | null>;
  /** The raw plot and subjects of one of its own works; null when it has no such work. */
  detailsById?(externalId: string): Promise<{ description: string | null; subjects: string[] } | null>;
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
  /** Plot, tags and figures for books, by the source's own ids or by ISBN; unknown ones are absent. Optional. */
  detailsById?(ids: string[]): Promise<Map<string, SourceDetails>>;
  detailsByIsbn?(isbns: string[]): Promise<Map<string, SourceDetails>>;
  /** The visible members of the series' grouping (every group, nothing hidden) — see groupSeries.
   *  null: the series does not exist. undefined: only with cacheOnly, when the list is not cached. */
  listMembers(seriesId: string, opts?: ListOpts): Promise<SeriesMember[] | null | undefined>;
  /** The full grouping, hidden entries included; null and undefined as for listMembers. Optional so
   *  that a source which only lists members still satisfies the interface. */
  listGrouping?(seriesId: string, opts?: ListOpts): Promise<SeriesGrouping | null | undefined>;
  findSeries(ref: { id: number } | { slug: string }): Promise<SeriesMatch | null>;
  /** Books by words, best first. Optional. */
  findBooks?(query: string): Promise<BookHit[]>;
  /** One book by the source's own id or slug; null when there is none (or, with cacheOnly, it isn't cached). Optional. */
  bookByRef?(ref: { id: string } | { slug: string }, opts?: CacheOpts): Promise<BookHit | null>;
  /** Release dates for books by the source's own ids; ids it does not know are absent. Optional, like listGrouping. */
  booksById?(ids: string[], opts?: CacheOpts): Promise<Map<string, BookRelease>>;
}

/** One book of the source's, as a person choosing between several needs it. */
export interface BookHit { bookId: string; title: string; authors: string[]; year: number | null; slug: string | null; coverUrl: string | null }

/** What a series source says about a book, as it says it: the text is not cleaned yet. */
export interface SourceDetails {
  bookId: string; description: string | null; headline: string | null; pages: number | null;
  tags: string[]; rating: number | null; ratingsCount: number; coverUrl?: string | null;
}

export type BookRelease = { releaseDate: string | null; releaseYear: number | null };

/** A film or a show, as a search lists it. */
export interface ScreenHit { kind: "movie" | "tv"; id: number; title: string; year: number | null; posterUrl: string | null; overview: string | null }

/** What is known about a film or a season: the plot as the source has it, not cleaned. */
export interface ScreenFacts { releaseDate: string | null; posterUrl: string | null; overview: string | null }
/** `collectionId` is the run of films it belongs to, known only when the film was asked for by number. */
export interface ScreenMovie extends ScreenFacts {
  id: number; title: string; collectionId?: number | null;
  /** TMDB's genre numbers, and the length in minutes; like `collectionId`, only when asked for by number. */
  genres?: number[]; runtime?: number | null;
}
export interface ScreenSeason extends ScreenFacts { id: number; number: number; episodes: number | null; name?: string | null }
/** Numbered seasons only, in order: specials are left out. */
export interface ScreenShow { id: number; title: string; year: number | null; posterUrl: string | null; overview: string | null; genres?: number[]; seasons: ScreenSeason[] }

/** Looks up films and shows. `movie` and `show` are null when the source has none by that number. */
export interface ScreenSource {
  name: string;
  /** Exact titles first. `query` may end in a year; `year` is one already known, which only orders the answer. */
  search(query: string, only?: { kind?: ScreenHit["kind"]; year?: number | null }): Promise<ScreenHit[]>;
  movie(id: number): Promise<ScreenMovie | null>;
  show(id: number): Promise<ScreenShow | null>;
  /** The episodes of one season, or null when there is no such season. */
  episodes?(showId: number, season: number): Promise<{ number: number; name: string | null }[] | null>;
  /** The films of a collection, announced ones too. */
  collection?(id: number): Promise<ScreenMovie[] | null>;
}
