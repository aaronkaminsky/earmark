import { Form, Link } from "react-router";
import type { CompareRow, LibraryWork } from "../lib/series-compare";
import { contentsWork } from "../lib/series-contents";
import type { GroupedMember } from "../lib/series-groups";
import { groupLabel, type GroupedComparison, type GroupedRows } from "../lib/series-standing";
import type { SeriesMember } from "../providers/types";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Input } from "./Input";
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
      <Button type="submit" size="sm" aria-label={`Add ${row.member.title}`}>Add</Button>
    </Form>
  );
}

/** The old list's manual position, for a book the comparison can't position (or positions wrongly). */
function PositionForm({ work }: { work: LibraryWork }) {
  return (
    <Form method="post" preventScrollReset className="flex items-center gap-1">
      <input type="hidden" name="intent" value="set_position" />
      <input type="hidden" name="workId" value={work.workId} />
      <Input
        name="position" type="number" step="any" defaultValue={work.position ?? ""}
        placeholder="#" className="w-16" aria-label={`Position of ${work.title}`}
      />
      <Button type="submit" variant="secondary" size="sm" aria-label={`Set position of ${work.title}`}>Set</Button>
    </Form>
  );
}

function RemoveForm({ work }: { work: LibraryWork }) {
  return (
    <Form method="post" preventScrollReset>
      <input type="hidden" name="intent" value="remove_work" />
      <input type="hidden" name="workId" value={work.workId} />
      <Button type="submit" variant="secondary" size="sm" aria-label={`Remove ${work.title} from series`}>Remove from series</Button>
    </Form>
  );
}

function WorkControls({ work }: { work: LibraryWork }) {
  return (
    <>
      <PositionForm work={work} />
      <RemoveForm work={work} />
    </>
  );
}

/** Sources type their members as SeriesMember, but a grouped comparison's carry the group fields. */
function isGrouped(m: SeriesMember): m is GroupedMember {
  return "group" in m && "tags" in m;
}

/**
 * A row moved into Other from hidden or tag-only: its member isn't a visible entry of the list, so
 * member-bound actions (Link, Use N) don't apply.
 */
function isRescued(row: CompareRow): boolean {
  const m = row.member;
  return isGrouped(m) && m.rescued === true;
}

function Candidate({ member, checked }: { member: SeriesMember; checked: boolean }) {
  const g = isGrouped(member) ? member : null;
  return (
    <label className="flex items-center gap-2 py-0.5">
      <input type="checkbox" name="bookId" value={member.externalId} defaultChecked={checked} />
      <span><span className="tabular-nums text-gray-500 dark:text-gray-400">{g?.groupPosition ?? member.position ?? "—"}</span> {member.title}</span>
    </label>
  );
}

/** Which of the series' books a collection holds; saving with none ticked clears it. */
function ContentsForm({ work, compare }: { work: LibraryWork; compare: GroupedComparison }) {
  const ticked = compare.contents[work.workId] ?? [];
  const candidates = (rows: CompareRow[]) => rows.filter((r) => !isRescued(r) && contentsWork(r)?.workId !== work.workId);
  const candidateIds = new Set(compare.groups.flatMap((g) => candidates(g.rows).map((r) => r.member.externalId)));
  const count = ticked.filter((id) => candidateIds.has(id)).length;
  const list = (rows: CompareRow[]) => candidates(rows)
    .map((r) => <Candidate key={r.member.externalId} member={r.member} checked={ticked.includes(r.member.externalId)} />);
  return (
    <details className="mt-1 text-sm">
      <summary className="cursor-pointer text-xs text-gray-600 dark:text-gray-300">Contents… ({count})</summary>
      <Form method="post" preventScrollReset className="mt-2 space-y-2">
        <input type="hidden" name="intent" value="compare_contents" />
        <input type="hidden" name="workId" value={work.workId} />
        <p className="text-xs text-gray-600 dark:text-gray-300">Which of this series' books does {work.title} contain?</p>
        {compare.groups.filter((g) => g.kind !== "main").map((g) => (
          <fieldset key={`${g.kind}:${g.name ?? ""}`}>
            <legend className="text-xs font-semibold text-gray-900 dark:text-gray-100">{groupLabel(g)}</legend>
            {list(g.rows)}
          </fieldset>
        ))}
        {compare.groups.filter((g) => g.kind === "main").map((g) => (
          <details key="main">
            <summary className="cursor-pointer text-xs font-semibold text-gray-900 dark:text-gray-100">{groupLabel(g)}</summary>
            {list(g.rows)}
          </details>
        ))}
        <Button type="submit" size="sm">Save contents</Button>
      </Form>
    </details>
  );
}

