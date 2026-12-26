import { ExternalLink } from "lucide-react";
import { Link, useFetcher } from "react-router";
import type { NextUpRow } from "../lib/dashboard.server";
import { isWatching } from "../lib/media";
import { externalLinks } from "../lib/work-page";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { CoverThumb } from "./CoverThumb";
import { SaveFeedback, type SaveResult } from "./NoteField";
import { RowMenu } from "./RowMenu";

export type UpNextRow = NextUpRow & { newCount: number };

const LINK = "hover:text-orange-700 dark:hover:text-orange-400";

function UpNextItem({ row, borrowUrl }: { row: UpNextRow; borrowUrl: string }) {
  const save = useFetcher<SaveResult>();
  const priority = useFetcher<SaveResult>();
  const borrow = externalLinks(row.title, undefined, borrowUrl).find((l) => l.label === "Borrow")!.href;
  const watched = isWatching(row.mediaType ?? "book");
  const progress = `${row.read} of ${row.total} ${watched ? "watched" : "read"}`;
  const pct = row.total ? Math.round((row.read / row.total) * 100) : 0;
  return (
    <li className="flex gap-3 py-3">
      <CoverThumb coverUrl={row.coverUrl} mediaType={row.mediaType ?? "book"} />
      <div className="min-w-0 flex-1 space-y-1">
        <div>
          {row.workId != null
            ? <Link to={`/works/${row.workId}`} className={`font-serif font-medium ${LINK}`}>{row.title}</Link>
            : <span className="font-serif font-medium">{row.title}</span>}
          {row.groupName ? <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">({row.groupName})</span> : null}
          {row.band === "high" ? <span className="ml-2"><Badge tone="accent">High</Badge></span> : null}
          {row.band === "new" ? <span className="ml-2"><Badge tone="accent">New</Badge></span> : null}
        </div>
        {row.seriesId != null ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
            <Link to={`/series/${row.seriesId}`} className={LINK}>{row.seriesName}</Link>
            <span aria-hidden="true">·</span>
            <span aria-hidden="true" className="tabular-nums">{progress}</span>
            <div
              role="img" aria-label={progress}
              className="h-1.5 w-16 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-800"
            >
              <div className="h-full rounded-full bg-gray-500 dark:bg-gray-400" style={{ width: `${pct}%` }} />
            </div>
            {row.newCount > 0 ? <Badge tone="accent">{row.newCount} new</Badge> : null}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-3 pt-0.5">
          {row.status === "in_progress" ? (
            <span className="text-sm text-gray-500 dark:text-gray-400">{watched ? "Watching" : "Reading"}</span>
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
          {watched ? null : (
            <a href={borrow} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300 ${LINK}`}>
              Borrow<ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
          <SaveFeedback fetcher={save} />
          {row.workId != null && row.status != null ? (
            <span className="ml-auto">
              <RowMenu label={`Priority for ${row.title}`}>
                <priority.Form method="post" action={`/works/${row.workId}`} className="flex flex-col items-stretch gap-1">
                  <input type="hidden" name="intent" value="set_priority" />
                  {PRIORITY_ACTIONS.map((a) => (
                    <button
                      key={a.value} type="submit" name="priority" value={a.value} aria-pressed={(row.priority ?? "") === a.value}
                      className="rounded px-2 py-1 text-left hover:bg-gray-100 aria-pressed:font-semibold dark:hover:bg-gray-800"
                    >
                      {a.label}
                    </button>
                  ))}
                </priority.Form>
              </RowMenu>
            </span>
          ) : null}
          <SaveFeedback fetcher={priority} />
        </div>
      </div>
    </li>
  );
}

const PRIORITY_ACTIONS = [
  { value: "high", label: "High" }, { value: "low", label: "Low" },
  { value: "snoozed", label: "Snooze" }, { value: "", label: "Clear" },
] as const;
const ABOVE_THE_FOLD = 5;
const rowKey = (r: UpNextRow) => (r.workId != null ? `w${r.workId}` : `s${r.seriesId}`);

/** What to read next: the first rows, then the rest behind Show all, in place. */
export function UpNextList({ rows, borrowUrl }: { rows: UpNextRow[]; borrowUrl: string }) {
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
        {rows.slice(0, ABOVE_THE_FOLD).map((r) => <UpNextItem key={rowKey(r)} row={r} borrowUrl={borrowUrl} />)}
      </ul>
      {rows.length > ABOVE_THE_FOLD ? (
        <details className="mt-1">
          <summary className={`cursor-pointer text-sm text-gray-600 dark:text-gray-300 ${LINK}`}>Show all {rows.length}</summary>
          <ul className="divide-y divide-gray-200 border-t border-gray-200 dark:divide-gray-800 dark:border-gray-800">
            {rows.slice(ABOVE_THE_FOLD).map((r) => <UpNextItem key={rowKey(r)} row={r} borrowUrl={borrowUrl} />)}
          </ul>
        </details>
      ) : null}
    </>
  );
}
