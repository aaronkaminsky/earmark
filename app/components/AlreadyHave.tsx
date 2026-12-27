import { useEffect } from "react";
import { Form, useFetcher } from "react-router";
import type { loader } from "../routes/releases.owned";
import { Button } from "./Button";
import { Input } from "./Input";

/** Under a find's row: the books of yours it could be, likeliest first, and a search for any other. */
export function AlreadyHave({ id, releaseId, title, onChoose }: {
  id: string; releaseId: number; title: string;
  /** Told the chosen book's title as it is sent. */
  onChoose: (owned: string) => void;
}) {
  const { load, data, state, Form: SearchForm } = useFetcher<typeof loader>();
  useEffect(() => { load(`/releases/owned?release=${releaseId}`); }, [load, releaseId]);
  return (
    <div id={id} role="group" aria-label={`Which of your books is ${title}?`} className="basis-full space-y-2 border-t border-gray-100 pt-3 dark:border-gray-800">
      <p className="text-xs text-gray-500 dark:text-gray-400">Which of your books is this? It keeps its title, status and notes.</p>
      <SearchForm method="get" action="/releases/owned" className="flex flex-wrap gap-2">
        <input type="hidden" name="release" value={releaseId} />
        <Input name="q" aria-label="Search your books" placeholder="Search your books" className="min-w-40 flex-1" />
        <Button type="submit" variant="secondary" size="sm">Search</Button>
      </SearchForm>
      {!data ? (
        <p role="status" className="text-xs text-gray-500 dark:text-gray-400">{state === "idle" ? "" : "Looking…"}</p>
      ) : data.books.length === 0 ? (
        <p role="status" className="text-xs text-gray-500 dark:text-gray-400">
          {data.q ? "None of your books match. Try fewer words." : "No books of yours by this author or in this series. Search for it instead."}
        </p>
      ) : (
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {data.books.map((b) => (
            <li key={b.workId} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{b.title}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">{[b.authors.join(", "), b.seriesName].filter(Boolean).join(" · ")}</p>
              </div>
              <Form method="post" preventScrollReset onSubmit={() => onChoose(b.title)}>
                <input type="hidden" name="releaseId" value={releaseId} />
                <input type="hidden" name="workId" value={b.workId} />
                <Button type="submit" name="intent" value="already_have" variant="secondary" size="sm" aria-label={`It's ${b.title}`}>This one</Button>
              </Form>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
