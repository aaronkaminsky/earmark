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
