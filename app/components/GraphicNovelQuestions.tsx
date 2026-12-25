import { useState } from "react";
import { Link, useFetcher } from "react-router";
import type { GraphicNovelQuestion } from "../lib/graphic-novels.server";
import { TEXT_BUTTON } from "../lib/ui";
import { Button } from "./Button";

const LINK = "hover:text-orange-600 dark:hover:text-orange-400";
const GREY = "text-gray-500 dark:text-gray-400";
const BOX = "h-4 w-4 shrink-0 accent-orange-600";
const books = (n: number) => `${n} ${n === 1 ? "book" : "books"}`;

export type SortingResult = { sorted: "graphic_novel" | "book"; ids: number[] };

/** Books that may be graphic novels, the likely ones ticked. Each button settles its share, and the last answer can be undone. */
export function GraphicNovelQuestions({ questions }: { questions: GraphicNovelQuestion[] }) {
  const answer = useFetcher<SortingResult>();
  const undo = useFetcher();
  // Only what the user changed: a book that comes back after Undo is ticked as it was first.
  const [changed, setChanged] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [undone, setUndone] = useState<SortingResult | null>(null);
  const ticked = (q: GraphicNovelQuestion, id: number) => changed.get(id) ?? q.suggested;
  const set = (ids: number[], on: boolean) => setChanged((was) => new Map([...was, ...ids.map((id) => [id, on] as const)]));
  const all = questions.flatMap((q) => q.books.map((b) => ({ id: b.id, on: ticked(q, b.id) })));
  const [yes, no] = [all.filter((b) => b.on), all.filter((b) => !b.on)];
  const busy = answer.state !== "idle" || undo.state !== "idle";
  const send = (sorted: SortingResult["sorted"], ids: { id: number }[]) =>
    answer.submit({ intent: "sort_books", as: sorted, ids: ids.map((b) => b.id).join(",") }, { method: "post" });
  const last = answer.state === "idle" && answer.data && answer.data !== undone && answer.data.ids.length ? answer.data : null;

  return (
    <div className="text-sm">
      {questions.length ? (
        <>
          <p className={`mb-3 ${GREY}`}>
            Your book sources call the ticked ones comics, or most of their series. They are sometimes wrong, so untick any that are not.
          </p>
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {questions.map((q) => q.seriesId === null ? (
              <li key={`b${q.books[0].id}`} className="flex items-center gap-3 py-2">
                <input type="checkbox" className={BOX} checked={ticked(q, q.books[0].id)} onChange={(e) => set([q.books[0].id], e.target.checked)} aria-label={q.books[0].title} />
                <BookName book={q.books[0]} />
              </li>
            ) : (
              <SeriesQuestion key={`s${q.seriesId}`} q={q} ticked={(id) => ticked(q, id)} set={set} />
            ))}
          </ul>
        </>
      ) : null}
      <div role="status" className={last ? "py-3" : ""}>
        {last ? (
          <>
            {last.sorted === "graphic_novel" ? `${books(last.ids.length)} marked as ${last.ids.length === 1 ? "a graphic novel" : "graphic novels"}.` : `${books(last.ids.length)} kept as ${last.ids.length === 1 ? "a book" : "books"}.`}{" "}
            <button
              type="button" className={TEXT_BUTTON}
              onClick={() => { setUndone(last); undo.submit({ intent: "undo_sort", as: last.sorted, ids: last.ids.join(",") }, { method: "post" }); }}
            >
              Undo
            </button>
          </>
        ) : null}
      </div>
      {questions.length ? (
        <div className="sticky bottom-14 flex flex-wrap gap-2 border-t border-gray-100 bg-white py-3 md:bottom-0 dark:border-gray-800 dark:bg-gray-900">
          {yes.length ? (
            <Button type="button" disabled={busy} onClick={() => send("graphic_novel", yes)}>
              Make {books(yes.length)} {yes.length === 1 ? "a graphic novel" : "graphic novels"}
            </Button>
          ) : null}
          {no.length ? (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => send("book", no)}>
              Keep the {yes.length ? "other " : ""}{no.length} as {no.length === 1 ? "a book" : "books"}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function BookName({ book }: { book: GraphicNovelQuestion["books"][number] }) {
  return (
    <span className="min-w-0">
      <Link to={`/works/${book.id}`} className={`font-medium ${LINK}`}>{book.title}</Link>
      {book.authors.length ? <span className={GREY}> {book.authors.slice(0, 2).join(", ")}{book.authors.length > 2 ? " and others" : ""}</span> : null}
    </span>
  );
}

function SeriesQuestion({ q, ticked, set }: { q: GraphicNovelQuestion; ticked: (id: number) => boolean; set: (ids: number[], on: boolean) => void }) {
  const on = q.books.filter((b) => ticked(b.id)).length;
  const every = on === q.books.length;
  return (
    <li className="flex items-start gap-3 py-2">
      <input
        type="checkbox" className={`mt-0.5 ${BOX}`} aria-label={`All of ${q.name}`} checked={every}
        ref={(el) => { if (el) el.indeterminate = on > 0 && !every; }}
        onChange={() => set(q.books.map((b) => b.id), !every)}
      />
      <details className="min-w-0 flex-1">
        <summary className="cursor-pointer">
          <span className="font-medium">{q.name}</span>{" "}
          <span className={GREY}>{on > 0 && !every ? `${on} of ${books(q.books.length)}` : books(q.books.length)}</span>
        </summary>
        <ul className="mt-2 space-y-2">
          {q.books.map((b) => (
            <li key={b.id} className="flex items-center gap-3">
              <input type="checkbox" className={BOX} checked={ticked(b.id)} onChange={(e) => set([b.id], e.target.checked)} aria-label={b.title} />
              <BookName book={b} />
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}
