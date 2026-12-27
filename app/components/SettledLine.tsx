import { Link, useFetcher } from "react-router";
import { cn } from "../lib/cn";
import { undoIdOf, type Settled } from "../lib/settled";
import { useShell } from "../lib/use-settled";
import type { action as undoAction } from "../routes/_app.undo";

const LINK = "font-medium underline underline-offset-2 hover:text-orange-700 dark:hover:text-orange-400";

/** Says what became of a row, in its place: where it is now, and Undo while that is possible. */
export function SettledLine({ settled, to, columns, className }: {
  settled: Settled<unknown>;
  to?: string;
  /** Set in a table: how many columns to span. */
  columns?: number;
  className?: string;
}) {
  const undo = useFetcher<typeof undoAction>();
  const id = undoIdOf(settled, useShell()?.undo.recent ?? []);
  const error = undo.data && "error" in undo.data ? undo.data.error : null;
  const line = (
    // In a table it holds to the left edge, so it reads whole on a phone however far the table is scrolled across.
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-500 dark:text-gray-400", columns && "sticky left-4 w-fit max-w-[calc(100vw-4rem)]")}>
      <span role="status">{settled.text}</span>
      {to ? <Link to={to} className={LINK}>Open</Link> : null}
      {id !== null ? (
        <undo.Form method="post" action="/undo">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="stay" value="1" />
          <button type="submit" className={LINK} disabled={undo.state !== "idle"} aria-label={`Undo: ${settled.text}`}>Undo</button>
        </undo.Form>
      ) : null}
      {error ? <span role="alert" className="text-red-700 dark:text-red-400">{error}</span> : null}
    </div>
  );
  return columns
    ? <tr data-settled><td colSpan={columns} className={cn("px-4 py-3", className)}>{line}</td></tr>
    : <li data-settled className={cn("py-2", className)}>{line}</li>;
}
