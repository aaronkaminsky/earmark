// Client-safe: the creator page renders with these.

/** `id` is the source's id for the series; `isNew` means the library has no such series yet. */
export type SeriesOption = { id: string; name: string; position: number | null; isNew: boolean };
export type SeriesSuggestion = { workId: number; title: string; options: SeriesOption[] };

export function optionLabel(o: SeriesOption): string {
  return `${o.name}${o.position === null ? "" : ` #${o.position}`}${o.isNew ? " (new series)" : ""}`;
}
