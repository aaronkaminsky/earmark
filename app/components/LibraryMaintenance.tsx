import { Fragment, useId, useState, type ReactNode } from "react";
import { Form, Link } from "react-router";
import {
  eventsText, CAN_UNDO, removalSummaryText, seriesText,
  type MergeCandidate, type MergePreview, type WorkSnapshot,
} from "../lib/merge-entries";
import { isWatching, mediaTypeLabel, nounFor } from "../lib/media";
import { statusWord } from "../lib/status-label";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Card } from "./Card";
import { Input } from "./Input";
import { TitleDiff } from "./TitleDiff";

type WorkLink = WorkSnapshot["links"][number];

const LINK_NAMES: Record<string, string> = { hardcover: "Hardcover", googlebooks: "Google Books", sjpl: "San Jose library", tmdb_movie: "TMDB", tmdb_season: "TMDB" };

function LinkName({ link: l }: { link: WorkLink }) {
  if (l.provider !== "openlibrary") return <>{LINK_NAMES[l.provider] ?? l.provider} #{l.value}</>;
  return <a href={`https://openlibrary.org${l.value}`} target="_blank" rel="noreferrer" className="underline">Open Library {l.value.replace("/works/", "")}</a>;
}

/** Values in a row. With `had`, those the kept book didn't have already are marked with `from`, the book they come from. */
function Values<T>({ items, keyOf, had, from, show }: { items: T[]; keyOf: (item: T) => string; had?: T[]; from?: string; show?: (item: T) => ReactNode }) {
  const before = had && new Set(had.map(keyOf));
  if (!items.length) return <>none</>;
  return items.map((item, i) => {
    const gained = before && !before.has(keyOf(item));
    return (
      <Fragment key={keyOf(item)}>
        {i > 0 ? ", " : ""}
        <span className={gained ? "font-semibold" : undefined}>{show ? show(item) : keyOf(item)}</span>
        {gained ? ` (from ${from})` : ""}
      </Fragment>
    );
  });
}
const itself = (text: string) => text;
const linkKey = (l: WorkLink) => `${l.provider} ${l.value}`;

function SnapshotColumn({ heading, s, beside }: { heading: string; s: WorkSnapshot; beside: WorkSnapshot }) {
  return (
    <div role="group" aria-label={heading} className="min-w-56 flex-1 space-y-1 text-sm">
      <h3 className="font-semibold">{heading}: <TitleDiff title={s.title} others={[beside.title]} /></h3>
      <p>{s.authors.join(", ") || "no creators"} · {mediaTypeLabel(s.mediaType)}{s.firstPublicationYear ? ` · ${s.firstPublicationYear}` : ""}</p>
      {isWatching(s.mediaType) ? null : <p>ISBNs: {s.isbns.join(", ") || "none"}</p>}
      <p>Status: {s.entry ? statusWord(s.entry.status, s.mediaType, "title") : "not in library"}{s.entry?.rating ? ` · rating ${s.entry.rating}` : ""}</p>
      {s.entry?.notes ? <p className="whitespace-pre-wrap">Notes: {s.entry.notes}</p> : null}
      <p>{eventsText(s.eventCount, s.lastReadAt)}</p>
      <p>Series: {s.series.map(seriesText).join(", ") || "none"}</p>
      <p>Links: <Values items={s.links} keyOf={linkKey} show={(l) => <LinkName link={l} />} /></p>
    </div>
  );
}

type MergeNames = Record<"current" | "other", { heading: string; phrase: string }>;
const BOOK_PAGE_NAMES: MergeNames = {
  current: { heading: "This book", phrase: "this book" }, other: { heading: "Other book", phrase: "the other book" },
};

