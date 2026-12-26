import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import type { EditResult } from "../lib/book-edits";
import { cn } from "../lib/cn";
import { HEADING, TEXT_BUTTON } from "../lib/ui";
import { FIELD, FieldError, Hidden, RemoveButton, TextField } from "./EditFields";
import { useRefreshWhile } from "../lib/use-refresh-while";

export type PlotSource = "user" | "hardcover" | "openlibrary" | "googlebooks" | "tmdb";
const SOURCE_LABEL = { hardcover: "Hardcover", openlibrary: "Open Library", googlebooks: "Google Books", tmdb: "TMDB" } as const;

/** About six lines at the width the page gives it. */
const LONG = 480;

function EditTags({ tags }: { tags: string[] }) {
  const fetcher = useFetcher<EditResult>();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { if (fetcher.data && "ok" in fetcher.data) form.current?.reset(); }, [fetcher.data]);
  return (
    <ul aria-label="Tags" className="flex flex-wrap items-center gap-1.5 text-sm text-gray-600 dark:text-gray-300">
      {tags.map((t) => (
        <li key={t} className="inline-flex items-center gap-0.5 rounded-lg border border-gray-200 bg-white py-0.5 pl-2.5 pr-1 dark:border-gray-700 dark:bg-gray-900">
          {t}<RemoveButton label={`Remove tag ${t}`} fields={{ intent: "remove_tag", tag: t }} />
        </li>
      ))}
      <li>
        <fetcher.Form ref={form} method="post" className="group flex flex-wrap items-center gap-1.5">
          <Hidden fields={{ intent: "add_tag" }} />
          <input
            id="field-tags" name="tag" aria-label="Add a tag" placeholder="+ Add a tag" required autoComplete="off"
            className="w-32 rounded-lg border border-dashed border-gray-300 bg-transparent px-2.5 py-0.5 placeholder:text-gray-500 hover:border-gray-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30 dark:border-gray-700 dark:placeholder:text-gray-400"
          />
          <button type="submit" className="hidden rounded-lg border border-gray-300 bg-white px-2 py-0.5 text-xs font-medium group-focus-within:block dark:border-gray-700 dark:bg-gray-900">Add</button>
          <FieldError result={fetcher.data} />
        </fetcher.Form>
      </li>
    </ul>
  );
}

/** The tagline, plot and tags. With `edit` each saves itself. `looking` means a lookup is running, so the page checks back until it is done. */
export function BookPlot({ headline, plot, tags, looking, edit }: {
  headline: string | null; plot: string | null; tags: string[]; looking: boolean; edit?: { source: PlotSource | null; wanted: boolean; own: boolean };
}) {
  const [open, setOpen] = useState(false);
  useRefreshWhile(looking);
  const long = !!plot && (plot.length > LONG || plot.split("\n").length > 6);
  return (
    <section aria-labelledby="plot-heading" className="max-w-[590px] space-y-2 text-[15px]">
      <h2 id="plot-heading" className={HEADING}>Plot</h2>
      {edit ? (
        <TextField
          id="field-tagline" name="tagline" label="Tagline" value={headline ?? ""} fields={{ intent: "set_tagline" }} wrap placeholder="Add a tagline"
          className={cn(FIELD, "block w-[calc(100%+1rem)] resize-none font-medium")}
        />
      ) : headline ? <p className="font-medium text-gray-900 dark:text-gray-100">{headline}</p> : null}
      {edit ? (
        <div>
          <TextField
            id="field-plot" name="plot" label="Plot" value={plot ?? ""} fields={{ intent: "set_plot" }} multiline gap={edit.wanted && !looking}
            placeholder={looking ? "Looking up the plot…" : "Add a plot"}
            className={cn(FIELD, "block w-[calc(100%+1rem)] resize-y whitespace-pre-line leading-relaxed text-gray-700 dark:text-gray-300")}
          />
          {edit.source ? (
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
              {edit.source === "user" ? "Your own text. Empty the box to look the plot up again." : `From ${SOURCE_LABEL[edit.source]}. If you change it, your version stays.`}
            </p>
          ) : null}
        </div>
      ) : plot ? (
        <div>
          <p className={cn("whitespace-pre-line leading-relaxed text-gray-700 dark:text-gray-300", long && !open && "line-clamp-6")}>{plot}</p>
          {long ? (
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn("mt-1 text-sm", TEXT_BUTTON)}>
              {open ? "Show less" : "Show more"}
            </button>
          ) : null}
        </div>
      ) : looking ? <p className="text-gray-500 dark:text-gray-400">Looking up the plot…</p> : <p className="text-gray-500 dark:text-gray-400">No plot yet.</p>}
      {edit ? (
        <>
          <EditTags tags={tags} />
          {edit.own ? <p className="text-xs text-gray-500 dark:text-gray-400">Your tagline, tags and page count stay as you set them. Empty one to have it looked up again.</p> : null}
        </>
      ) : tags.length ? <p className="text-sm text-gray-500 dark:text-gray-400">{tags.join(" · ")}</p> : null}
    </section>
  );
}
