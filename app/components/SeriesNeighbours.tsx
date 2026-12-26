import { Link } from "react-router";
import { nounFor } from "../lib/media";
import { statusWord } from "../lib/status-label";
import { formatReadDate } from "../lib/read-date";
import { HEADING } from "../lib/ui";
import type { Neighbour, NeighbourList } from "../lib/series-neighbours.server";

function statusText(r: Neighbour): string {
  if (!r.status) return "";
  if (r.status !== "read" || !r.readAt) return statusWord(r.status, r.mediaType, "title");
  return `${statusWord("read", r.mediaType, "title")}, ${formatReadDate(r.readAt.slice(0, 7))}`;
}

/** The books either side of this one in its series, and what the user did with each. */
export function SeriesNeighbours({ lists }: { lists: NeighbourList[] }) {
  return lists.map((l) => (
    <section key={l.seriesId} className="max-w-[590px] text-sm">
      <h2 className={HEADING}>
        In <Link to={`/series/${l.seriesId}`} className="hover:text-orange-700 dark:hover:text-orange-400">{l.name}</Link>
      </h2>
      <ul className="space-y-1">
        {l.rows.map((r) => (
          <li key={r.workId} className="flex gap-2">
            <span className="w-9 shrink-0 text-right tabular-nums text-gray-500 dark:text-gray-400">#{r.position}</span>
            <span className="min-w-0 flex-1">
              {r.current ? <span className="font-medium">{r.title}</span>
                : <Link to={`/works/${r.workId}`} className="hover:text-orange-700 dark:hover:text-orange-400">{r.title}</Link>}
            </span>
            <span className="shrink-0 text-xs leading-5 text-gray-500 dark:text-gray-400">{r.current ? `This ${nounFor(r.mediaType)}` : statusText(r)}</span>
          </li>
        ))}
      </ul>
    </section>
  ));
}
