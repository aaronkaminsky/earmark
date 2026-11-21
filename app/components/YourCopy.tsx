import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import { cn } from "../lib/cn";
import type { LibraryStatus } from "../lib/import.server";
import { STATUS_BUTTONS } from "../lib/work-page";

type Entry = { status: LibraryStatus; rating: number | null; notes: string | null };
type Result = { ok: true } | { error: string };

const CHIP = "rounded-full border px-3 py-1 text-sm transition-colors";
const CHIP_IDLE = "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800";
const CHIP_ON = "border-gray-800 bg-gray-800 font-semibold text-white dark:border-gray-100 dark:bg-gray-100 dark:text-gray-900";

function Feedback({ fetcher }: { fetcher: { state: string; data?: Result } }) {
  if (fetcher.state !== "idle" || !fetcher.data) return null;
  if ("error" in fetcher.data) {
    return <span role="alert" className="text-xs text-red-700 dark:text-red-400">{fetcher.data.error}</span>;
  }
  return <span role="status" className="text-xs text-green-700 dark:text-green-400">Saved</span>;
}

/**
 * Your status, rating and note, each saved on its own through its own fetcher, so a later save
 * of a field supersedes an earlier one. Every control is a real form, so it works without JS.
 * Render it with `key={workId}`: fetcher state must not carry over to another book.
 */
export function YourCopy({ entry }: { entry: Entry | null }) {
  const status = useFetcher<Result>();
  const rating = useFetcher<Result>();
  const notes = useFetcher<Result>();
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const noteBox = useRef<HTMLDetailsElement>(null);

  const shownStatus = (status.formData?.get("status") as LibraryStatus | null) ?? entry?.status ?? null;
  const pendingRating = rating.formData?.get("rating");
  const shownRating = pendingRating !== undefined && pendingRating !== null
    ? (pendingRating === "" ? null : Number(pendingRating))
    : entry?.rating ?? null;
  const shownNotes = notes.formData ? String(notes.formData.get("notes") ?? "").trim() || null : entry?.notes ?? null;

  const buttons = shownStatus === "excluded"
    ? [...STATUS_BUTTONS, { status: "excluded" as const, label: "Excluded" }]
    : STATUS_BUTTONS;

  useEffect(() => {
    if (notes.state === "idle" && notes.data && "ok" in notes.data && noteBox.current) noteBox.current.open = false;
  }, [notes.state, notes.data]);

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
            {b.label}
          </button>
        ))}
        <Feedback fetcher={status} />
      </status.Form>

      {entry ? (
        <>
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
            <Feedback fetcher={rating} />
          </rating.Form>

          <details ref={noteBox} open={notes.state === "idle" && notes.data && "error" in notes.data ? true : undefined}>
            <summary className="cursor-pointer list-none whitespace-pre-wrap rounded-md border border-dashed border-transparent px-2 py-1 -mx-2 text-sm hover:border-gray-300 dark:hover:border-gray-700 [&::-webkit-details-marker]:hidden">
              {shownNotes ?? <span className="text-gray-500 dark:text-gray-400">Add a note…</span>}
            </summary>
            <notes.Form method="post" className="mt-1 space-y-1">
              <input type="hidden" name="intent" value="set_notes" />
              <textarea
                name="notes" defaultValue={entry.notes ?? ""} rows={3} aria-label="Note"
                className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30 dark:border-gray-700 dark:bg-gray-900"
                onBlur={(e) => {
                  const value = e.currentTarget.value.trim();
                  if (value === (entry.notes ?? "").trim()) {
                    if (noteBox.current) noteBox.current.open = false;
                    return;
                  }
                  notes.submit(e.currentTarget.form);
                }}
              />
              <div className="flex items-center gap-2">
                {hydrated ? null : (
                  <button type="submit" className="rounded-lg border border-gray-200 px-3 py-1 text-sm dark:border-gray-700">Save note</button>
                )}
              </div>
            </notes.Form>
          </details>
          <Feedback fetcher={notes} />
        </>
      ) : (
        <p className="text-sm text-gray-500 dark:text-gray-400">Choose a status to add a rating or note.</p>
      )}
    </div>
  );
}
