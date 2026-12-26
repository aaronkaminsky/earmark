import { useEffect, useState } from "react";
import { Link, useFetcher } from "react-router";
import type { ReadingRow } from "../lib/dashboard.server";
import { keepFinished } from "../lib/now";
import { isWatching } from "../lib/media";
import { Bookmark } from "./Bookmark";
import { Button } from "./Button";
import { CoverThumb } from "./CoverThumb";
import { Hidden } from "./EditFields";
import { NoteField, SaveFeedback, type SaveResult } from "./NoteField";

const LINK = "hover:text-orange-700 dark:hover:text-orange-400";

function ReadingItem({ row }: { row: ReadingRow & { finished: boolean } }) {
  const status = useFetcher<SaveResult>();
  const pending = status.formData?.get("status");
  const finished = pending ? pending === "read" : row.finished;
  const undo = finished && status.data && "ok" in status.data ? status.data.undo : undefined;
  return (
    <li className="flex gap-3 py-3">
      <CoverThumb coverUrl={row.coverUrl} mediaType={row.mediaType} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="min-w-0">
            <Link to={`/works/${row.workId}`} className={`font-serif font-medium ${LINK}`}>{row.title}</Link>
            {row.seriesId ? (
              <Link to={`/series/${row.seriesId}`} className={`ml-2 text-sm text-gray-500 dark:text-gray-400 ${LINK}`}>
                {row.seriesName}{row.position != null ? ` #${row.position}` : ""}
              </Link>
            ) : null}
          </div>
          <status.Form method="post" action={`/works/${row.workId}`} className="flex items-center gap-2">
            {/* Finishing a collection finished its stories too: Undo then puts them all back. */}
            <Hidden fields={undo ?? { intent: "set_status" }} />
            {finished ? (
              <>
                <span className="text-sm text-gray-600 dark:text-gray-300">{isWatching(row.mediaType) ? "Marked watched" : "Marked read"}</span>
                <Button type="submit" name="status" value="in_progress" variant="secondary" size="sm">Undo</Button>
              </>
            ) : (
              <Button type="submit" name="status" value="read" variant="secondary" size="sm">Finished</Button>
            )}
            <SaveFeedback fetcher={status} />
          </status.Form>
        </div>
        {row.mediaType === "tv" && !finished ? <Bookmark compact last={row.lastEpisode ?? null} of={row.episodeCount ?? null} action={`/works/${row.workId}`} /> : null}
        <NoteField notes={row.notes} action={`/works/${row.workId}`} />
      </div>
    </li>
  );
}

/**
 * In-progress books, each with Finished and a note. A finished book stays listed (marked read,
 * with Undo and its note box) until the page is left: see keepFinished. Key it by location.
 */
export function ReadingList({ rows }: { rows: ReadingRow[] }) {
  const [seen, setSeen] = useState(rows);
  useEffect(() => setSeen((prev) => keepFinished(prev, rows)), [rows]);
  const shown = keepFinished(seen, rows);
  if (!shown.length) {
    return (
      <p className="py-3 text-sm text-gray-500 dark:text-gray-400">
        Nothing in progress. <a href="#up-next" className="underline hover:text-orange-700">Pick one from Up next.</a>
      </p>
    );
  }
  return (
    <ul className="divide-y divide-gray-200 dark:divide-gray-800">
      {shown.map((r) => <ReadingItem key={r.workId} row={r} />)}
    </ul>
  );
}
