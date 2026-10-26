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
}

export interface SeriesMatch { externalId: string; name: string; slug: string }

/** What a series source knows about one ISBN: the book it belongs to and that book's series. */
export interface IsbnBook { bookId: string; series: SeriesMatch[] }

/** Answers "which books are in this series", which no MetadataProvider can. */
export interface SeriesSource {
  name: string;
  /** Keyed by the ISBN passed in; ISBNs the source does not know are absent. */
  booksByIsbn(isbns: string[]): Promise<Map<string, IsbnBook>>;
  /** Canonical members only — see canonicalMembers. */
  listMembers(seriesId: string): Promise<SeriesMember[] | null>;
  findSeries(ref: { id: number } | { slug: string }): Promise<SeriesMatch | null>;
}
