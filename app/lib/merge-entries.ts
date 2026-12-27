import type { LibraryStatus } from "./import.server";

// Pure rules shared by mergeWorks (server) and the merge preview (UI). No DB access here, so a
// component can import the types and helpers.

export type EntryLike = { status: LibraryStatus; rating: number | null; notes: string | null; statusOverridden: boolean };
export type SeriesLinkLike = { seriesId: number; seriesName: string; position: number | null };

export type WorkSnapshot = {
  id: number;
  title: string;
  mediaType: string;
  firstPublicationYear: number | null;
  authors: string[];
  isbns: string[];
  editionCount: number;
  entry: EntryLike | null;
  eventCount: number;
  lastReadAt: string | null;
  series: SeriesLinkLike[];
  links: { provider: string; value: string }[];
};

export type MergeOutcome = {
  entry: EntryLike | null; eventCount: number; series: SeriesLinkLike[];
  authors: string[]; isbns: string[]; links: WorkSnapshot["links"];
};

export type MergePreview = {
  current: WorkSnapshot;
  other: WorkSnapshot;
  defaultKeepId: number;
  /** Keyed by the id of the work that would be kept. */
  outcomes: Record<number, MergeOutcome>;
};

export type MergeCandidate = { workId: number; title: string; mediaType: string; authors: string[]; status: string | null };

export const STATUS_RANK: Record<LibraryStatus, number> = {
  read: 5, in_progress: 4, want_to_read: 3, abandoned: 2, excluded: 1,
};

export const STATUS_LABEL: Record<LibraryStatus, string> = {
  read: "Read", in_progress: "In progress", want_to_read: "Want to read", abandoned: "Abandoned", excluded: "Excluded",
};

export const CAN_UNDO = "You can undo this for an hour.";

function cleanNotes(notes: string | null): string | null {
  const t = notes?.trim();
  return t ? t : null;
}

/** The entry a merge leaves on the kept work. The furthest-along status wins, ties go to kept. */
export function combineEntries(kept: EntryLike | null, other: EntryLike | null): EntryLike | null {
  if (!kept) return other;
  if (!other) return kept;
  const statusFrom = STATUS_RANK[other.status] > STATUS_RANK[kept.status] ? other : kept;
  const a = cleanNotes(kept.notes);
  const b = cleanNotes(other.notes);
  const notes = a && b ? (a === b ? a : `${a}\n\n${b}`) : (a ?? b);
  return {
    status: statusFrom.status,
    statusOverridden: statusFrom.statusOverridden,
    rating: kept.rating ?? other.rating,
    notes,
  };
}

/** Mirrors mergeWorks's series handling: kept position wins, a null one is filled from the other. */
export function combineSeriesLinks(kept: SeriesLinkLike[], other: SeriesLinkLike[]): SeriesLinkLike[] {
  const out = kept.map((l) => ({ ...l }));
  for (const o of other) {
    const k = out.find((l) => l.seriesId === o.seriesId);
    if (!k) out.push({ ...o });
    else if (k.position === null && o.position !== null) k.position = o.position;
  }
  return out;
}

export function eventsText(count: number, last: string | null): string {
  if (count === 0) return "no read events";
  const base = `${count} read event${count === 1 ? "" : "s"}`;
  return last ? `${base}, last ${last.slice(0, 10)}` : base;
}

export function seriesText(s: { seriesName: string; position: number | null }): string {
  return s.position === null ? s.seriesName : `${s.seriesName} #${s.position}`;
}

export function removalSummaryText(s: WorkSnapshot): string {
  const parts = [
    s.entry ? `status ${STATUS_LABEL[s.entry.status]}` : "no library status",
    eventsText(s.eventCount, s.lastReadAt),
    ...s.series.map(seriesText),
    `${s.editionCount} edition${s.editionCount === 1 ? "" : "s"}${s.isbns.length ? ` (${s.isbns.join(", ")})` : ""}`,
  ];
  return parts.join(" · ");
}
