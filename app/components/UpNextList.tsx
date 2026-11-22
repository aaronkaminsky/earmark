import { ExternalLink } from "lucide-react";
import { Link, useFetcher } from "react-router";
import type { NextUpRow } from "../lib/dashboard.server";
import { externalLinks } from "../lib/work-page";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { SaveFeedback, type SaveResult } from "./NoteField";

export type UpNextRow = NextUpRow & { newCount: number };

const LINK = "hover:text-orange-700 dark:hover:text-orange-400";

function UpNextItem({ row }: { row: UpNextRow }) {
  const save = useFetcher<SaveResult>();
  const borrow = externalLinks(row.title, undefined).find((l) => l.label === "Borrow")!.href;
  const pct = row.total ? Math.round((row.read / row.total) * 100) : 0;
  return (
    <li className="space-y-1.5 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Link to={`/series/${row.seriesId}`} className={`font-medium ${LINK}`}>{row.seriesName}</Link>
        {row.newCount > 0 ? <Badge tone="accent">{row.newCount} new</Badge> : null}
        <div
          role="img" aria-label={`${row.read} of ${row.total} read`}
          className="ml-auto h-1.5 w-24 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-800"
        >
          <div className="h-full rounded-full bg-gray-500 dark:bg-gray-400" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-gray-500 dark:text-gray-400">Next:</span>
        {row.workId != null
          ? <Link to={`/works/${row.workId}`} className={`font-serif ${LINK}`}>{row.title}</Link>
          : <span className="font-serif">{row.title}</span>}
        {row.groupName ? <span className="text-xs text-gray-500 dark:text-gray-400">({row.groupName})</span> : null}
        <span className="ml-auto flex items-center gap-2">
          {row.status === "in_progress" ? (
            <span className="text-sm text-gray-500 dark:text-gray-400">Reading</span>
          ) : row.workId != null ? (
            <save.Form method="post" action={`/works/${row.workId}`}>
              <input type="hidden" name="intent" value="set_status" />
              <Button type="submit" name="status" value="in_progress" variant="secondary" size="sm">Start</Button>
            </save.Form>
          ) : row.bookId ? (
            <save.Form method="post" action="/?index">
              <input type="hidden" name="intent" value="want_series_member" />
              <input type="hidden" name="seriesId" value={row.seriesId} />
              <input type="hidden" name="bookId" value={row.bookId} />
              <Button type="submit" variant="secondary" size="sm">Add to want to read</Button>
            </save.Form>
          ) : null}
          <a href={borrow} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300 ${LINK}`}>
            Borrow<ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <SaveFeedback fetcher={save} />
        </span>
      </div>
    </li>
  );
}

/** Followed series with something next: the first rows, then See all past 5. */
export function UpNextList({ rows, total }: { rows: UpNextRow[]; total: number }) {
  if (!rows.length) {
    return (
      <p className="py-3 text-sm text-gray-500 dark:text-gray-400">
        No followed series with something next. <Link to="/series" className="underline hover:text-orange-700">Browse series</Link>
      </p>
    );
  }
  return (
    <>
      <ul className="divide-y divide-gray-200 dark:divide-gray-800">
        {rows.map((r) => <UpNextItem key={r.seriesId} row={r} />)}
      </ul>
      {total > 5 ? (
        <Link to="/series?follow=next" className={`mt-1 inline-block text-sm text-gray-600 dark:text-gray-300 ${LINK}`}>See all {total}</Link>
      ) : null}
    </>
  );
}
