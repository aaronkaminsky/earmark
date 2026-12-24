import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import type { Fields } from "../lib/book-edits";

/** `undo` posts back what a save changed beyond the field itself. */
export type SaveResult = { ok: true; undo?: Fields } | { error: string };

/** "Saved" or the error, once a fetcher's save has come back. */
export function SaveFeedback({ fetcher }: { fetcher: { state: string; data?: SaveResult } }) {
  if (fetcher.state !== "idle" || !fetcher.data) return null;
  if ("error" in fetcher.data) {
    return <span role="alert" className="text-xs text-red-700 dark:text-red-400">{fetcher.data.error}</span>;
  }
  return <span role="status" className="text-xs text-green-700 dark:text-green-400">Saved</span>;
}

/**
 * A note shown as text; clicking it (or "Add a note…") opens a box that saves on blur, only when
 * changed, through its own fetcher posting set_notes to `action` (default: the current route).
 * Without JS the box has a Save button. After a save the last sent text stands in for `notes`,
 * so a page whose loader no longer returns this book still shows what was saved.
 */
export function NoteField({ notes, action }: { notes: string | null; action?: string }) {
  const fetcher = useFetcher<SaveResult>();
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const box = useRef<HTMLDetailsElement>(null);
  const lastSent = useRef<string | null>(null);

  const saved = fetcher.data && "ok" in fetcher.data ? lastSent.current : notes;
  const shown = fetcher.formData ? String(fetcher.formData.get("notes") ?? "").trim() || null : saved;

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data && "ok" in fetcher.data && box.current) box.current.open = false;
  }, [fetcher.state, fetcher.data]);

  return (
    <>
      <details ref={box} open={fetcher.state === "idle" && fetcher.data && "error" in fetcher.data ? true : undefined}>
        <summary className="cursor-pointer list-none whitespace-pre-wrap rounded-md border border-dashed border-transparent px-2 py-1 -mx-2 text-sm hover:border-gray-300 dark:hover:border-gray-700 [&::-webkit-details-marker]:hidden">
          {shown ?? <span className="text-gray-500 dark:text-gray-400">Add a note…</span>}
        </summary>
        <fetcher.Form method="post" action={action} className="mt-1 space-y-1">
          <input type="hidden" name="intent" value="set_notes" />
          <textarea
            name="notes" defaultValue={notes ?? ""} rows={3} aria-label="Note"
            className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30 dark:border-gray-700 dark:bg-gray-900"
            onBlur={(e) => {
              const value = e.currentTarget.value.trim();
              if (value === (saved ?? "").trim()) {
                if (box.current) box.current.open = false;
                return;
              }
              lastSent.current = value || null;
              fetcher.submit(e.currentTarget.form);
            }}
          />
          <div className="flex items-center gap-2">
            {hydrated ? null : (
              <button type="submit" className="rounded-lg border border-gray-200 px-3 py-1 text-sm dark:border-gray-700">Save note</button>
            )}
          </div>
        </fetcher.Form>
      </details>
      <SaveFeedback fetcher={fetcher} />
    </>
  );
}
