import { useState } from "react";
import { Form, Link, useNavigation } from "react-router";
import { optionLabel, type SeriesSuggestion } from "../lib/series-suggestions";
import { Button } from "./Button";
import { Card } from "./Card";
import { Select } from "./Select";

const books = (n: number) => `${n} ${n === 1 ? "book" : "books"}`;

/** Offers a series, looked up on Hardcover, for the creator's books that are in none. */
export function SeriesSuggestions({ unplaced, asked, error, rows }: {
  unplaced: number; asked: boolean; error: string | null; rows: SeriesSuggestion[];
}) {
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const looking = useNavigation().location?.search.includes("suggest=1") ?? false;
  if (!unplaced) return null;
  const ticked = rows.filter((r) => picked.has(r.workId)).length;
  const all = rows.length > 0 && ticked === rows.length;
  const toggle = (id: number) => setPicked((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const none = unplaced - rows.length;

  return (
    <Card className="mb-6">
      <section aria-label="Series suggestions">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
            Not in a series <span className="font-normal text-gray-500 dark:text-gray-400">({unplaced})</span>
          </h2>
          {asked && !error ? null : (
            <Form method="get" preventScrollReset>
              <input type="hidden" name="suggest" value="1" />
              <Button type="submit" variant="secondary" size="sm" disabled={looking}>
                {looking ? "Looking up…" : error ? "Try again" : "Look up their series"}
              </Button>
            </Form>
          )}
        </div>
        {error ? <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">{error}</p> : null}
        {rows.length ? (
          <Form method="post" preventScrollReset className="mt-3">
            <input type="hidden" name="intent" value="link_suggested" />
            <label className="mb-1 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
              <input
                type="checkbox" className="h-4 w-4 accent-orange-600"
                ref={(el) => { if (el) el.indeterminate = ticked > 0 && !all; }}
                checked={all} onChange={() => setPicked(all ? new Set() : new Set(rows.map((r) => r.workId)))}
              />
              Select all {rows.length} suggestions
            </label>
            <ul className="space-y-1">
              {rows.map((r) => (
                <li key={r.workId} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1 text-sm">
                  <input
                    type="checkbox" name="workId" value={r.workId} aria-label={`Select ${r.title}`} className="h-4 w-4 accent-orange-600"
                    checked={picked.has(r.workId)} onChange={() => toggle(r.workId)}
                  />
                  <Link to={`/works/${r.workId}`} className="min-w-0 flex-1 basis-40 hover:text-orange-600 dark:hover:text-orange-400">{r.title}</Link>
                  {r.options.length > 1 ? (
                    <Select name={`series-${r.workId}`} aria-label={`Series for ${r.title}`} className="max-w-full">
                      {r.options.map((o) => <option key={o.id} value={o.id}>{optionLabel(o)}</option>)}
                    </Select>
                  ) : (
                    <>
                      <input type="hidden" name={`series-${r.workId}`} value={r.options[0].id} />
                      <span className="text-gray-500 dark:text-gray-400">{optionLabel(r.options[0])}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
            <Button type="submit" size="sm" className="mt-3" disabled={!ticked}>
              {ticked ? `Add ${ticked} selected to their series` : "Add selected to their series"}
            </Button>
          </Form>
        ) : null}
        {asked && !error && none ? (
          <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
            Hardcover lists no series for the {rows.length ? `other ${none}` : `${books(none)} left`}.
          </p>
        ) : null}
      </section>
    </Card>
  );
}
