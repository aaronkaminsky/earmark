/**
 * What each media type is expected to carry. Not `.server.ts`: the book page renders with it,
 * and Tidy up's gap query reads the same list, so the two can't disagree.
 */
export const CREATOR_MEDIA_TYPES: readonly string[] = ["book"];

export function expectsCreators(mediaType: string): boolean {
  return CREATOR_MEDIA_TYPES.includes(mediaType);
}

const LABELS: Record<string, string> = { book: "Book", movie: "Movie", tv: "TV", podcast: "Podcast" };

export function mediaTypeLabel(mediaType: string): string {
  return LABELS[mediaType] ?? mediaType;
}
