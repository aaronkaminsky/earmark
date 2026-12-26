import { ExternalLink as ExternalIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { HEADING, TEXT_BUTTON } from "../lib/ui";
import type { ExternalLink } from "../lib/work-page";

export type Fact = { label: string; value: ReactNode };

/** The first ISBN, with the rest behind a count. */
export function IsbnList({ isbns }: { isbns: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {(open ? isbns : isbns.slice(0, 1)).map((i) => <span key={i} className="block">{i}</span>)}
      {isbns.length > 1 ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(TEXT_BUTTON, "text-xs")}>
          {open ? "Show fewer" : `${isbns.length - 1} more`}
        </button>
      ) : null}
    </>
  );
}

/** What is known about the book, in the margin on a wide screen and under everything else on a phone. */
export function BookFacts({ facts, links, noun, className }: { facts: Fact[]; noun: string; links: ExternalLink[]; className?: string }) {
  return (
    <section aria-labelledby="facts-heading" className={cn("text-sm", className)}>
      <h2 id="facts-heading" className={cn(HEADING, "md:sr-only")}>About this {noun}</h2>
      <dl className="grid grid-cols-2 gap-x-5 gap-y-3 md:grid-cols-1">
        {facts.map((f) => (
          <div key={f.label} className="min-w-0 break-words">
            <dt className="text-xs text-gray-500 dark:text-gray-400">{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-gray-200 pt-3 md:flex-col dark:border-gray-800">
        {links.map((l) => (
          <a key={l.label} href={l.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-gray-600 hover:text-orange-700 dark:text-gray-400 dark:hover:text-orange-400">
            <ExternalIcon className="h-3.5 w-3.5" aria-hidden="true" />{l.label}
          </a>
        ))}
      </p>
    </section>
  );
}
