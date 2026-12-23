import { normalizeCreatorName, normalizeSeriesName } from "./normalize";

// No server imports here: the creator page's Backlist renders with these.

/** A row's plot; plotChecked is false until the sources have been asked. */
export type PlotFields = { plot: string | null; plotTags: string[]; plotChecked: boolean };
export type BacklistRow = { id: number; title: string; publicationDate: string | null; authors: string[] } & PlotFields;

/** One key per person, so "Tchaikovsky, Adrian" and "Adrian Tchaikovsky" count once. */
const personKey = (name: string) => normalizeSeriesName(normalizeCreatorName(name));

/** Names other than the creator's, each once. */
function others(authors: string[], creatorName: string): string[] {
  const seen = new Set([personKey(creatorName)]);
  return authors.filter((a) => {
    const key = personKey(a);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The creator's own books apart from those with several authors, which are mostly anthologies. A row with no
 * author on record counts as their own: it was found by searching for them.
 */
export function splitBacklist<T extends BacklistRow>(rows: T[], creatorName: string): { own: T[]; shared: T[] } {
  const isShared = (r: T) => new Set(r.authors.map(personKey)).size > 1;
  return { own: rows.filter((r) => !isShared(r)), shared: rows.filter(isShared) };
}

const MAX_NAMED = 3;

/** "with Bo, Cy, Di and 2 others", or "by …" when the provider doesn't credit the creator. Empty when they are alone. */
export function otherAuthors(authors: string[], creatorName: string): string {
  const names = others(authors, creatorName);
  if (!names.length) return "";
  const rest = names.length - MAX_NAMED;
  const credited = authors.some((a) => personKey(a) === personKey(creatorName));
  return `${credited ? "with" : "by"} ${names.slice(0, MAX_NAMED).join(", ")}${rest > 0 ? ` and ${rest} other${rest === 1 ? "" : "s"}` : ""}`;
}