function RowCells({ row, followed, compare }: { row: CompareRow; followed: boolean; compare: GroupedComparison }) {
  const collection = contentsWork(row);
  const rescued = isRescued(row);
  switch (row.kind) {
    case "owned": {
      const differs = row.positionDiffers && !rescued;
      return (
        <>
          <td className="py-2">✓ <WorkLabel work={row.work} />
            {differs ? <span className="ml-2 text-xs text-amber-700 dark:text-amber-400">position {row.work.position ?? "—"} → {row.member.position}</span> : null}
          </td>
          <td className="py-2">
            <div className="flex flex-wrap items-center gap-2">
              {differs ? (
                <Form method="post" preventScrollReset>
                  <input type="hidden" name="intent" value="compare_position" />
                  <input type="hidden" name="workId" value={row.work.workId} />
                  <Button type="submit" variant="secondary" size="sm" aria-label={`Use ${row.member.position} for ${row.work.title}`}>
                    Use {row.member.position}
                  </Button>
                </Form>
              ) : null}
              <WorkControls work={row.work} />
            </div>
            {collection ? <ContentsForm work={collection} compare={compare} /> : null}
          </td>
        </>
      );
    }
    case "contained":
    case "typed":
      return (
        <>
          <td className="py-2">✓ in <WorkLabel work={row.collection} /></td>
          <td className="py-2" />
        </>
      );
    case "assumed":
      return (
        <>
          <td className="py-2">⚠ <WorkLabel work={row.work} /> <span className="text-xs text-gray-500 dark:text-gray-400">(matched by {row.via})</span></td>
          <td className="py-2">
            <div className="flex flex-wrap items-center gap-2">
              {rescued ? null : (
                <Form method="post" preventScrollReset>
                  <input type="hidden" name="intent" value="compare_link" />
                  <input type="hidden" name="workId" value={row.work.workId} />
                  <input type="hidden" name="bookId" value={row.member.externalId} />
                  <Button type="submit" variant="secondary" size="sm" aria-label={`Link ${row.work.title}`}>Link</Button>
                </Form>
              )}
              <WorkControls work={row.work} />
            </div>
            {collection ? <ContentsForm work={collection} compare={compare} /> : null}
          </td>
        </>
      );
    case "duplicate":
      return (
        <>
          <td className="py-2">⧉ {row.works.length} copies: {row.works.map((w, i) => <span key={w.workId}>{i ? " · " : ""}<WorkLabel work={w} /></span>)}</td>
          <td className="py-2">
            <div className="space-y-1">
              {row.works.map((w) => (
                <div key={w.workId} className="flex flex-wrap items-center gap-2"><WorkControls work={w} /></div>
              ))}
              <p className="text-xs text-gray-500 dark:text-gray-400">merging comes in the next update</p>
            </div>
          </td>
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
                  <Button type="submit" variant="secondary" size="sm" aria-label={`Dismiss ${row.member.title}`}>Dismiss</Button>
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

function PairForm({ work, pairable }: { work: LibraryWork; pairable: SeriesMember[] }) {
  return (
    <Form method="post" preventScrollReset className="flex items-center gap-1">
      <input type="hidden" name="intent" value="compare_pair" />
      <input type="hidden" name="workId" value={work.workId} />
      <Select name="bookId" aria-label={`Hardcover book that ${work.title} is`}>
        {pairable.map((m) => (
          <option key={m.externalId} value={m.externalId}>{m.position ?? (isGrouped(m) ? m.groupPosition : null) ?? "—"} · {m.title}</option>
        ))}
      </Select>
      <Button type="submit" variant="secondary" size="sm" aria-label={`Pair ${work.title}`}>Same as</Button>
    </Form>
  );
}

/** Works no row claimed. Those in Hardcover's list get a position control instead of Remove. */
function WorkList({ title, works, pairable, inList }: {
  title: string; works: LibraryWork[]; pairable: SeriesMember[]; inList: boolean;
}) {
  if (!works.length) return null;
  return (
    <div className="mt-4">
      <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">{title}</h3>
      <ul className="space-y-2 text-sm">
        {works.map((w) => (
          <li key={w.workId} className="flex flex-wrap items-center justify-between gap-2">
            <span><WorkLabel work={w} />{w.position != null ? <span className="text-xs text-gray-500 dark:text-gray-400"> · #{w.position}</span> : null}</span>
            <span className="flex flex-wrap items-center gap-2">
              {pairable.length ? <PairForm work={w} pairable={pairable} /> : null}
              {inList ? <PositionForm work={w} /> : <RemoveForm work={w} />}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Tag({ children }: { children: string }) {
  return (
    <span className="ml-2 inline-block rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">
      {children}
    </span>
  );
}

function GroupTable({ group, followed, compare }: { group: GroupedRows; followed: boolean; compare: GroupedComparison }) {
  const heading = groupLabel(group);
  return (
    <div className="mb-4">
      <h3 className="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">
        {heading}{" "}
        <span className="text-xs font-normal tabular-nums text-gray-500 dark:text-gray-400">{group.read}/{group.total}</span>
      </h3>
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
            {group.rows.map((row) => {
              const m = isGrouped(row.member) ? row.member : null;
              return (
                <tr key={row.member.externalId} className="border-t border-gray-100 align-top dark:border-gray-800">
                  <td className="py-2 text-gray-500 dark:text-gray-400">{m?.groupPosition ?? ""}</td>
                  <td className={row.kind === "contained" && row.nested ? "py-2 pl-6" : "py-2"}>{row.member.title}{m?.tags.map((t, i) => <Tag key={`${i}:${t}`}>{t}</Tag>)}</td>
                  <RowCells row={row} followed={followed} compare={compare} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function SeriesComparison({ compare, followed }: { compare: GroupedComparison; followed: boolean }) {
  const pairable = compare.groups.flatMap((g) => g.rows)
    .filter((r) => r.kind === "missing" || r.kind === "dismissed").map((r) => r.member);
  return (
    <section className="mb-6" aria-label="Compared with Hardcover">
      {compare.groups.map((g) => <GroupTable key={`${g.kind}:${g.name ?? ""}`} group={g} followed={followed} compare={compare} />)}
      <WorkList title="Not in Hardcover's list" works={compare.extras} pairable={pairable} inList={false} />
      <WorkList title="In Hardcover's list, not a numbered entry" works={compare.inList} pairable={pairable} inList />
      {compare.hidden.length ? (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-xs text-gray-500 dark:text-gray-400">Show {compare.hidden.length} hidden</summary>
          <ul className="mt-2 space-y-1 text-gray-600 dark:text-gray-300">
            {compare.hidden.map((h, i) => <li key={i}>{h.title} — {h.reason}</li>)}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
