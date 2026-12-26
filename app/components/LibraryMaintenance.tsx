import { useState } from "react";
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

function LinkList({ links }: { links: WorkSnapshot["links"] }) {
  const shown = links.filter((l) => l.provider === "openlibrary" || l.provider === "hardcover");
  if (!shown.length) return <>none</>;
  return (
    <>
      {shown.map((l, i) => (
        <span key={`${l.provider}-${l.value}`}>
          {i > 0 ? ", " : ""}
          {l.provider === "openlibrary" ? (
            <a href={`https://openlibrary.org${l.value}`} target="_blank" rel="noreferrer" className="underline">Open Library</a>
          ) : `Hardcover #${l.value}`}
        </span>
      ))}
    </>
  );
}

function SnapshotColumn({ heading, s }: { heading: string; s: WorkSnapshot }) {
  return (
    <div role="group" aria-label={heading} className="min-w-56 flex-1 space-y-1 text-sm">
      <h3 className="font-semibold">{heading}: {s.title}</h3>
      <p>{s.authors.join(", ") || "no creators"} · {mediaTypeLabel(s.mediaType)}{s.firstPublicationYear ? ` · ${s.firstPublicationYear}` : ""}</p>
      {isWatching(s.mediaType) ? null : <p>ISBNs: {s.isbns.join(", ") || "none"}</p>}
      <p>Status: {s.entry ? statusWord(s.entry.status, s.mediaType, "title") : "not in library"}{s.entry?.rating ? ` · rating ${s.entry.rating}` : ""}</p>
      {s.entry?.notes ? <p className="whitespace-pre-wrap">Notes: {s.entry.notes}</p> : null}
      <p>{eventsText(s.eventCount, s.lastReadAt)}</p>
      <p>Series: {s.series.map(seriesText).join(", ") || "none"}</p>
      <p>Links: <LinkList links={s.links} /></p>
    </div>
  );
}

function MergePreviewPanel({ preview }: { preview: MergePreview }) {
  const { current, other } = preview;
  const [keepId, setKeepId] = useState(preview.defaultKeepId);
  const kept = keepId === current.id ? current : other;
  const dropped = keepId === current.id ? other : current;
  const outcome = preview.outcomes[keepId];
  return (
    <section aria-label="Merge preview" className="mt-4 space-y-4">
      <div className="flex flex-wrap gap-4">
        <SnapshotColumn heading="This book" s={current} />
        <SnapshotColumn heading="Other book" s={other} />
      </div>
      <fieldset className="space-y-1 text-sm">
        <legend className="font-semibold">Keep which record?</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="keepChoice" checked={keepId === current.id} onChange={() => setKeepId(current.id)} />
          Keep this book ("{current.title}")
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="keepChoice" checked={keepId === other.id} onChange={() => setKeepId(other.id)} />
          Keep the other book ("{other.title}")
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
      </div>
      <p className="text-sm">"{dropped.title}" will be deleted. {CAN_UNDO}</p>
      <Form method="post">
        <input type="hidden" name="intent" value="merge_work" />
        <input type="hidden" name="keepId" value={kept.id} />
        <input type="hidden" name="otherId" value={dropped.id} />
        <Button type="submit" variant="danger">Confirm merge</Button>
      </Form>
    </section>
  );
}

export function LibraryMaintenance({ snapshot, mergeQ, mergeResults, preview, open }: {
  snapshot: WorkSnapshot;
  open: "merge" | "remove" | null;
  mergeQ: string;
  mergeResults: MergeCandidate[];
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
                    <Link to={`?mergeWith=${r.workId}`} preventScrollReset className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.title}</Link>
                    <span className="text-gray-500 dark:text-gray-400">{r.authors.join(", ")}</span>
                    <Badge tone={r.status}>{r.status}</Badge>
                  </li>
                ))}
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
