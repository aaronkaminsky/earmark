import { useState } from "react";
import { cn } from "../lib/cn";
import { HEADING, TEXT_BUTTON } from "../lib/ui";
import { FIELD, TextField } from "./EditFields";
import { useRefreshWhile } from "../lib/use-refresh-while";

export type PlotSource = "user" | "hardcover" | "openlibrary" | "googlebooks";
const SOURCE_LABEL = { hardcover: "Hardcover", openlibrary: "Open Library", googlebooks: "Google Books" } as const;

/** About six lines at the width the page gives it. */
const LONG = 480;

/** The tagline, plot and tags. With `edit` the plot is a box that saves itself. `looking` means a lookup is running, so the page checks back until it is done. */
export function BookPlot({ headline, plot, tags, looking, edit }: {
  headline: string | null; plot: string | null; tags: string[]; looking: boolean; edit?: { source: PlotSource | null; wanted: boolean };
}) {
  const [open, setOpen] = useState(false);
  useRefreshWhile(looking);
  const long = !!plot && (plot.length > LONG || plot.split("\n").length > 6);
  return (
    <section aria-labelledby="plot-heading" className="max-w-[590px] space-y-2 text-[15px]">
      <h2 id="plot-heading" className={HEADING}>Plot</h2>
      {headline ? <p className="font-medium text-gray-900 dark:text-gray-100">{headline}</p> : null}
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
      {tags.length ? <p className="text-sm text-gray-500 dark:text-gray-400">{tags.join(" · ")}</p> : null}
    </section>
  );
}
