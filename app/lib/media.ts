/** What kinds of thing the library holds, and what each is expected to carry. Not `.server.ts`: pages render with it. */
export const MEDIA_TYPES = ["book", "graphic_novel", "movie", "tv", "podcast"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

/** What a series can be called: one type, or Mixed. */
export const SERIES_TYPES = [...MEDIA_TYPES, "mixed"] as const;
export type SeriesType = (typeof SERIES_TYPES)[number];

/** The types you read. Whatever holds for a book (ISBN, pages, plot, creators, Hardcover) holds for all of them. */
const READING: readonly string[] = ["book", "graphic_novel"];
/** `isReading` for SQL: `w.media_type IN ${READING_SQL}`. */
export const READING_SQL = `(${READING.map((t) => `'${t}'`).join(", ")})`;

/** The types you watch: a film, or one season of a show. */
const WATCHING: readonly string[] = ["movie", "tv"];
export const WATCHING_SQL = `(${WATCHING.map((t) => `'${t}'`).join(", ")})`;

export const isWatching = (mediaType: string): boolean => WATCHING.includes(mediaType);
export const isReading = (mediaType: string): boolean => READING.includes(mediaType);
export const expectsCreators = isReading;
export const isMediaType = (v: unknown): v is MediaType => (MEDIA_TYPES as readonly unknown[]).includes(v);
export const isSeriesType = (v: unknown): v is SeriesType => (SERIES_TYPES as readonly unknown[]).includes(v);

/** What to call one of these in a sentence. */
export const nounFor = (mediaType: string): string => (mediaType === "movie" ? "film" : mediaType === "tv" ? "season" : "book");

const LABELS: Record<string, string> = {
  book: "Book", graphic_novel: "Graphic novel", movie: "Movie", tv: "TV", podcast: "Podcast", mixed: "Mixed",
};

export function mediaTypeLabel(mediaType: string): string {
  return LABELS[mediaType] ?? mediaType;
}
