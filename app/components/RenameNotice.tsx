import type { ReactNode } from "react";
import { Link } from "react-router";

/** Why a rename was refused, what was typed, and who already has the name. */
export type RenameProblem = { error: string; name: string; taken?: { id: number; name: string } };

/** Shown by the rename box. `children` is the way to merge into the one that has the name. */
export function RenameNotice({ problem, takenHref, children }: { problem: RenameProblem; takenHref?: string; children?: ReactNode }) {
  return (
    <div role="alert" className="flex w-full flex-wrap items-center gap-2 text-sm">
      <p className="text-red-700 dark:text-red-400">{problem.error}</p>
      {problem.taken && takenHref ? (
        <>
          <Link to={takenHref} className="underline hover:text-orange-600 dark:hover:text-orange-400">Open {problem.taken.name}</Link>
          {children}
        </>
      ) : null}
    </div>
  );
}
