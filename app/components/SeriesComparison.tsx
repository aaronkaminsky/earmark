import { useEffect, useState, type ReactNode } from "react";
import { Form, Link, useSearchParams } from "react-router";
import type { CompareRow, LibraryWork } from "../lib/series-compare";
import { groupKey, missingMembers } from "../lib/series-bulk";
import { contentsWork, holdingCollections } from "../lib/series-contents";
import { isGrouped } from "../lib/series-groups";
import { groupLabel, placeUnlisted, rowNumber, rowTitle, shownGroups, type GroupedComparison, type GroupedRows } from "../lib/series-standing";
import { isRescued, rowProblem, unlistedProblem } from "../lib/series-problems";
import type { MergePreview } from "../lib/merge-entries";
import type { SeriesMember } from "../providers/types";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { ContentsDialog, contentsCount } from "./ContentsDialog";
import { IdForms, PairWith, ProblemPanel } from "./ProblemPanel";
import { statusLabel } from "../lib/status-label";
import { RowMenu } from "./RowMenu";
import { Grey, KindForm, PositionForm, RemoveForm, StatusSelect } from "./SeriesRowForms";
import { MenuItems, type Contents } from "./SeriesRowMenu";

function TitleLink({ row, work }: { row: CompareRow; work: LibraryWork }) {
  return <Link to={`/works/${work.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{rowTitle(row)}</Link>;
}

function StatusBadge({ work }: { work: LibraryWork }) {
  return work.status ? <Badge tone={work.status}>{statusLabel(work.status)}</Badge> : null;
}

function TitleCell({ row }: { row: CompareRow }) {
  switch (row.kind) {
    case "owned":
    case "assumed":
      return <TitleLink row={row} work={row.work} />;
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
      return <span className="text-gray-500 dark:text-gray-400">not in library</span>;
    case "dismissed":
      return <span className="text-gray-500 dark:text-gray-400">dismissed</span>;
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
      <Button type="submit" variant="secondary" size="sm" aria-label={`Hide ${rowTitle(row)} again`}>Hide again</Button>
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

type Panel = { openKey: string | null; onToggle: (key: string) => void; pairable: SeriesMember[]; merges: MergePreview[] };

const PANEL_HEADERS = [
  { label: "#", className: "w-10 py-1", visible: true },
  { label: "Problem", className: "w-4 py-1", visible: false },
  { label: "Title", className: "py-1", visible: false },
  { label: "Status", className: "w-24 py-1 sm:w-56", visible: false },
  { label: "Actions", className: "w-10 py-1", visible: false },
];

function ProblemTriangle({ title, open, controls, onToggle }: { title: string; open: boolean; controls: string; onToggle: () => void }) {
  return (
    <button
      type="button" aria-label={`Problem with ${title}`} aria-expanded={open} aria-controls={open ? controls : undefined} onClick={onToggle}
      title="Something here doesn't line up with Hardcover"
      className="text-sm leading-none text-amber-500 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300"
    >
      ▲
    </button>
  );
}

function PanelRow({ id, children }: { id: string; children: ReactNode }) {
  return (
    <tr id={id}>
      <td colSpan={PANEL_HEADERS.length} className="pb-2 pt-1">{children}</td>
    </tr>
  );
}

const nestedRowId = (row: CompareRow) => `nested-${row.member.externalId}`;

/** A row; a collection's also holds its Contents dialog. */
function MemberRow({ row, group, followed, compare, fold, panel }: {
  row: CompareRow; group: GroupedRows; followed: boolean; compare: GroupedComparison; fold: Fold | null; panel: Panel;
}) {
  const m = isGrouped(row.member) ? row.member : null;
  const collection = contentsWork(row);
  // The book page links here with ?contents=<work id> to open the dialog straight away.
  const [params] = useSearchParams();
  const [open, setOpen] = useState(collection != null && params.get("contents") === String(collection.workId));
  const contents: Contents | null = collection ? { count: contentsCount(collection, compare), onOpen: () => setOpen(true) } : null;
  const nested = isNested(row);
  const problem = isRescued(row) ? null : rowProblem(row);
  const key = `row:${row.member.externalId}`;
  const panelOpen = problem != null && panel.openKey === key;
  return (
    <>
      <tr id={nested ? nestedRowId(row) : undefined} className="border-t border-gray-100 align-top dark:border-gray-800">
        <td className="py-1 pr-2 text-gray-500 dark:text-gray-400">{m ? rowNumber(row) ?? "" : ""}</td>
        <td className="py-1 text-center">
          {problem ? <ProblemTriangle title={rowTitle(row)} open={panelOpen} controls={`panel-${key}`} onToggle={() => panel.onToggle(key)} /> : null}
        </td>
        <td className={nested ? "py-1 border-l-2 border-orange-300 pl-2" : "py-1"}>
          <TitleCell row={row} />{m?.tags.map((t, i) => <Tag key={`${i}:${t}`}>{t}</Tag>)}
          {fold ? <FoldToggle fold={fold} /> : null}
        </td>
        <td className="py-1"><StatusCell row={row} /></td>
        <td className="py-1 text-right">
          {hasMenu(row) ? (
            <RowMenu label={`Actions for ${rowTitle(row)}`}>
              <MenuItems row={row} group={group} followed={followed} contents={contents} keepIn={holdingCollections(compare, row)} />
              {(row.kind === "owned" || row.kind === "assumed") && !isRescued(row)
                ? <IdForms work={row.work} bookId={row.member.externalId} intent="compare_reject" label="Not this book" /> : null}
              {isShown(row) ? <HideAgain row={row} /> : null}
            </RowMenu>
          ) : null}
          {collection ? <ContentsDialog work={collection} compare={compare} open={open} onClose={() => setOpen(false)} /> : null}
        </td>
      </tr>
      {panelOpen ? (
        <PanelRow id={`panel-${key}`}>
          <ProblemPanel problem={problem} row={row} compare={compare} pairable={panel.pairable} merges={panel.merges} />
        </PanelRow>
      ) : null}
    </>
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

/** One of the user's books that pairs with no Hardcover entry, shown in its group. */
function UnlistedRow({ work: w, compare, panel }: { work: LibraryWork; compare: GroupedComparison; panel: Panel }) {
  const problem = unlistedProblem(w);
  const key = `unlisted:${w.workId}`;
  const panelOpen = problem != null && panel.openKey === key;
  return (
    <>
      <tr className="border-t border-gray-100 align-top dark:border-gray-800">
        <td className="py-1 pr-2 text-gray-500 dark:text-gray-400">{w.position ?? ""}</td>
        <td className="py-1 text-center">
          {problem ? <ProblemTriangle title={w.title} open={panelOpen} controls={`panel-${key}`} onToggle={() => panel.onToggle(key)} /> : null}
        </td>
        <td className="py-1">
          <Link to={`/works/${w.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link>
        </td>
        <td className="py-1"><StatusBadge work={w} /></td>
        <td className="py-1 text-right">
          <RowMenu label={`Actions for ${w.title}`}>
            <PositionForm work={w} />
            <KindForm work={w} />
            <RemoveForm work={w} />
            <PairWith work={w} pairable={panel.pairable} />
          </RowMenu>
        </td>
      </tr>
      {panelOpen ? (
        <PanelRow id={`panel-${key}`}>
          <ProblemPanel problem={problem} work={w} compare={compare} pairable={panel.pairable} />
        </PanelRow>
      ) : null}
    </>
  );
}

function GroupTable({ group, followed, compare, folded, onToggle, panel }: {
  group: GroupedRows; followed: boolean; compare: GroupedComparison;
  folded: ReadonlySet<number>; onToggle: (workId: number) => void; panel: Panel;
}) {
  const heading = groupLabel(group);
  const rows = group.rows.filter((r) => r.kind !== "dismissed");
  const missing = missingMembers(group);
  // Books Hardcover doesn't list sit among the rows by number, not after them.
  const body = placeUnlisted(foldRows(rows, folded), (x) => x.row, group.unlisted).map((e) => e.kind === "unlisted"
    ? <UnlistedRow key={`unlisted-${e.work.workId}`} work={e.work} compare={compare} panel={panel} />
    : (
      <MemberRow
        key={e.item.row.member.externalId} row={e.item.row} group={group} followed={followed} compare={compare} panel={panel}
        fold={e.item.fold && { ...e.item.fold, onToggle: () => onToggle(e.item.fold!.key) }}
      />
    ));
  return (
    <div className="mb-4">
      <h3 className="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">
        {heading}{" "}
        <span className="text-xs font-normal tabular-nums text-gray-500 dark:text-gray-400">{group.read}/{group.total}</span>
        {missing.length ? (
          <details className="ml-2 inline-block align-top text-xs font-normal">
            <summary className="cursor-pointer text-gray-600 dark:text-gray-300">Add all {missing.length} missing…</summary>
            <Form method="post" preventScrollReset className="mt-1 max-w-xs space-y-1">
              <input type="hidden" name="intent" value="compare_add_all" />
              <input type="hidden" name="group" value={groupKey(group)} />
              <ul className="list-disc pl-4">{missing.map((m) => <li key={m.externalId}>{m.title}</li>)}</ul>
              <div className="flex flex-wrap items-center gap-1">
                <StatusSelect label={`Status for all missing in ${heading}`} />
                <Button type="submit" size="sm">Add {missing.length}</Button>
              </div>
            </Form>
          </details>
        ) : null}
      </h3>
      <div>
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
              {PANEL_HEADERS.map((h) => (
                <th key={h.label} className={h.className}>{h.visible ? h.label : <span className="sr-only">{h.label}</span>}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body}
          </tbody>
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

function flaggedKeys(compare: GroupedComparison): Set<string> {
  const keys = new Set<string>();
  for (const g of compare.groups) {
    for (const r of g.rows) if (!isRescued(r) && rowProblem(r)) keys.add(`row:${r.member.externalId}`);
    for (const w of g.unlisted) if (unlistedProblem(w)) keys.add(`unlisted:${w.workId}`);
  }
  return keys;
}

export function SeriesComparison({ compare, followed, merges = [], initialOpenKey = null }: {
  compare: GroupedComparison; followed: boolean; merges?: MergePreview[]; initialOpenKey?: string | null;
}) {
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const toggle = (workId: number) => setFolded((prev) => {
    const next = new Set(prev);
    if (!next.delete(workId)) next.add(workId);
    return next;
  });
  const [openKey, setOpenKey] = useState<string | null>(initialOpenKey);
  useEffect(() => {
    setOpenKey((cur) => (cur != null && !flaggedKeys(compare).has(cur) ? null : cur));
  }, [compare]);
  const dismissed = compare.groups.flatMap((g) => g.rows.filter((r) => r.kind === "dismissed").map((row) => ({ row, group: g })));
  const pairable = compare.groups.flatMap((g) => g.rows)
    .filter((r) => r.kind === "missing" || r.kind === "dismissed").map((r) => r.member);
  const panel: Panel = { openKey, onToggle: (key) => setOpenKey((cur) => (cur === key ? null : key)), pairable, merges };
  return (
    <section className="mb-6" aria-label="Compared with Hardcover">
      {shownGroups(compare).map((g) => <GroupTable key={groupKey(g)} group={g} followed={followed} compare={compare} folded={folded} onToggle={toggle} panel={panel} />)}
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
