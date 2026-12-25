import { Form, useSearchParams } from "react-router";
import type { SeriesPageData } from "../routes/_app.series_.$id";
import { Button } from "./Button";
import { Card } from "./Card";
import { Input } from "./Input";
import { RenameNotice, type RenameProblem } from "./RenameNotice";
import { Select } from "./Select";

/** Rename and Merge, opened from the page's menu (?manage=…), by a refused rename or by filtering merge targets. */
export function SeriesMaintenance({ page: p, rename }: {
  page: Pick<SeriesPageData, "seriesName" | "addAuthor" | "mergeQ" | "otherSeries">; rename: RenameProblem | undefined;
}) {
  const [sp] = useSearchParams();
  const manage = sp.get("manage");
  const maintenanceOpen = manage === "rename" || manage === "merge" ? manage : null;
  if (maintenanceOpen === null && !rename && p.mergeQ === "") return null;
  return (
    <Card className="mt-6">
      <section id="series-maintenance" aria-label="Series maintenance" className="scroll-mt-4 space-y-4">
        <details open={maintenanceOpen === "rename" || rename ? true : undefined}>
          <summary className="cursor-pointer text-sm font-medium">Rename…</summary>
          <Form method="post" preventScrollReset className="mt-3 flex items-center gap-2">
            <input type="hidden" name="intent" value="rename" />
            <Input name="name" defaultValue={rename?.name ?? p.seriesName} aria-label="Series name" />
            <Button type="submit" variant="secondary">Rename</Button>
          </Form>
          {rename ? (
            <div className="mt-2">
              <RenameNotice problem={rename} takenHref={rename.taken && `/series/${rename.taken.id}`}>
                <Form method="post">
                  <input type="hidden" name="intent" value="merge" />
                  <input type="hidden" name="targetId" value={rename.taken?.id} />
                  <Button type="submit" variant="secondary" size="sm">Merge this series into it</Button>
                </Form>
              </RenameNotice>
            </div>
          ) : null}
        </details>
        <details open={maintenanceOpen === "merge" || p.mergeQ !== "" ? true : undefined}>
          <summary className="cursor-pointer text-sm font-medium">Merge into another series…</summary>
          <div className="mt-3">
            <Form method="get" preventScrollReset className="mb-3 flex flex-wrap items-center gap-2">
              <input type="hidden" name="manage" value="merge" />
              {p.addAuthor ? <input type="hidden" name="addAuthor" value={p.addAuthor} /> : null}
              <Input
                name="mergeQ" defaultValue={p.mergeQ} placeholder="Filter series by name"
                className="min-w-56 flex-1" aria-label="Filter merge targets by name"
              />
              <Button type="submit" variant="secondary">Filter</Button>
            </Form>
            {p.otherSeries.length ? (
              <Form method="post" className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="intent" value="merge" />
                <Select name="targetId">
                  {p.otherSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
                <Button type="submit" variant="secondary">Merge this series into selected</Button>
              </Form>
            ) : (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {p.mergeQ ? `No other series matching "${p.mergeQ}".` : "No other series to merge into."}
              </p>
            )}
          </div>
        </details>
      </section>
    </Card>
  );
}