/** What a merge would leave, with a choice of which book to keep. `names` is what the page around it calls the two. */
export function MergePreviewPanel({ preview, intent = "merge_work", names = BOOK_PAGE_NAMES }: {
  preview: MergePreview; intent?: string; names?: MergeNames;
}) {
  const { current, other } = preview;
  const [keepId, setKeepId] = useState(preview.defaultKeepId);
  const choice = useId();
  const kept = keepId === current.id ? current : other;
  const dropped = keepId === current.id ? other : current;
  const outcome = preview.outcomes[keepId];
  const from = (dropped === current ? names.current : names.other).phrase;
  return (
    <section aria-label="Merge preview" className="mt-4 space-y-4">
      <div className="flex flex-wrap gap-4">
        <SnapshotColumn heading={names.current.heading} s={current} beside={other} />
        <SnapshotColumn heading={names.other.heading} s={other} beside={current} />
      </div>
      <fieldset className="space-y-1 text-sm">
        <legend className="font-semibold">Keep which record?</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name={choice} checked={keepId === current.id} onChange={() => setKeepId(current.id)} />
          <span>Keep {names.current.phrase} ("<TitleDiff title={current.title} others={[other.title]} />")</span>
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name={choice} checked={keepId === other.id} onChange={() => setKeepId(other.id)} />
          <span>Keep {names.other.phrase} ("<TitleDiff title={other.title} others={[current.title]} />")</span>
        </label>
      </fieldset>
      <div role="group" aria-label="Combined result" className="space-y-1 rounded-lg bg-gray-50 p-3 text-sm dark:bg-gray-900">
        <h3 className="font-semibold">Combined result</h3>
        <p>Title: {kept.title}</p>
        <p>Status: {outcome.entry ? statusWord(outcome.entry.status, kept.mediaType, "title") : "not in library"}</p>
        <p>Rating: {outcome.entry?.rating ?? "none"}</p>
        <p className="whitespace-pre-wrap">Notes: {outcome.entry?.notes ?? "none"}</p>
        <p>{eventsText(outcome.eventCount, null)}</p>
        <p>Series: {outcome.series.map(seriesText).join(", ") || "none"}</p>
        <p>Creators: <Values items={outcome.authors} keyOf={itself} had={kept.authors} from={from} /></p>
        {isWatching(kept.mediaType) && !outcome.isbns.length ? null : <p>ISBNs: <Values items={outcome.isbns} keyOf={itself} had={kept.isbns} from={from} /></p>}
        <p>Links: <Values items={outcome.links} keyOf={linkKey} had={kept.links} from={from} show={(l) => <LinkName link={l} />} /></p>
      </div>
      <p className="text-sm">"{dropped.title}" will be deleted. {CAN_UNDO}</p>
      <Form method="post" preventScrollReset={intent !== "merge_work"}>
        <input type="hidden" name="intent" value={intent} />
        <input type="hidden" name="keepId" value={kept.id} />
        <input type="hidden" name="otherId" value={dropped.id} />
        <Button type="submit" variant="danger">Confirm merge</Button>
      </Form>
    </section>
  );
}

export function LibraryMaintenance({ snapshot, mergeQ, mergeResults, mergeTotal, preview, open }: {
  snapshot: WorkSnapshot;
  open: "merge" | "remove" | null;
  mergeQ: string;
  mergeResults: MergeCandidate[];
  /** How many matched, of which mergeResults are the first. */
  mergeTotal: number;
  preview: MergePreview | null;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const noun = nounFor(snapshot.mediaType);
  const hasHistory = snapshot.eventCount > 0;
  return (
    <Card className="mt-6 scroll-mt-4">
      <section id="library-maintenance" aria-label="Library maintenance" className="space-y-4">
        <h2 className="text-sm font-semibold text-gray-500 dark:text-gray-400">Library maintenance</h2>
        <details open={open === "remove" ? true : undefined}>
          <summary className="cursor-pointer text-sm font-medium">Remove from library…</summary>
          <Form method="post" className="mt-2 space-y-2 text-sm">
            <input type="hidden" name="intent" value="remove_work" />
            <p>This will delete "{snapshot.title}" and everything attached to it: {removalSummaryText(snapshot)}. {CAN_UNDO}</p>
            {hasHistory ? (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox" name="confirmHistory" value="1"
                  checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)}
                />
                I understand this {noun}'s {isWatching(snapshot.mediaType) ? "watching" : "read"} history will be deleted
              </label>
            ) : null}
            <Button type="submit" variant="danger" disabled={hasHistory && !confirmed}>Remove</Button>
          </Form>
        </details>
        <details open={open === "merge" || mergeQ !== "" || preview !== null ? true : undefined}>
          <summary className="cursor-pointer text-sm font-medium">Merge into another {noun}…</summary>
          <Form method="get" preventScrollReset className="mt-2 flex flex-wrap items-center gap-2">
            <Input
              name="mergeQ" defaultValue={mergeQ} className="min-w-48 flex-1"
              placeholder="Search your library by title or author" aria-label="Search your library by title or author"
            />
            <Button type="submit" variant="secondary" size="sm">Search</Button>
          </Form>
          {mergeQ.length >= 2 ? (
            mergeResults.length ? (
              <ul className="mt-2 space-y-1 text-sm">
                {mergeResults.map((r) => (
                  <li key={r.workId} className="flex flex-wrap items-center gap-2">
                    <Link to={`?mergeWith=${r.workId}`} preventScrollReset className="font-medium hover:text-orange-600 dark:hover:text-orange-400"><TitleDiff title={r.title} others={[snapshot.title]} /></Link>
                    <span className="text-gray-500 dark:text-gray-400">{r.authors.join(", ")}</span>
                    {r.status ? <Badge tone={r.status}>{statusWord(r.status, r.mediaType, "title")}</Badge> : <span className="text-gray-500 dark:text-gray-400">not in library</span>}
                  </li>
                ))}
                {mergeTotal > mergeResults.length ? (
                  <li className="text-gray-500 dark:text-gray-400">Showing {mergeResults.length} of {mergeTotal}. Add another word to narrow it down.</li>
                ) : null}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">No other books match "{mergeQ}".</p>
            )
          ) : null}
          {preview ? <MergePreviewPanel key={preview.other.id} preview={preview} /> : null}
        </details>
      </section>
    </Card>
  );
}
