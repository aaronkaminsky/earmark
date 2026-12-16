/**
 * The kinds of book a work can be within one series. `series_work.kind` is plain text, so this
 * list is TypeScript-only for the CHECK-less column. The schema imports the tuple from here.
 *
 * This module is deliberately NOT `.server.ts`: the series UI renders the labels and the action
 * that validates its submission needs `isSeriesKind`. Same reason `app/lib/roles.ts` exists.
 */
export const SERIES_KINDS = ["main", "spinoff", "stories", "other"] as const;

export type SeriesKind = (typeof SERIES_KINDS)[number];

export function isSeriesKind(value: string): value is SeriesKind {
  return (SERIES_KINDS as readonly string[]).includes(value);
}

export const KIND_LABEL: Record<SeriesKind, string> = {
  main: "Main series",
  spinoff: "Side story",
  stories: "Short story or novella",
  other: "Other book in this world",
};
