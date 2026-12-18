/** "This year" in UTC, like recency.ts, so the boundary never depends on the host's timezone. */
export function thisYear(now = new Date()): number {
  return now.getUTCFullYear();
}

/** Unpublished: flagged, or dated later than this year. */
export function isUnpublished(w: { unpublished: boolean; firstPublicationYear: number | null }, now = new Date()): boolean {
  return w.unpublished || (w.firstPublicationYear != null && w.firstPublicationYear > thisYear(now));
}

/** The flag to store when the user saves Details: their checkbox, or a future year. */
export function unpublishedOnSave(checked: boolean, year: number | null, now = new Date()): boolean {
  return checked || (year != null && year > thisYear(now));
}
