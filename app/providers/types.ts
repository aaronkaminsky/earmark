export interface WorkCandidate {
  provider: string;
  externalId: string;
  title: string;
  authors: string[];
  firstPublicationYear?: number;
  isbns: string[];
  coverUrl?: string;
  seriesName?: string;
  seriesPosition?: number;
}

export interface MetadataProvider {
  name: string;
  searchWorks(q: { title: string; author?: string }): Promise<WorkCandidate[]>;
  lookupByIsbn(isbn: string): Promise<WorkCandidate | null>;
}
