import { useEffect } from "react";
import { Form, Link, useFetcher, useNavigate, useNavigation } from "react-router";
import type { EditResult } from "../lib/book-edits";
import { cn } from "../lib/cn";
import type { FoundBook, MatchState } from "../lib/hardcover-match.server";
import { HEADING, TEXT_BUTTON } from "../lib/ui";
import { CoverThumb } from "./CoverThumb";
import { FieldError, Hidden } from "./EditFields";

const LINKED = "underline underline-offset-2 hover:text-orange-700 dark:hover:text-orange-400";

/** Hardcover's average, linked to the book there. */
export function HardcoverRating({ workId, rating, count }: { workId: number; rating: number; count: number }) {
  return <a href={`/works/${workId}/hardcover`} target="_blank" rel="noreferrer" title={`${count} ratings`} className={LINKED}>{rating.toFixed(1)} of 5</a>;
}

/**
 * What the book is matched to on Hardcover, with the ways to put it right. `query` starts the search. Give it the match as its
 * key: the title it looks up belongs to one match. */
export function EditMatch({ workId, match, query }: { workId: number; match: MatchState; query: string }) {
  const lookup = useFetcher<{ title: string | null }>();
  const unlink = useFetcher<EditResult>();
  const searching = new URLSearchParams(useNavigation().location?.search).has("hcQ");
  const unknown = match.available && match.by !== null && match.title === null;
  // Asked for once, after the page is up: the first time takes a request to Hardcover.
  useEffect(() => {
    if (unknown && lookup.state === "idle" && !lookup.data) lookup.load(`/works/${workId}/hardcover?title=1`);
  }, [unknown, lookup, workId]);
  const title = match.title ?? lookup.data?.title;
  const find = (label: string) => (
    <Link to={`?${new URLSearchParams({ hcQ: query })}#field-hardcover`} preventScrollReset className={TEXT_BUTTON}>{searching ? "Searching…" : label}</Link>
  );
  return (
    <div className="space-y-1">
      {match.by ? (
        <p>
          Matched to{" "}
          {match.available ? <a href={`/works/${workId}/hardcover`} target="_blank" rel="noreferrer" className={LINKED}>{title ?? "a book there"}</a> : "a book there"}
          {match.by === "isbn" ? " by its ISBN" : ""}
        </p>
      ) : <p>Not matched</p>}
      {match.available ? (
        <unlink.Form method="post" className="flex flex-wrap gap-x-3 text-xs text-gray-600 dark:text-gray-400">
          {find(match.by ? "Change" : "Find a match")}
          {match.by ? (
            <>
              <Hidden fields={{ intent: "unlink_match" }} />
              <button type="submit" disabled={unlink.state !== "idle"} aria-label="Unlink from Hardcover" className={TEXT_BUTTON}>{unlink.state === "idle" ? "Unlink" : "Unlinking…"}</button>
            </>
          ) : null}
          <FieldError result={unlink.data} />
        </unlink.Form>
      ) : <p className="text-xs text-gray-500 dark:text-gray-400">Matching needs a Hardcover token.</p>}
    </div>
  );
}

function Hit({ workId, book: b }: { workId: number; book: FoundBook }) {
  const fetcher = useFetcher<EditResult>();
  const navigate = useNavigate();
  const done = !!fetcher.data && "ok" in fetcher.data;
  useEffect(() => { if (done) navigate(`/works/${workId}`, { replace: true, preventScrollReset: true }); }, [done, navigate, workId]);
  return (
    <li className="flex items-center gap-3 py-2">
      <CoverThumb coverUrl={b.coverUrl} mediaType="book" />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-gray-900 dark:text-gray-100">{b.title}</p>
        <p className="text-xs text-gray-500 dark:text-gray-400">{[b.authors.slice(0, 3).join(", "), b.year].filter(Boolean).join(" · ")}</p>
        <FieldError result={fetcher.data} />
      </div>
      {b.here?.id === workId ? <span className="text-xs text-gray-500 dark:text-gray-400">This book&apos;s match</span>
        : b.here ? <span className="max-w-32 text-xs text-gray-500 dark:text-gray-400">Matched to <Link to={`/works/${b.here.id}`} className={LINKED}>{b.here.title}</Link></span>
        : (
          <fetcher.Form method="post">
            <Hidden fields={{ intent: "set_match", bookId: b.bookId }} />
            <button type="submit" disabled={fetcher.state !== "idle"} aria-label={`Match to ${b.title}${b.year ? `, ${b.year}` : ""}`} className="rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium dark:border-gray-700 dark:bg-gray-900">This one</button>
          </fetcher.Form>
        )}
    </li>
  );
}

/** Choosing the Hardcover book: a search on the page itself, so it needs no JavaScript. */
export function MatchFinder({ workId, query, books, error }: { workId: number; query: string; books: FoundBook[]; error: string | null }) {
  return (
    <section aria-labelledby="hardcover-heading" className="max-w-[590px] rounded-xl border border-gray-200 bg-white p-4 text-sm dark:border-gray-800 dark:bg-gray-900">
      <div className="flex items-baseline justify-between">
        <h2 id="hardcover-heading" className={HEADING}>Match on Hardcover</h2>
        <Link to={`/works/${workId}`} replace preventScrollReset className={cn("text-xs", TEXT_BUTTON)}>Close</Link>
      </div>
      <Form method="get" preventScrollReset replace className="flex gap-2">
        <input
          key={query} id="field-hardcover" name="hcQ" defaultValue={query} aria-label="Search Hardcover" placeholder="Title and author, or a hardcover.app link" autoComplete="off"
          className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-2.5 py-1 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30 dark:border-gray-700 dark:bg-gray-950"
        />
        <button type="submit" className="rounded-lg border border-gray-300 px-3 py-1 font-medium dark:border-gray-700">Search</button>
      </Form>
      {error ? <p role="alert" className="mt-2 text-red-700 dark:text-red-400">{error}</p> : null}
      {books.length ? <ul className="mt-2 divide-y divide-gray-100 dark:divide-gray-800">{books.map((b) => <Hit key={b.bookId} workId={workId} book={b} />)}</ul> : null}
    </section>
  );
}
