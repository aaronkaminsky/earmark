import { Link } from "react-router";
import { STATUS_LABEL } from "../lib/merge-entries";
import type { Neighbour, NeighbourList } from "../lib/series-neighbours.server";

function statusText(r: Neighbour): string {
  if (!r.status) return "";
  if (r.status !== "read" || !r.readAt) return STATUS_LABEL[r.status];
  const month = new Date(`${r.readAt.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", timeZone: "UTC" });
  return `${STATUS_LABEL.read}, ${month}`;
}

/** The books either side of this one in its series, and what the user did with each. */
export function SeriesNeighbours({ lists }: { lists: NeighbourList[] }) {
  return lists.map((l) => (
    <section key={l.seriesId} className="mb-5 text-sm">
      <h2 className="mb-1.5 font-semibold text-gray-900 dark:text-gray-100">
        In <Link to={`/series/${l.seriesId}`} className="hover:text-orange-700 dark:hover:text-orange-400">{l.name}</Link>
      </h2>
      <ul className="space-y-1">
        {l.rows.map((r) => (
          <li key={r.workId} className="flex gap-2">
            <span className="w-9 shrink-0 text-right tabular-nums text-gray-500 dark:text-gray-400">#{r.position}</span>
            <span className="min-w-0">
              {r.current ? <span className="font-medium">{r.title}</span>
                : <Link to={`/works/${r.workId}`} className="hover:text-orange-700 dark:hover:text-orange-400">{r.title}</Link>}
              <span className="text-gray-500 dark:text-gray-400">
                {r.current ? " · This book" : statusText(r) ? ` · ${statusText(r)}` : ""}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  ));
}
