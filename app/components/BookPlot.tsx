import { useState } from "react";
import { cn } from "../lib/cn";
import { HEADING, TEXT_BUTTON } from "../lib/ui";
import { useRefreshWhile } from "../lib/use-refresh-while";

/** About six lines at the width the page gives it. */
const LONG = 480;

/** The tagline, plot and tags. `looking` means a lookup is running, so the page checks back until it is done. */
export function BookPlot({ headline, plot, tags, looking }: { headline: string | null; plot: string | null; tags: string[]; looking: boolean }) {
  const [open, setOpen] = useState(false);
  useRefreshWhile(looking);
  const long = !!plot && (plot.length > LONG || plot.split("\n").length > 6);
  return (
    <section aria-labelledby="plot-heading" className="max-w-[590px] space-y-2 text-[15px]">
      <h2 id="plot-heading" className={HEADING}>Plot</h2>
      {headline ? <p className="font-medium text-gray-900 dark:text-gray-100">{headline}</p> : null}
      {plot ? (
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
