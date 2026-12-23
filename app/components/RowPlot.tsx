import { useState } from "react";
import type { PlotFields } from "../lib/backlist";
import { cn } from "../lib/cn";

/** About two lines at the width a row gives it on a computer. */
const LONG = 160;
const MAX_TAGS = 3;

/** A row's plot, cut to two lines, and its first tags. Nothing when there is no plot. */
export function RowPlot({ title, plot, plotTags, plotChecked, looking }: PlotFields & { title: string; looking: boolean }) {
  const [open, setOpen] = useState(false);
  if (!plot) return looking && !plotChecked ? <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Looking up the plot…</p> : null;
  const long = plot.length > LONG || plot.includes("\n");
  return (
    <div className="mt-1 max-w-prose text-xs">
      <p className={cn("leading-relaxed text-gray-600 dark:text-gray-300", open ? "whitespace-pre-line" : "line-clamp-2")}>{plot}</p>
      {long ? (
        <button
          type="button" aria-expanded={open} aria-label={`${open ? "Less" : "More"} about ${title}`} onClick={() => setOpen(!open)}
          className="mr-2 underline hover:text-orange-700 dark:hover:text-orange-400"
        >
          {open ? "less" : "more"}
        </button>
      ) : null}
      {plotTags.length ? <span className="text-gray-500 dark:text-gray-400">{plotTags.slice(0, MAX_TAGS).join(" · ")}</span> : null}
    </div>
  );
}
