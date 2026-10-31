import { Form, Link } from "react-router";
import type { Comparison, CompareRow, LibraryWork } from "../lib/series-compare";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Select } from "./Select";

function StatusSelect({ label }: { label: string }) {
  return (
    <Select name="status" defaultValue="want_to_read" aria-label={label}>
      <option value="want_to_read">want to read</option>
      <option value="in_progress">in progress</option>
      <option value="read">read</option>
    </Select>
  );
}

function WorkLabel({ work }: { work: LibraryWork }) {
  return (
    <>
      <Link to={`/works/${work.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{work.title}</Link>
      {work.status ? <> <Badge tone={work.status}>{work.status}</Badge></> : null}
    </>
  );
}

function AddForm({ row }: { row: CompareRow }) {
  return (
    <Form method="post" preventScrollReset className="flex flex-wrap items-center gap-1">
      <input type="hidden" name="intent" value="compare_add" />
      <input type="hidden" name="bookId" value={row.member.externalId} />
      <StatusSelect label={`Status for ${row.member.title}`} />
      <Button type="submit" size="sm">Add</Button>
    </Form>
  );
}

function RowCells({ row, followed }: { row: CompareRow; followed: boolean }) {
  switch (row.kind) {
    case "owned":
      return (
        <>
          <td className="py-2">✓ <WorkLabel work={row.work} />
            {row.positionDiffers ? <span className="ml-2 text-xs text-amber-700 dark:text-amber-400">position {row.work.position ?? "—"} → {row.member.position}</span> : null}
          </td>
          <td className="py-2">
            {row.positionDiffers ? (
              <Form method="post" preventScrollReset>
                <input type="hidden" name="intent" value="compare_position" />
                <input type="hidden" name="workId" value={row.work.workId} />
                <Button type="submit" variant="secondary" size="sm">Use {row.member.position}</Button>
              </Form>
            ) : null}
          </td>
        </>
      );
    case "assumed":
      return (
        <>
          <td className="py-2">⚠ <WorkLabel work={row.work} /> <span className="text-xs text-gray-500 dark:text-gray-400">(matched by {row.via})</span></td>
          <td className="py-2">
            <Form method="post" preventScrollReset>
              <input type="hidden" name="intent" value="compare_link" />
              <input type="hidden" name="workId" value={row.work.workId} />
              <input type="hidden" name="bookId" value={row.member.externalId} />
              <Button type="submit" variant="secondary" size="sm">Link</Button>
            </Form>
          </td>
        </>
      );
    case "duplicate":
      return (
        <>
          <td className="py-2">⧉ {row.works.length} copies: {row.works.map((w, i) => <span key={w.workId}>{i ? " · " : ""}<WorkLabel work={w} /></span>)}</td>
          <td className="py-2 text-xs text-gray-500 dark:text-gray-400">merging comes in the next update</td>
        </>
      );
    case "missing":
      return (
        <>
          <td className="py-2 text-gray-500 dark:text-gray-400">— missing</td>
          <td className="py-2">
            <div className="flex flex-wrap items-center gap-2">
              <AddForm row={row} />
              {followed ? (
                <Form method="post" preventScrollReset>
                  <input type="hidden" name="intent" value="compare_dismiss" />
                  <input type="hidden" name="bookId" value={row.member.externalId} />
                  <Button type="submit" variant="secondary" size="sm">Dismiss</Button>
                </Form>
              ) : null}
            </div>
          </td>
        </>
      );
    case "dismissed":
      return (
        <>
          <td className="py-2 text-gray-400 dark:text-gray-500">dismissed</td>
          <td className="py-2"><AddForm row={row} /></td>
        </>
      );
  }
}

export function SeriesComparison({ compare, followed }: { compare: Comparison; followed: boolean }) {
  const pairable = compare.rows.filter((r) => r.kind === "missing" || r.kind === "dismissed").map((r) => r.member);
  return (
    <section className="mb-6" aria-label="Compared with Hardcover">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
              <th className="w-12 py-1">#</th>
              <th className="py-1">Hardcover</th>
              <th className="py-1">Your library</th>
              <th className="py-1"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {compare.rows.map((row) => (
              <tr key={row.member.externalId} className="border-t border-gray-100 align-top dark:border-gray-800">
                <td className="py-2 text-gray-500 dark:text-gray-400">{row.member.position ?? ""}</td>
                <td className="py-2">{row.member.title}</td>
                <RowCells row={row} followed={followed} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {compare.extras.length ? (
        <div className="mt-4">
          <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">Not in Hardcover's list</h3>
          <ul className="space-y-2 text-sm">
            {compare.extras.map((w) => (
              <li key={w.workId} className="flex flex-wrap items-center justify-between gap-2">
                <span><WorkLabel work={w} />{w.position != null ? <span className="text-xs text-gray-500 dark:text-gray-400"> · #{w.position}</span> : null}</span>
                <span className="flex flex-wrap items-center gap-2">
                  {pairable.length ? (
                    <Form method="post" preventScrollReset className="flex items-center gap-1">
                      <input type="hidden" name="intent" value="compare_pair" />
                      <input type="hidden" name="workId" value={w.workId} />
                      <Select name="bookId" aria-label={`Hardcover book that ${w.title} is`}>
                        {pairable.map((m) => <option key={m.externalId} value={m.externalId}>{m.position ?? "—"} · {m.title}</option>)}
                      </Select>
                      <Button type="submit" variant="secondary" size="sm">Same as</Button>
                    </Form>
                  ) : null}
                  <Form method="post" preventScrollReset>
                    <input type="hidden" name="intent" value="remove_work" />
                    <input type="hidden" name="workId" value={w.workId} />
                    <Button type="submit" variant="secondary" size="sm">Remove from series</Button>
                  </Form>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
