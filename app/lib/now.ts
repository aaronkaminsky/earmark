import type { ReadingRow } from "./dashboard.server";

/**
 * The Reading list as shown: every row seen since the page opened, in that order, refreshed from
 * the loader's current rows, with the ones no longer in progress marked finished (so their note
 * box stays put after Finished), then any newly started books.
 */
export function keepFinished(shown: ReadingRow[], current: ReadingRow[]): (ReadingRow & { finished: boolean })[] {
  const now = new Map(current.map((r) => [r.workId, r]));
  const seen = new Set(shown.map((r) => r.workId));
  return [
    ...shown.map((r) => ({ ...(now.get(r.workId) ?? r), finished: !now.has(r.workId) })),
    ...current.filter((r) => !seen.has(r.workId)).map((r) => ({ ...r, finished: false })),
  ];
}
