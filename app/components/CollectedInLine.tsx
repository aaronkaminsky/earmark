import { Link } from "react-router";
import type { CollectedIn } from "../lib/collected-in";
import { STATUS_LABEL } from "../lib/merge-entries";

/** "Collected in Side Jobs · Read": the collections that hold a book, and what the user did with each. */
export function CollectedInLine({ collections }: { collections: CollectedIn[] }) {
  if (!collections.length) return null;
  return (
    <span className="block text-xs text-gray-500 dark:text-gray-400">
      Collected in {collections.map((c, i) => (
        <span key={c.workId}>
          {i > 0 ? ", " : ""}
          <Link to={`/works/${c.workId}`} className="font-medium text-gray-700 hover:text-orange-700 dark:text-gray-300 dark:hover:text-orange-400">{c.title}</Link>
          {c.status ? ` · ${STATUS_LABEL[c.status]}` : ""}
        </span>
      ))}
    </span>
  );
}
