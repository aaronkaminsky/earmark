import { useFetcher } from "react-router";
import { cn } from "../lib/cn";
import type { CollectedIn } from "../lib/collected-in";
import type { LibraryStatus } from "../lib/import.server";
import { PRIORITIES, PRIORITY_LABEL, type Priority } from "../lib/priority";
import { formatReadDate } from "../lib/read-date";
import type { Reading } from "../lib/read-dates.server";
import { statusWord } from "../lib/status-label";
import { isWatching } from "../lib/media";
import { STATUS_BUTTONS } from "../lib/work-page";
import { Bookmark } from "./Bookmark";
import { ReadDates } from "./ReadDates";
import { NoteField, SaveFeedback, type SaveResult } from "./NoteField";

type Entry = { status: LibraryStatus; rating: number | null; notes: string | null; priority: Priority | null; lastEpisode: number | null };

const CHIP = "rounded-full border px-3 py-1 text-sm transition-colors";
const CHIP_IDLE = "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800";
const CHIP_ON = "border-gray-800 bg-gray-800 font-semibold text-white dark:border-gray-100 dark:bg-gray-100 dark:text-gray-900";

/** Where, and when, something was given up on: whichever of the two is known. */
function StoppedAt({ episode, of, on }: { episode: number | null; of: number | null; on: string | null }) {
  const text = [episode ? `stopped at episode ${episode}${of ? ` of ${of}` : ""}` : null, on ? `last watched ${formatReadDate(on)}` : null].filter(Boolean).join(" · ");
  return text ? <p className="text-sm text-gray-600 dark:text-gray-300">{text[0].toUpperCase() + text.slice(1)}</p> : null;
}

/**
 * Your status, rating, note, and the priority of a book to read or the dates of one you have read, each saved on its own through its own fetcher, so a later save
 * of a field supersedes an earlier one. Every control is a real form, so it works without JS.
 * Render it with `key={workId}`: fetcher state must not carry over to another book.
 */
export function YourCopy({ entry, readings, readWithin, mediaType = "book", episodeCount = null, stoppedOn = null, clearable = false }: {
  entry: Entry | null; readings: Reading[]; readWithin: CollectedIn[]; mediaType?: string; episodeCount?: number | null;
  /** The last day it was watched, if it was given up on and that is known. */
  stoppedOn?: string | null;
  /** A season stays in its show without a status; anything else would be removed instead. */
  clearable?: boolean;
}) {
  const status = useFetcher<SaveResult>();
  const rating = useFetcher<SaveResult>();
  const priority = useFetcher<SaveResult>();
  const pendingPriority = priority.formData?.get("priority");
  const shownPriority = pendingPriority != null ? (pendingPriority === "" ? null : String(pendingPriority)) : entry?.priority ?? null;

  const clearing = status.formData?.get("intent") === "clear_status";
  const shownStatus = clearing ? null : (status.formData?.get("status") as LibraryStatus | null) ?? entry?.status ?? null;
  const pendingRating = rating.formData?.get("rating");
  const shownRating = pendingRating !== undefined && pendingRating !== null
    ? (pendingRating === "" ? null : Number(pendingRating))
    : entry?.rating ?? null;

  const buttons = shownStatus === "excluded"
    ? [...STATUS_BUTTONS, { status: "excluded" as const, label: "Excluded" }]
    : STATUS_BUTTONS;

  return (
    <div className="space-y-2">
      <status.Form method="post" className="flex flex-wrap items-center gap-1.5">
        <input type="hidden" name="intent" value="set_status" />
        {buttons.map((b) => (
          <button
            key={b.status} type="submit" name="status" value={b.status}
            aria-pressed={shownStatus === b.status}
            className={cn(CHIP, shownStatus === b.status ? CHIP_ON : CHIP_IDLE)}
          >
            {isWatching(mediaType) ? statusWord(b.status, mediaType, "title") : b.label}
          </button>
        ))}
        {clearable ? (
          <button type="submit" form="clear-status" aria-pressed={shownStatus === null} className={cn(CHIP, shownStatus === null ? CHIP_ON : CHIP_IDLE)}>
            {statusWord(null, mediaType, "title")}
          </button>
        ) : null}
        <SaveFeedback fetcher={status} />
      </status.Form>
      {clearable ? <status.Form id="clear-status" method="post" hidden><input type="hidden" name="intent" value="clear_status" /></status.Form> : null}

      {entry ? (
        <>
          {mediaType === "tv" && shownStatus === "in_progress" ? <Bookmark last={entry.lastEpisode} of={episodeCount} /> : null}
          {isWatching(mediaType) && shownStatus === "abandoned" ? <StoppedAt episode={mediaType === "tv" ? entry.lastEpisode : null} of={episodeCount} on={stoppedOn} /> : null}
          {/* On a phone the date box lines up with this row, not with its date, so it stays on the screen. */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 max-md:relative">
            <rating.Form method="post" className="flex items-center gap-2">
              <input type="hidden" name="intent" value="set_rating" />
              <span className="flex text-lg leading-none">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n} type="submit" name="rating" value={shownRating === n ? "" : String(n)}
                    aria-label={`${n} star${n === 1 ? "" : "s"}`} aria-pressed={shownRating === n}
                    className={cn("px-0.5", shownRating !== null && n <= shownRating ? "text-amber-500" : "text-gray-300 hover:text-amber-400 dark:text-gray-600")}
                  >
                    ★
                  </button>
                ))}
              </span>
              <SaveFeedback fetcher={rating} />
            </rating.Form>
            {shownStatus === "want_to_read" ? (
              <priority.Form method="post" aria-label="Priority" className="flex flex-wrap items-center gap-1.5">
                <input type="hidden" name="intent" value="set_priority" />
                <span className="text-xs text-gray-500 dark:text-gray-400">Up next</span>
                {[{ value: "", label: "Normal" }, ...PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))].map((b) => {
                  const on = (shownPriority ?? "") === b.value;
                  return (
                    <button
                      key={b.value} type="submit" name="priority" value={b.value} aria-pressed={on}
                      className={cn(CHIP, "px-2.5 py-0.5 text-xs", on ? CHIP_ON : CHIP_IDLE)}
                    >
                      {b.label}
                    </button>
                  );
                })}
                <SaveFeedback fetcher={priority} />
              </priority.Form>
            ) : null}
            {shownStatus === "read" ? <ReadDates readings={readings} within={readWithin} watched={isWatching(mediaType)} /> : null}
          </div>

          <NoteField notes={entry.notes} />
        </>
      ) : (
        <p className="text-sm text-gray-500 dark:text-gray-400">Choose a status to add a rating or note.</p>
      )}
    </div>
  );
}
