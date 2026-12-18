import { ExternalLink } from "lucide-react";
import { Link, useFetcher } from "react-router";
import type { NextUpRow } from "../lib/dashboard.server";
import { externalLinks } from "../lib/work-page";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { CoverThumb } from "./CoverThumb";
import { SaveFeedback, type SaveResult } from "./NoteField";

export type UpNextRow = NextUpRow & { newCount: number };

const LINK = "hover:text-orange-700 dark:hover:text-orange-400";

function UpNextItem({ row, borrowUrl }: { row: UpNextRow; borrowUrl: string }) {
  const save = useFetcher<SaveResult>();
  const borrow = externalLinks(row.title, undefined, borrowUrl).find((l) => l.label === "Borrow")!.href;
  const pct = row.total ? Math.round((row.read / row.total) * 100) : 0;
  return (
    <li className="flex gap-3 py-3">
      <CoverThumb coverUrl={row.coverUrl} mediaType="book" />
      <div className="min-w-0 flex-1 space-y-1">
        <div>
          {row.workId != null
            ? <Link to={`/works/${row.workId}`} className={`font-serif font-medium ${LINK}`}>{row.title}</Link>
            : <span className="font-serif font-medium">{row.title}</span>}
          {row.groupName ? <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">({row.groupName})</span> : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
          <Link to={`/series/${row.seriesId}`} className={LINK}>{row.seriesName}</Link>
          <span aria-hidden="true">·</span>
          <span aria-hidden="true" className="tabular-nums">{row.read} of {row.total} read</span>
          <div
            role="img" aria-label={`${row.read} of ${row.total} read`}
            className="h-1.5 w-16 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-800"
          >
            <div className="h-full rounded-full bg-gray-500 dark:bg-gray-400" style={{ width: `${pct}%` }} />
          </div>
          {row.newCount > 0 ? <Badge tone="accent">{row.newCount} new</Badge> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-0.5">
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
              <input type="hidden" name="seriesId" value={row.seriesId ?? ""} />
              <input type="hidden" name="bookId" value={row.bookId} />
              <Button type="submit" variant="secondary" size="sm">Add to want to read</Button>
            </save.Form>
          ) : null}
          <a href={borrow} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300 ${LINK}`}>
            Borrow<ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <SaveFeedback fetcher={save} />
        </div>
      </div>
    </li>
  );
}

/** Followed series with something next: the first rows, then See all past 5. */
export function UpNextList({ rows, total, borrowUrl }: { rows: UpNextRow[]; total: number; borrowUrl: string }) {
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
        {rows.map((r) => <UpNextItem key={r.seriesId} row={r} borrowUrl={borrowUrl} />)}
      </ul>
      {total > 5 ? (
        <Link to="/series?follow=next" className={`mt-1 inline-block text-sm text-gray-600 dark:text-gray-300 ${LINK}`}>See all {total}</Link>
      ) : null}
    </>
  );
}
