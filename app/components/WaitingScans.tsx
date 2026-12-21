import { Link } from "react-router";
import type { WaitingScan } from "../lib/scan.server";
import { formatWhen } from "../lib/when";

/** Photo scans with books still waiting for a decision, each linking back to its review page. */
export function WaitingScans({ scans }: { scans: WaitingScan[] }) {
  return (
    <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
      {scans.map((s) => {
        const when = formatWhen(s.createdAt);
        return (
        <li key={s.batchId} className="py-2">
          <Link to={`/scan/${s.batchId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">
            <time dateTime={when.iso} title={when.full} suppressHydrationWarning>{when.short}</time>
          </Link>
          <span className="ml-2 text-gray-500 dark:text-gray-400">
            {s.titles.join(" · ")}
            {s.open > s.titles.length ? ` · +${s.open - s.titles.length} more` : ""}
          </span>
        </li>
        );
      })}
    </ul>
  );
}
