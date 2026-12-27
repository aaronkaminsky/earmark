import { useState } from "react";
import { Form } from "react-router";
import { otherAuthors, splitBacklist, type BacklistRow } from "../lib/backlist";
import { cn } from "../lib/cn";
import type { CollectedIn } from "../lib/collected-in";
import { LIBRARY_STATUSES } from "../lib/library-status";
import { statusWord } from "../lib/status-label";
import { useRefreshWhile } from "../lib/use-refresh-while";
import { Button } from "./Button";
import { Card } from "./Card";
import { CollectedInLine } from "./CollectedInLine";
import { Input } from "./Input";
import { LookUpLink } from "./LookUpLink";
import { RowPlot } from "./RowPlot";
import { Select } from "./Select";

const BULK_ID = "backlist-bulk";

/** A creator's books that aren't in the library yet, to add or dismiss one at a time or together. */
export function Backlist({ candidates, backlistQ, creatorName, looking, collectedIn }: {
  candidates: BacklistRow[]; backlistQ: string; creatorName: string; looking: boolean;
  /** By row id, the collections in the library that hold the book. */
  collectedIn: Record<number, CollectedIn[]>;
}) {
  useRefreshWhile(looking && candidates.some((c) => !c.plotChecked));
  // Only rows on screen count: one added, dismissed or filtered away drops out of the selection.
  const ids = candidates.map((c) => c.id);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const selected = new Set(ids.filter((id) => picked.has(id)));
  if (selected.size !== picked.size) setPicked(selected);
  const setMany = (rows: BacklistRow[], on: boolean) => setPicked((prev) => {
    const next = new Set(prev);
    for (const r of rows) if (on) next.add(r.id); else next.delete(r.id);
    return next;
  });
  const { own, shared } = splitBacklist(candidates, creatorName);
  const n = selected.size;

  const list = (rows: BacklistRow[], label: string) => {
    const on = rows.filter((r) => selected.has(r.id)).length;
    return (
      <>
        <label className="mb-1 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
          <input
            type="checkbox" className="h-4 w-4 accent-orange-600"
            ref={(el) => { if (el) el.indeterminate = on > 0 && on < rows.length; }}
            checked={on === rows.length}
            onChange={() => setMany(rows, on < rows.length)}
          />
          {label}
        </label>
        <ul className="space-y-1">
          {rows.map((r) => {
            const others = otherAuthors(r.authors, creatorName);
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-2 py-1 text-sm">
                <input
                  type="checkbox" name="releaseId" value={r.id} form={BULK_ID} aria-label={`Select ${r.title}`}
                  className={cn("h-4 w-4 accent-orange-600", r.plot && "mt-0.5 self-start")}
                  checked={selected.has(r.id)} onChange={(e) => setMany([r], e.target.checked)}
                />
                <div className="min-w-0 flex-1 basis-60">
                  {r.title}
                  {r.publicationDate ? <span className="ml-2 text-gray-500 dark:text-gray-400">{r.publicationDate}</span> : null}
                  {" "}<LookUpLink title={r.title} author={creatorName} />
                  {others ? (
                    <span className="block text-xs text-gray-500 dark:text-gray-400" title={r.authors.join(", ")}>{others}</span>
                  ) : null}
                  <CollectedInLine collections={collectedIn[r.id] ?? []} />
                  <RowPlot title={r.title} plot={r.plot} plotTags={r.plotTags} plotChecked={r.plotChecked} looking={looking} />
                </div>
                <Form method="post" className="flex items-center gap-1">
                  <input type="hidden" name="intent" value="add_backlist" />
                  <input type="hidden" name="releaseId" value={r.id} />
                  <Select name="status" defaultValue="want_to_read" aria-label={`Status for ${r.title}`}>
                    {LIBRARY_STATUSES.map((s) => <option key={s} value={s}>{statusWord(s, "book", "title")}</option>)}
                  </Select>
                  <Button type="submit" size="sm">Add</Button>
                </Form>
              </li>
            );
          })}
        </ul>
      </>
    );
  };

  return (
    <Card className="mb-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          Backlist <span className="font-normal text-gray-500 dark:text-gray-400">({candidates.length})</span>
        </h2>
        <Form method="post">
          <input type="hidden" name="intent" value="find_backlist" />
          <Button type="submit" variant="secondary">Find their backlist</Button>
        </Form>
      </div>

      <Form method="get" className="mb-3 flex items-center gap-2">
        <Input name="backlistQ" defaultValue={backlistQ} placeholder="Filter by title" aria-label="Filter backlist" />
        <Button type="submit" variant="secondary" size="sm">Filter backlist</Button>
      </Form>

      {candidates.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {backlistQ ? "No backlist candidates match that filter." : "No backlist candidates. Use “Find their backlist” to look."}
        </p>
      ) : (
        <>
          <Form method="post" id={BULK_ID} className="mb-3 flex flex-wrap items-center gap-2">
            <Button type="submit" name="intent" value="add_selected" size="sm">
              {n ? `Add ${n} selected as want to read` : "Add selected as want to read"}
            </Button>
            <Button type="submit" name="intent" value="dismiss_candidates" variant="secondary" size="sm">
              {n ? `Dismiss ${n} selected` : "Dismiss selected"}
            </Button>
          </Form>
          {own.length ? list(own, `Select all ${own.length} by ${creatorName}`) : null}
          {shared.length ? (
            <section className={own.length ? "mt-5 border-t border-gray-200 pt-4 dark:border-gray-800" : ""}>
              <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
                With other authors <span className="font-normal text-gray-500 dark:text-gray-400">({shared.length}, often anthologies)</span>
              </h3>
              {list(shared, `Select all ${shared.length} with other authors`)}
            </section>
          ) : null}
        </>
      )}
    </Card>
  );
}
