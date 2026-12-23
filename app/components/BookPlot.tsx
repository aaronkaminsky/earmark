import { useEffect, useState } from "react";
import { useRevalidator } from "react-router";
import { cn } from "../lib/cn";
import { GAP } from "../lib/ui";

const REFRESH_MS = 2000;
/** About six lines at the width the page gives it. */
const LONG = 480;

/** The tagline, plot and tags. `looking` means a lookup is running, so the page checks back until it is done. */
export function BookPlot({ headline, plot, tags, looking }: { headline: string | null; plot: string | null; tags: string[]; looking: boolean }) {
  const [open, setOpen] = useState(false);
  const { revalidate } = useRevalidator();
  useEffect(() => {
    if (!looking) return;
    const t = setInterval(() => void revalidate(), REFRESH_MS);
    return () => clearInterval(t);
  }, [looking, revalidate]);
  const long = !!plot && (plot.length > LONG || plot.split("\n").length > 6);
  return (
    <section aria-label="About this book" className="mb-5 max-w-prose space-y-2 text-sm">
      {headline ? <p className="font-medium text-gray-900 dark:text-gray-100">{headline}</p> : null}
      {plot ? (
        <div>
          <p className={cn("whitespace-pre-line leading-relaxed text-gray-700 dark:text-gray-300", long && !open && "line-clamp-6")}>{plot}</p>
          {long ? (
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-1 underline hover:text-orange-700 dark:hover:text-orange-400">
              {open ? "Show less" : "Show more"}
            </button>
          ) : null}
        </div>
      ) : looking ? <p className="text-gray-500 dark:text-gray-400">Looking up the plot…</p> : <span className={GAP}>No plot yet</span>}
      {tags.length ? <p className="text-gray-500 dark:text-gray-400">{tags.join(" · ")}</p> : null}
    </section>
  );
}
