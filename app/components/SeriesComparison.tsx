import { useState, type ReactNode } from "react";
import { Form, Link } from "react-router";
import type { CompareRow, LibraryWork } from "../lib/series-compare";
import { contentsWork, holdingCollections } from "../lib/series-contents";
import type { GroupedMember } from "../lib/series-groups";
import { groupLabel, type GroupedComparison, type GroupedRows } from "../lib/series-standing";
import type { SeriesMember } from "../providers/types";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Input } from "./Input";
import { RowMenu } from "./RowMenu";
import { Select } from "./Select";

const STATUS_LABELS: Record<string, string> = {
  want_to_read: "want to read",
  in_progress: "in progress",
  read: "read",
  abandoned: "abandoned",
  excluded: "excluded",
};
const statusLabel = (status: string | null) => (status == null ? "not read" : STATUS_LABELS[status] ?? status);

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
      {work.status ? <> <Badge tone={work.status}>{statusLabel(work.status)}</Badge></> : null}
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

function contentCandidates(rows: CompareRow[], work: LibraryWork): CompareRow[] {
  return rows.filter((r) => r.kind !== "typed" && !isRescued(r) && contentsWork(r)?.workId !== work.workId);
}

function contentsCount(work: LibraryWork, compare: GroupedComparison): number {
  const ticked = compare.contents[work.workId] ?? [];
  const ids = new Set(compare.groups.flatMap((g) => contentCandidates(g.rows, work).map((r) => r.member.externalId)));
  return ticked.filter((id) => ids.has(id)).length;
}

/** Which of the series' books a collection holds; saving with none ticked clears it. */
export function ContentsForm({ work, compare }: { work: LibraryWork; compare: GroupedComparison }) {
  const ticked = compare.contents[work.workId] ?? [];
  const stories = compare.stories[work.workId] ?? [];
  const list = (rows: CompareRow[]) => contentCandidates(rows, work)
    .map((r) => <Candidate key={r.member.externalId} member={r.member} checked={ticked.includes(r.member.externalId)} />);
  return (
    <Form method="post" preventScrollReset className="space-y-2 py-2 text-sm">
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
      <fieldset>
        <legend className="text-xs font-semibold text-gray-900 dark:text-gray-100">Stories not in Hardcover's list</legend>
        {stories.map((st) => (
          <label key={st.id} className="flex items-center gap-2 py-0.5">
            <input type="checkbox" name="storyRemove" value={st.id} />
            <span>Remove {st.title}</span>
          </label>
        ))}
        <div className="flex items-center gap-1 py-0.5">
          <Input name="storyPosition" type="number" step="any" placeholder="#" className="w-16" aria-label="New story number" />
          <Input name="storyTitle" placeholder="Story title" aria-label="New story title" />
        </div>
      </fieldset>
      <Button type="submit" size="sm">Save contents</Button>
    </Form>
  );
}

type Contents = { count: number; open: boolean; setOpen: (open: boolean) => void };

