import { KIND_LABEL, type SeriesKind } from "./series-kinds";

/**
 * What the lists on Tidy up, Releases and Series say about a row you have just dealt with. Not `.server`: the page
 * writes the line, and the server names the same action for Undo, so both take the words from here.
 */
const q = (name: string) => `"${name}"`;

export const dismissedLabel = (titles: string[]) => (titles.length === 1 ? `Dismissed ${q(titles[0])}` : `Dismissed ${titles.length} finds`);
export const addedLabel = (title: string) => `Added ${q(title)}`;
export const alreadyHaveLabel = (find: string, owned: string) => `Marked ${q(find)} as your copy of ${q(owned)}`;
export const mergedLabel = (dropped: string[], kept: string) =>
  `Merged ${dropped.length === 1 ? q(dropped[0]) : `${dropped.length} books`} into ${q(kept)}`;
export const notDuplicateLabel = (title: string) => `Marked ${q(title)} as not a duplicate`;
export const suggestionLabel = (name: string) => `Dismissed the suggestion to follow ${q(name)}`;
export const followLabel = (name: string, status: "active" | "archived", watching = false) =>
  `${status === "active" ? "Following" : watching ? "Stopped following" : "Archived"} ${q(name)}`;
export const seenLabel = (title: string) => `Marked ${q(title)} as seen`;
export const kindLabel = (title: string, series: string, kind: SeriesKind) => `Set ${q(title)} in ${q(series)} to “${KIND_LABEL[kind]}”`;
export const ignoredLabel = {
  no_year: (title: string) => `Ignored the missing year of ${q(title)}`,
  no_creators: (title: string) => `Ignored the missing creator of ${q(title)}`,
  series_position: (title: string, series: string) => `Ignored the missing number of ${q(title)} in ${q(series)}`,
  same_number: (series: string, position: number) => `Ignored the books sharing #${position} in ${q(series)}`,
  missing_number: (series: string) => `Ignored the missing numbers in ${q(series)}`,
};

/** A row, or several settled together, and the line to leave behind. */
export type Settled<T> = {
  keys: string[]; rows: T[];
  /** The rows that stood before it, nearest last. */
  after: string[];
  text: string;
  /** The filter it was settled under: another one starts afresh. */
  scope: string;
  /** The newest thing to undo at the time. */
  seen: number;
};

export type Placed<T> = { key: string; row: T } | { key: string; settled: Settled<T> };
export const keysOf = <T>(i: Placed<T>): string[] => ("row" in i ? [i.key] : i.settled.keys);

/** The rows, with a line in the place of each one that has been settled and gone. */
export function keepPlaces<T>(rows: T[], keyOf: (row: T) => string, settled: Settled<T>[]): Placed<T>[] {
  const items: Placed<T>[] = rows.map((row) => ({ key: keyOf(row), row }));
  const present = new Set(items.map((i) => i.key));
  for (const s of settled) {
    if (s.keys.some((k) => present.has(k))) continue;
    const before = [...s.after].reverse().map((k) => items.findIndex((i) => keysOf(i).includes(k))).find((i) => i >= 0) ?? -1;
    items.splice(before + 1, 0, { key: s.keys[0], settled: s });
  }
  return items;
}

/** The recorded action behind a line, if it can still be undone. `recent` is newest first. */
export const undoIdOf = (s: Pick<Settled<unknown>, "text" | "seen">, recent: { id: number; label: string }[]): number | null =>
  recent.find((u) => u.id > s.seen && u.label === s.text)?.id ?? null;
