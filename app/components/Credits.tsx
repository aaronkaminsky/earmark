import { useState } from "react";
import { Link } from "react-router";
import { cn } from "../lib/cn";
import { TEXT_BUTTON } from "../lib/ui";
import type { CreditGroup } from "../lib/work-page";

/** Up to this many names all show. A longer list shows one fewer, then a count: never "1 other". */
const SHOWN = 5;

/** "by A & B · edited by C". A long list folds to its first names. */
export function Credits({ groups }: { groups: CreditGroup[] }) {
  const [open, setOpen] = useState(false);
  const total = groups.reduce((n, g) => n + g.creators.length, 0);
  if (!total) return null;
  const long = total > SHOWN;
  let left = long && !open ? SHOWN - 1 : total;
  const shown = groups.flatMap((g) => {
    const creators = g.creators.slice(0, left);
    left -= creators.length;
    return creators.length ? [{ ...g, creators, cut: creators.length < g.creators.length }] : [];
  });
  return (
    <p data-credits className="text-gray-600 dark:text-gray-400">
      {shown.map((g, i) => (
        <span key={g.role}>
          {i > 0 ? " · " : ""}{g.phrase}{" "}
          {g.creators.map((c, j) => (
            <span key={c.id}>
              {j === 0 ? "" : j === g.creators.length - 1 && !g.cut ? " & " : ", "}
              <Link to={`/creators/${c.id}`} className="font-medium text-gray-900 hover:text-orange-700 dark:text-gray-100 dark:hover:text-orange-400">{c.name}</Link>
            </span>
          ))}
        </span>
      ))}
      {long ? (
        <>
          {open ? " " : " and "}
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(TEXT_BUTTON, open && "text-xs")}>
            {open ? "Show fewer" : `${total - SHOWN + 1} others`}
          </button>
        </>
      ) : null}
    </p>
  );
}