/** The switch for the checklist, which renders as its own row under this one (see MemberRow). */
function ContentsToggle({ contents }: { contents: Contents }) {
  return (
    <details open={contents.open} onToggle={(e) => contents.setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-xs text-gray-600 dark:text-gray-300">Contents… ({contents.count})</summary>
    </details>
  );
}

function sameTitle(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function Grey({ children }: { children: ReactNode }) {
  return <span className="text-xs text-gray-500 dark:text-gray-400">{children}</span>;
}

function TitleLink({ row, work }: { row: CompareRow; work: LibraryWork }) {
  return (
    <>
      <Link to={`/works/${work.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{row.member.title}</Link>
      {sameTitle(row.member.title, work.title) ? null : <> <Grey>· {work.title}</Grey></>}
    </>
  );
}

function StatusBadge({ work }: { work: LibraryWork }) {
  return work.status ? <Badge tone={work.status}>{statusLabel(work.status)}</Badge> : null;
}

function TitleCell({ row }: { row: CompareRow }) {
  switch (row.kind) {
    case "owned": {
      const differs = row.positionDiffers && !isRescued(row);
      return (
        <>
          <TitleLink row={row} work={row.work} />
          {differs ? <span className="ml-2 text-xs text-amber-700 dark:text-amber-400">position {row.work.position ?? "—"} → {row.member.position}</span> : null}
        </>
      );
    }
    case "assumed":
      return <>⚠ <TitleLink row={row} work={row.work} /> <Grey>(matched by {row.via})</Grey></>;
    case "duplicate":
      return <TitleLink row={row} work={row.works[0]} />;
    case "typed":
      return <>{row.member.title} <Grey>· not in Hardcover's list</Grey></>;
    default:
      return <>{row.member.title}</>;
  }
}

function StatusCell({ row }: { row: CompareRow }) {
  switch (row.kind) {
    case "owned":
      return <>✓ <StatusBadge work={row.work} /></>;
    case "assumed":
      return <StatusBadge work={row.work} />;
    case "duplicate":
      return <>⧉ {row.works.length} copies</>;
    case "contained":
    case "typed":
      return (
        <>
          ✓ in{" "}
          {row.kind === "contained" && row.nested ? row.collection.title : (
            <Link to={`/works/${row.collection.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{row.collection.title}</Link>
          )}{" "}
          <StatusBadge work={row.collection} />
        </>
      );
    case "missing":
      return <span className="text-gray-500 dark:text-gray-400">— missing</span>;
    case "dismissed":
      return <span className="text-gray-400 dark:text-gray-500">dismissed</span>;
  }
}

const DONE_STATUSES = new Set(["read", "abandoned", "excluded"]);
const isDoneStatus = (status: string | null) => status != null && DONE_STATUSES.has(status);

function KeepOnly({ work, collection }: { work: LibraryWork; collection: LibraryWork }) {
  const warns = isDoneStatus(work.status) && !isDoneStatus(collection.status);
  return (
    <details>
      <summary className="cursor-pointer text-xs text-gray-600 dark:text-gray-300">Keep only in {collection.title}…</summary>
      <Form method="post" preventScrollReset className="mt-1 max-w-xs space-y-1 text-xs">
        <input type="hidden" name="intent" value="compare_keep_in_collection" />
        <input type="hidden" name="workId" value={work.workId} />
        <p>Remove {work.title} as a separate book? It will stay listed under {collection.title}.</p>
        {warns ? <p className="text-amber-700 dark:text-amber-400">{work.title} will show as {statusLabel(collection.status)}, like {collection.title}.</p> : null}
        {work.status != null ? (
          <label className="flex items-center gap-2">
            <input type="checkbox" name="confirmHistory" value="1" />
            <span>Also delete its read history, if any</span>
          </label>
        ) : null}
        <Button type="submit" variant="secondary" size="sm">Keep only in {collection.title}</Button>
      </Form>
    </details>
  );
}

function MenuItems({ row, followed, contents, keepIn }: {
  row: CompareRow; followed: boolean; contents: Contents | null; keepIn: LibraryWork[];
}) {
  switch (row.kind) {
    case "owned":
      return (
        <>
          {row.positionDiffers && !isRescued(row) ? (
            <Form method="post" preventScrollReset>
              <input type="hidden" name="intent" value="compare_position" />
              <input type="hidden" name="workId" value={row.work.workId} />
              <Button type="submit" variant="secondary" size="sm" aria-label={`Use ${row.member.position} for ${row.work.title}`}>
                Use {row.member.position}
              </Button>
            </Form>
          ) : null}
          <WorkControls work={row.work} />
          {keepIn.map((c) => <KeepOnly key={c.workId} work={row.work} collection={c} />)}
          {contents ? <ContentsToggle contents={contents} /> : null}
        </>
      );
    case "assumed":
      return (
        <>
          {isRescued(row) ? null : (
            <Form method="post" preventScrollReset>
              <input type="hidden" name="intent" value="compare_link" />
              <input type="hidden" name="workId" value={row.work.workId} />
              <input type="hidden" name="bookId" value={row.member.externalId} />
              <Button type="submit" variant="secondary" size="sm" aria-label={`Link ${row.work.title}`}>Link</Button>
            </Form>
          )}
          <WorkControls work={row.work} />
          {keepIn.map((c) => <KeepOnly key={c.workId} work={row.work} collection={c} />)}
          {contents ? <ContentsToggle contents={contents} /> : null}
        </>
      );
    case "duplicate":
      return (
        <>
          {row.works.map((w) => (
            <div key={w.workId} className="space-y-1">
              <Link to={`/works/${w.workId}`} className="block hover:text-orange-600 dark:hover:text-orange-400">Open {w.title}</Link>
              <WorkControls work={w} />
            </div>
          ))}
          <p className="text-xs text-gray-500 dark:text-gray-400">merging comes in the next update</p>
        </>
      );
    case "missing":
      return (
        <>
          <AddForm row={row} />
          {followed ? (
            <Form method="post" preventScrollReset>
              <input type="hidden" name="intent" value="compare_dismiss" />
              <input type="hidden" name="bookId" value={row.member.externalId} />
              <Button type="submit" variant="secondary" size="sm" aria-label={`Dismiss ${row.member.title}`}>Dismiss</Button>
            </Form>
          ) : null}
        </>
      );
    case "dismissed":
      return <AddForm row={row} />;
    case "typed":
      return (
        <Form method="post" preventScrollReset>
          <input type="hidden" name="intent" value="compare_story_remove" />
          <input type="hidden" name="storyId" value={row.story.id} />
          <Button type="submit" variant="secondary" size="sm" aria-label={`Remove ${row.member.title} from ${row.collection.title}`}>
            Remove from {row.collection.title}
          </Button>
        </Form>
      );
    default:
      return null;
  }
}

function isShown(row: CompareRow): boolean {
  return isGrouped(row.member) && row.member.shown === true;
}

function hasMenu(row: CompareRow): boolean {
  return row.kind !== "contained" || isShown(row);
}

function isNested(row: CompareRow): boolean {
  if (row.kind === "typed") return isGrouped(row.member) && row.member.group !== "main";
  return row.kind === "contained" && row.nested;
}

/** The collection a row's nested rows belong to. */
function foldKey(row: CompareRow): number | null {
  if (row.kind === "owned" || row.kind === "assumed") return row.work.workId;
  return row.kind === "duplicate" ? row.works[0].workId : null;
}

type Fold = { count: number; folded: boolean; controls: string; onToggle: () => void };

function FoldToggle({ fold }: { fold: Fold }) {
  return (
    <button
      type="button" aria-expanded={!fold.folded} aria-controls={fold.controls} onClick={fold.onToggle}
      className="block text-xs text-gray-600 hover:text-orange-600 dark:text-gray-300 dark:hover:text-orange-400"
    >
      {fold.folded ? "▸" : "▾"} {fold.count} {fold.count === 1 ? "story" : "stories"}
    </button>
  );
}

function HideAgain({ row }: { row: CompareRow }) {
  return (
    <Form method="post" preventScrollReset>
      <input type="hidden" name="intent" value="compare_unshow" />
      <input type="hidden" name="bookId" value={row.member.externalId} />
      <Button type="submit" variant="secondary" size="sm" aria-label={`Hide ${row.member.title} again`}>Hide again</Button>
    </Form>
  );
}

function Tag({ children }: { children: string }) {
  return (
    <span className="ml-2 inline-block rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">
      {children}
    </span>
  );
}

const nestedRowId = (row: CompareRow) => `nested-${row.member.externalId}`;

/** A row plus, while its Contents checklist is open, a full-width row under it. */
function MemberRow({ row, followed, compare, fold }: {
  row: CompareRow; followed: boolean; compare: GroupedComparison; fold: Fold | null;
}) {
  const [open, setOpen] = useState(false);
  const m = isGrouped(row.member) ? row.member : null;
  const collection = contentsWork(row);
  const contents: Contents | null = collection ? { count: contentsCount(collection, compare), open, setOpen } : null;
  const nested = isNested(row);
  return (
    <>
      <tr id={nested ? nestedRowId(row) : undefined} className="border-t border-gray-100 align-top dark:border-gray-800">
        <td className="py-1 pr-2 text-gray-500 dark:text-gray-400">{m?.groupPosition ?? ""}</td>
        <td className={nested ? "py-1 border-l-2 border-orange-300 pl-2" : "py-1"}>
          <TitleCell row={row} />{m?.tags.map((t, i) => <Tag key={`${i}:${t}`}>{t}</Tag>)}
          {fold ? <FoldToggle fold={fold} /> : null}
        </td>
        <td className="py-1"><StatusCell row={row} /></td>
        <td className="py-1 text-right">
          {hasMenu(row) ? (
            <RowMenu label={`Actions for ${row.member.title}`}>
              <MenuItems row={row} followed={followed} contents={contents} keepIn={holdingCollections(compare, row)} />
              {isShown(row) ? <HideAgain row={row} /> : null}
            </RowMenu>
          ) : null}
        </td>
      </tr>
      {collection && open ? (
        <tr key={`${row.member.externalId}:contents`}>
          <td colSpan={4}><ContentsForm work={collection} compare={compare} /></td>
        </tr>
      ) : null}
    </>
  );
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
      <ul className="space-y-1 text-sm">
        {works.map((w) => (
          <li key={w.workId} className="flex flex-wrap items-center justify-between gap-2">
            <span><WorkLabel work={w} />{w.position != null ? <span className="text-xs text-gray-500 dark:text-gray-400"> · #{w.position}</span> : null}</span>
            <RowMenu label={`Actions for ${w.title}`}>
              {pairable.length ? <PairForm work={w} pairable={pairable} /> : null}
              {inList ? <PositionForm work={w} /> : <RemoveForm work={w} />}
            </RowMenu>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The rows to render: nested rows of a folded collection are dropped; a collection with nested rows carries its fold. */
export function foldRows(rows: CompareRow[], folded: ReadonlySet<number>): { row: CompareRow; fold: Omit<Fold, "onToggle"> & { key: number } | null }[] {
  const out: ReturnType<typeof foldRows> = [];
  let hiddenUnder = false;
  rows.forEach((row, i) => {
    if (isNested(row)) {
      if (!hiddenUnder) out.push({ row, fold: null });
      return;
    }
    const nested: CompareRow[] = [];
    while (rows[i + 1 + nested.length] && isNested(rows[i + 1 + nested.length])) nested.push(rows[i + 1 + nested.length]);
    const key = nested.length ? foldKey(row) : null;
    hiddenUnder = key != null && folded.has(key);
    out.push({ row, fold: key == null ? null : { key, count: nested.length, folded: hiddenUnder, controls: nested.map(nestedRowId).join(" ") } });
  });
  return out;
}

function GroupTable({ group, followed, compare, folded, onToggle }: {
  group: GroupedRows; followed: boolean; compare: GroupedComparison;
  folded: ReadonlySet<number>; onToggle: (workId: number) => void;
}) {
  const heading = groupLabel(group);
  const rows = group.rows.filter((r) => r.kind !== "dismissed");
  const body = foldRows(rows, folded).map(({ row, fold }) => (
    <MemberRow
      key={row.member.externalId} row={row} followed={followed} compare={compare}
      fold={fold && { ...fold, onToggle: () => onToggle(fold.key) }}
    />
  ));
  return (
    <div className="mb-4">
      <h3 className="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">
        {heading}{" "}
        <span className="text-xs font-normal tabular-nums text-gray-500 dark:text-gray-400">{group.read}/{group.total}</span>
      </h3>
      <div>
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
              <th className="w-12 py-1">#</th>
              <th className="py-1"><span className="sr-only">Title</span></th>
              <th className="w-24 py-1 sm:w-56"><span className="sr-only">Status</span></th>
              <th className="w-10 py-1"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>{body}</tbody>
        </table>
      </div>
    </div>
  );
}

function PutBack({ intent, bookId, title }: { intent: string; bookId: string; title: string }) {
  return (
    <Form method="post" preventScrollReset>
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="bookId" value={bookId} />
      <Button type="submit" variant="secondary" size="sm" aria-label={`Put back ${title}`}>Put back</Button>
    </Form>
  );
}

export function SeriesComparison({ compare, followed }: { compare: GroupedComparison; followed: boolean }) {
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const toggle = (workId: number) => setFolded((prev) => {
    const next = new Set(prev);
    if (!next.delete(workId)) next.add(workId);
    return next;
  });
  const dismissed = compare.groups.flatMap((g) => g.rows.filter((r) => r.kind === "dismissed").map((row) => ({ row, group: g })));
  const pairable = compare.groups.flatMap((g) => g.rows)
    .filter((r) => r.kind === "missing" || r.kind === "dismissed").map((r) => r.member);
  return (
    <section className="mb-6" aria-label="Compared with Hardcover">
      {compare.groups.map((g) => <GroupTable key={`${g.kind}:${g.name ?? ""}`} group={g} followed={followed} compare={compare} folded={folded} onToggle={toggle} />)}
      {dismissed.length ? (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-xs text-gray-500 dark:text-gray-400">Show {dismissed.length} dismissed</summary>
          <ul className="mt-2 space-y-1 text-gray-600 dark:text-gray-300">
            {dismissed.map(({ row, group }) => (
              <li key={row.member.externalId} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {isGrouped(row.member) && row.member.groupPosition != null ? <span className="tabular-nums text-gray-500 dark:text-gray-400">{row.member.groupPosition} </span> : null}
                  {row.member.title} <Grey>· {groupLabel(group)}</Grey>
                </span>
                <PutBack intent="compare_undismiss" bookId={row.member.externalId} title={row.member.title} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <WorkList title="Not in Hardcover's list" works={compare.extras} pairable={pairable} inList={false} />
      <WorkList title="In Hardcover's list, not a numbered entry" works={compare.inList} pairable={pairable} inList />
      {compare.hidden.length ? (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-xs text-gray-500 dark:text-gray-400">Show {compare.hidden.length} hidden</summary>
          <ul className="mt-2 space-y-1 text-gray-600 dark:text-gray-300">
            {compare.hidden.map((h) => (
              <li key={h.bookId} className="flex flex-wrap items-center justify-between gap-2">
                <span>{h.title} — {h.reason}</span>
                <PutBack intent="compare_show" bookId={h.bookId} title={h.title} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
