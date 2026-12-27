import { type KeyboardEvent, useState } from "react";
import { Link, useFetcher } from "react-router";
import { SCAN_STATUSES } from "../lib/library-status";
import { statusWord } from "../lib/status-label";
import type { loader as searchLoader } from "../routes/scan.search";
import type { action as scanAction } from "../routes/_app.scan_.$batchId";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { CoverThumb } from "./CoverThumb";
import { Input } from "./Input";
import { Select } from "./Select";

/**
 * Finding a missed book from inside its row. The review list is one big form and forms can't nest, so nothing here has
 * a name (it would be sent with the list), every button is type="button", and Enter searches instead of submitting.
 */
export function ScanFind({ itemId, book, workId, status: initialStatus, onSettle }: {
  itemId: number;
  book: { title: string; authors: string[] };
  /** The book this row became, once settled. */
  workId: number | null;
  status: string;
  onSettle: () => void;
}) {
  const search = useFetcher<typeof searchLoader>();
  const settle = useFetcher<typeof scanAction>();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(book.title);
  const [authors, setAuthors] = useState(book.authors.join(", "));
  const [status, setStatus] = useState(initialStatus);

  if (workId) {
    const settled = settle.data && "settled" in settle.data ? settle.data.settled : null;
    return (
      <p role="status" className="mt-1 text-xs text-green-700 dark:text-green-400">
        {settled && !settled.added ? "Linked to the copy in your library." : "Added to your library."}{" "}
        <Link to={`/works/${workId}`} className="underline">Open it</Link>
      </p>
    );
  }

  const searching = search.state !== "idle";
  const settling = settle.state !== "idle";
  const run = () => {
    if (!title.trim() || searching) return;
    search.load(`/scan/search?${new URLSearchParams({ q: title.trim(), author: authors.trim() })}`);
  };
  const onEnter = (e: KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    run();
  };
  const send = (fields: Record<string, string>) => {
    if (settling) return;
    onSettle();
    settle.submit({ intent: "settle", itemId: String(itemId), status, ...fields }, { method: "post" });
  };
  const error = settle.data && "error" in settle.data ? settle.data.error : null;

  if (!open) {
    return (
      <Button type="button" variant="secondary" size="sm" className="mt-1" aria-label={`Search for ${book.title}`} onClick={() => setOpen(true)}>
        Search for it
      </Button>
    );
  }
  return (
    <div role="group" aria-label={`Find ${book.title}`} className="mt-2 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={onEnter} aria-label="Title" placeholder="title" className="min-w-40 flex-1" />
        <Input value={authors} onChange={(e) => setAuthors(e.target.value)} onKeyDown={onEnter} aria-label="Author (optional)" placeholder="author (optional)" className="min-w-40 flex-1" />
        <Button type="button" variant="secondary" disabled={searching || !title.trim()} onClick={run}>{searching ? "Searching…" : "Search"}</Button>
      </div>
      {error ? <p role="alert" className="text-xs text-red-700 dark:text-red-400">{error}</p> : null}
      {search.data ? (
        <>
          {search.data.notice ? <p className="text-xs text-amber-600 dark:text-amber-400">{search.data.notice}</p> : null}
          {search.data.candidates.length ? null : <p role="status" className="text-xs text-gray-500 dark:text-gray-400">Nothing found. Try fewer words, or add it by hand.</p>}
          <label className="flex items-center gap-2 text-xs">
            Add as
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              {SCAN_STATUSES.map((s) => <option key={s} value={s}>{statusWord(s, "book", "title")}</option>)}
            </Select>
          </label>
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {search.data.candidates.map(({ existing, ...c }) => (
              <li key={`${c.provider}:${c.externalId}`} className="flex items-center gap-3 py-2">
                <CoverThumb coverUrl={c.coverUrl} mediaType={c.mediaType ?? "book"} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{c.title}</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">{[c.authors.join(", "), c.firstPublicationYear].filter(Boolean).join(" · ")}</p>
                  {existing ? <Badge tone={existing.status}>in library</Badge> : null}
                </div>
                <Button
                  type="button" variant="secondary" size="sm" disabled={settling}
                  aria-label={`${existing ? "Link to" : "Add"} ${c.title}${c.firstPublicationYear ? `, ${c.firstPublicationYear}` : ""}`}
                  onClick={() => send({ candidate: JSON.stringify(c) })}
                >
                  {existing ? "Link" : "Add"}
                </Button>
              </li>
            ))}
          </ul>
          <Button type="button" variant="secondary" size="sm" disabled={settling || !title.trim()} onClick={() => send({ title, authors })}>
            Add “{title.trim()}” by hand
          </Button>
        </>
      ) : null}
    </div>
  );
}
