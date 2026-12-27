import { Fragment } from "react";
import { titleDiff } from "../lib/title-diff";

/** A title with the words that set it apart from near-identical ones standing out. */
export function TitleDiff({ title, others }: { title: string; others: string[] }) {
  return titleDiff(title, others).map((p, i) => (p.differs
    ? <mark key={i} className="rounded-sm bg-amber-200 font-semibold text-inherit dark:bg-amber-800">{p.text}</mark>
    : <Fragment key={i}>{p.text}</Fragment>));
}
