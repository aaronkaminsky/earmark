import { Form } from "react-router";
import { useSelection } from "../lib/use-selection";
import type { SeriesPageData } from "../routes/_app.series_.$id";
import { Badge } from "./Badge";
import { Button } from "./Button";

/** Books found by the series' authors, or seasons and films by TMDB, waiting to be added or dismissed. */
export function SeriesCandidates({ page: p }: { page: Pick<SeriesPageData, "candidates" | "addAuthor" | "mergeQ" | "watching"> }) {
  const picked = useSelection(p.candidates.map((c) => c.id));
  if (!p.candidates.length) return null;
  return (
    <section className="mb-6">
      <h2 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
        {p.watching ? "New seasons and films" : "Possible missing books"}
      </h2>
      <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
        {p.watching ? "Found at TMDB. Add what you want to watch, and dismiss the rest so they stop coming back." : `Found by searching this series' authors. Books by the same author often aren't part of
        the series — tick only the ones that belong, and dismiss the rest so they stop coming back.`}
      </p>
      <Form method="post">
        {p.addAuthor ? <input type="hidden" name="addAuthor" value={p.addAuthor} /> : null}
        {p.mergeQ ? <input type="hidden" name="mergeQ" value={p.mergeQ} /> : null}
        <label className="mb-2 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
          <input
            type="checkbox"
            className="h-4 w-4 accent-orange-600"
            ref={(el) => { if (el) el.indeterminate = picked.some; }}
            checked={picked.all}
            onChange={picked.toggleAll}
          />
          Select all candidates
        </label>
        <ul className="space-y-2 text-sm">
          {p.candidates.map((c) => (
            <li key={c.id}>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox" name="releaseId" value={c.id}
                  className="h-4 w-4 accent-orange-600"
                  checked={picked.selected.has(c.id)}
                  onChange={() => picked.toggle(c.id)}
                  aria-label={`Select ${c.title}`}
                />
                <span>
                  {c.publicationDate ? `${c.publicationDate} · ` : ""}{c.title}{" "}
                  <span className="text-gray-500 dark:text-gray-400">[{p.watching ? "TMDB" : c.provider}]</span>
                  {c.language && c.language !== "en" ? (
                    <Badge tone="dismissed">{c.language}</Badge>
                  ) : null}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="submit" name="intent" value="add_candidates" variant="secondary" size="sm">
            {`Add ${picked.count ? `${picked.count} ` : ""}selected ${p.watching ? "as want to watch" : "to this series"}`}
          </Button>
          <Button type="submit" name="intent" value="dismiss_candidates" variant="secondary" size="sm">
            {picked.count ? `Dismiss ${picked.count} selected` : "Dismiss selected"}
          </Button>
        </div>
      </Form>
    </section>
  );
}
