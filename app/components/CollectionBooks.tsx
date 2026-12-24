import { Link } from "react-router";
import type { CollectionListing } from "../lib/collection-listing.server";

const LINK = "hover:text-orange-700 dark:hover:text-orange-400";

/** The books and stories a collection holds, with the way to change them. */
export function CollectionBooks({ workId, lists }: { workId: number; lists: CollectionListing[] }) {
  return lists.map((l) => (
    <section key={l.seriesId} className="mb-5 text-sm">
      <h2 className="mb-1.5 font-semibold text-gray-900 dark:text-gray-100">
        What&apos;s in it{lists.length > 1 ? ` (${l.seriesName})` : ""}
      </h2>
      {l.books.length ? (
        <ul className="space-y-1">
          {l.books.map((b) => (
            <li key={b.key} className="flex gap-2">
              <span className="w-9 shrink-0 text-right tabular-nums text-gray-500 dark:text-gray-400">{b.number != null ? `#${b.number}` : ""}</span>
              {b.workId != null ? <Link to={`/works/${b.workId}`} className={`min-w-0 ${LINK}`}>{b.title}</Link> : <span className="min-w-0">{b.title}</span>}
            </li>
          ))}
        </ul>
      ) : <p className="text-gray-500 dark:text-gray-400">Nothing listed yet.</p>}
      {l.editable ? (
        <p className="mt-1.5">
          <Link to={`/series/${l.seriesId}?contents=${workId}`} className="text-orange-600 hover:underline dark:text-orange-400">
            {l.books.length ? "Change what's in it" : "Choose what's in it"}
          </Link>
        </p>
      ) : null}
    </section>
  ));
}
