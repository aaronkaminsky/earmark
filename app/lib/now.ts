import type { ReadingRow, RecentRow } from "./dashboard.server";
import { statusWord } from "./status-label";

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

/** What a Recently changed row says before its status badge (the badge shows only when `badge`). */
export function describeChange(row: RecentRow): { text: string; badge: boolean } {
  switch (row.kind) {
    case "added": return { text: "added as", badge: true };
    case "status": return { text: `${row.fromStatus ? statusWord(row.fromStatus, row.mediaType ?? "book", "title") : "changed"} →`, badge: true };
    case "rating": return { text: row.rating ? `rated ${"★".repeat(row.rating)}` : "rating cleared", badge: false };
    case "note": return { text: "note edited", badge: false };
    default: return { text: "changed, now", badge: true };
  }
}
