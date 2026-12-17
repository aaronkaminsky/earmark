import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Form, Link, useFetcher, useLocation } from "react-router";
import type { CompareRow, LibraryWork } from "../lib/series-compare";
import { LIBRARY_STATUSES } from "../lib/library-status";
import { groupKey, markReadUpTo, missingMembers } from "../lib/series-bulk";
import { contentsWork, holdingCollections } from "../lib/series-contents";
import type { GroupedMember } from "../lib/series-groups";
import { groupLabel, placeUnlisted, rowNumber, type GroupedComparison, type GroupedRows } from "../lib/series-standing";
import { KIND_LABEL, SERIES_KINDS } from "../lib/series-kinds";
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

/** The kind a book has in this series; empty clears it back to where Hardcover would put it. */
export function KindForm({ work }: { work: Pick<LibraryWork, "workId" | "title" | "kind"> }) {
  return (
    <Form method="post" preventScrollReset className="flex items-center gap-1">
      <input type="hidden" name="intent" value="set_kind" />
      <input type="hidden" name="workId" value={work.workId} />
      <Select name="kind" defaultValue={work.kind ?? ""} aria-label={`Kind of ${work.title}`}>
        <option value="">Not set</option>
        {SERIES_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
      </Select>
      <Button type="submit" variant="secondary" size="sm" aria-label={`Set kind of ${work.title}`}>Set</Button>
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

function StatusForm({ work }: { work: LibraryWork }) {
  return (
    <Form method="post" preventScrollReset className="flex flex-wrap items-center gap-1">
      <input type="hidden" name="intent" value="compare_status" />
      <input type="hidden" name="workId" value={work.workId} />
      <Select name="status" defaultValue={work.status ?? "want_to_read"} aria-label={`Change status of ${work.title}`}>
        {LIBRARY_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
      </Select>
      <Button type="submit" variant="secondary" size="sm" aria-label={`Save status of ${work.title}`}>Save</Button>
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

function contentCandidates(rows: CompareRow[], work: LibraryWork): CompareRow[] {
  return rows.filter((r) => r.kind !== "typed" && !isRescued(r) && contentsWork(r)?.workId !== work.workId);
}

function contentsCount(work: LibraryWork, compare: GroupedComparison): number {
  const ticked = compare.contents[work.workId] ?? [];
  const ids = new Set(compare.groups.flatMap((g) => contentCandidates(g.rows, work).map((r) => r.member.externalId)));
  return ticked.filter((id) => ids.has(id)).length + (compare.stories[work.workId]?.length ?? 0);
}

type Item = { key: string; title: string; number: number | null; kind: "book" | "saved" | "new"; bookId?: string };
type AddedStory = { key: string; title: string; position: number | null };

const byNumberThenTitle = (a: Item, b: Item) =>
  (a.number ?? Infinity) - (b.number ?? Infinity) || a.title.localeCompare(b.title);

/** The message a failed compare action left in the URL it redirected to, or null after a success. */
export function compareErrorFrom(search: string): string | null {
  return new URLSearchParams(search).get("compareError") || null;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((k) => b.has(k));
}

const legendClass = "text-xs font-semibold text-gray-900 dark:text-gray-100";

function ListItem({ item, checked, onToggle }: { item: Item; checked: boolean; onToggle: () => void }) {
  return (
    <label className="flex items-center gap-2 py-0.5">
      <input
        type="checkbox" checked={checked} onChange={onToggle}
        {...(item.kind === "book" ? { name: "bookId", value: item.bookId } : {})}
      />
      <span>
        <span className="tabular-nums text-gray-500 dark:text-gray-400">{item.number ?? "—"}</span> {item.title}
        {item.kind === "book" ? null : <> <Grey>· not in Hardcover's list</Grey></>}
      </span>
    </label>
  );
}

/**
 * Which of the series' books a collection holds, in a modal dialog. Typed stories are listed with
 * the books, ticked; nothing is stored until Save, and each opening starts from the saved state.
 */
export function ContentsDialog({ work, compare, open, onClose }: {
  work: LibraryWork; compare: GroupedComparison; open: boolean; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const nextKey = useRef(0);
  const saved = compare.stories[work.workId] ?? [];
  const initial = () => new Set([
    ...(compare.contents[work.workId] ?? []).map((id) => `book:${id}`), ...saved.map((st) => `story:${st.id}`),
  ]);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(initial);
  const [added, setAdded] = useState<AddedStory[]>([]);
  const [number, setNumber] = useState("");
  const [title, setTitle] = useState("");
  const [asking, setAsking] = useState<"remove" | "discard" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const fetcher = useFetcher();
  const { search } = useLocation();
  const sent = useRef(false);
  const busy = fetcher.state !== "idle";

  const reset = () => { setTicked(initial()); setAdded([]); setNumber(""); setTitle(""); setAsking(null); setFailure(null); };
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) { reset(); dialog.showModal(); }
    else if (!open && dialog.open) dialog.close();
  }, [open]);
  useEffect(() => {
    if (fetcher.state !== "idle" || !sent.current) return;
    sent.current = false;
    const error = compareErrorFrom(search);
    if (error) { setFailure(error); setAsking(null); }
    else ref.current?.close();
  }, [fetcher.state, search]);

  const escape = useRef<() => void>(() => {});
  escape.current = () => requestClose();
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || !ref.current?.open) return;
      e.preventDefault();
      escape.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);

  const ownerGroup = compare.groups.find((g) => g.rows.some((r) => contentsWork(r)?.workId === work.workId));
  const groupItems = (g: GroupedRows): Item[] => {
    const books = contentCandidates(g.rows, work).map((r): Item => ({
      key: `book:${r.member.externalId}`, title: r.member.title, kind: "book", bookId: r.member.externalId,
      number: (isGrouped(r.member) ? r.member.groupPosition : null) ?? r.member.position ?? null,
    }));
    if (g !== ownerGroup) return books;
    const typed: Item[] = [
      ...saved.map((st): Item => ({ key: `story:${st.id}`, title: st.title, number: st.position, kind: "saved" })),
      ...added.map((st): Item => ({ key: st.key, title: st.title, number: st.position, kind: "new" })),
    ];
    return [...books, ...typed].sort(byNumberThenTitle);
  };
  const shown = compare.groups.map((g) => ({ g, items: groupItems(g) }));
  const everyTitle = shown.flatMap(({ items }) => items.map((i) => i.title.trim().toLowerCase()));

  const changed = added.length > 0 || !sameSet(ticked, initial());
  const removing = saved.filter((st) => !ticked.has(`story:${st.id}`));
  const toggle = (key: string) => {
    setAsking(null);
    setTicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };
  const requestClose = () => {
    if (busy) return;
    if (changed) setAsking("discard");
    else ref.current?.close();
  };
  const addStory = () => {
    const name = title.trim();
    if (!name || everyTitle.includes(name.toLowerCase())) return;
    const parsed = number.trim() === "" ? null : Number(number);
    const key = `new:${nextKey.current++}`;
    setAdded((prev) => [...prev, { key, title: name, position: parsed !== null && Number.isFinite(parsed) ? parsed : null }]);
    setTicked((prev) => new Set(prev).add(key));
    setNumber("");
    setTitle("");
    setAsking(null);
  };
  const onEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    addStory();
  };
  const renderItems = (items: Item[]) => items.map((item) => (
    <ListItem key={item.key} item={item} checked={ticked.has(item.key)} onToggle={() => toggle(item.key)} />
  ));
  const removeNames = removing.map((st) => st.title);
  const many = removeNames.length > 1;
  const removeList = many ? `${removeNames.slice(0, -1).join(", ")} and ${removeNames.at(-1)}` : removeNames[0];

  return (
    <dialog
      ref={ref}
      onCancel={(e) => { e.preventDefault(); requestClose(); }}
      onClose={() => {
        ref.current?.closest("td")?.querySelector<HTMLElement>("details[data-row-menu] > summary")?.focus({ preventScroll: true });
        onClose();
      }}
      onClick={(e) => { if (e.target === e.currentTarget) requestClose(); }}
      aria-labelledby={`contents-title-${work.workId}`}
      className="m-auto max-h-[85vh] w-[min(36rem,calc(100vw-2rem))] rounded-lg border border-gray-200 bg-white p-0 text-left text-sm text-gray-900 shadow-xl backdrop:bg-black/40 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
    >
      <fetcher.Form
        method="post" preventScrollReset className="space-y-2 p-4"
        onSubmit={(e) => {
          if (removing.length && asking !== "remove") {
            e.preventDefault();
            setAsking("remove");
            return;
          }
          sent.current = true;
          setFailure(null);
        }}
      >
        <input type="hidden" name="intent" value="compare_contents" />
        <input type="hidden" name="workId" value={work.workId} />
        {removing.map((st) => <input key={st.id} type="hidden" name="storyRemove" value={st.id} />)}
        {added.filter((st) => ticked.has(st.key)).map((st) => (
          <span key={st.key}>
            <input type="hidden" name="storyTitle" value={st.title} />
            <input type="hidden" name="storyPosition" value={st.position ?? ""} />
          </span>
        ))}
        <h2 id={`contents-title-${work.workId}`} className="text-base font-semibold">What's in {work.title}?</h2>
        {failure ? <p role="alert" className="text-sm text-red-600 dark:text-red-400">{failure}</p> : null}
        {shown.filter(({ g }) => g.kind !== "main").map(({ g, items }) => (
          <fieldset key={groupKey(g)}>
            <legend className={legendClass}>{groupLabel(g)}</legend>
            {renderItems(items)}
          </fieldset>
        ))}
        {shown.filter(({ g }) => g.kind === "main").map(({ g, items }) => (
          <details key="main">
            <summary className={`cursor-pointer ${legendClass}`}>{groupLabel(g)}</summary>
            {renderItems(items)}
          </details>
        ))}
        <div className="flex items-center gap-1 py-0.5">
          <Input
            type="number" step="any" placeholder="#" className="w-16" aria-label="New story number"
            value={number} onChange={(e) => setNumber(e.target.value)} onKeyDown={onEnter}
          />
          <Input
            placeholder="Story title" aria-label="New story title"
            value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={onEnter}
          />
          <Button type="button" variant="secondary" size="sm" onClick={addStory}>Add</Button>
        </div>
        {asking === "remove" ? (
          <div role="alert" className="space-y-2 rounded-md border border-amber-300 p-2">
            <p>
              Remove {removeList}? {many ? "They aren't" : "It isn't"} in Hardcover's list, so {many ? "they" : "it"} will be gone, not just unticked.
            </p>
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={busy}>Remove and save</Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => setAsking(null)}>Back</Button>
            </div>
          </div>
        ) : asking === "discard" ? (
          <div role="alert" className="space-y-2 rounded-md border border-amber-300 p-2">
            <p>Discard your changes?</p>
            <div className="flex gap-2">
              <Button type="button" size="sm" onClick={() => ref.current?.close()}>Discard</Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => setAsking(null)}>Keep editing</Button>
            </div>
          </div>
        ) : (
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>Save</Button>
            <Button type="button" variant="secondary" size="sm" onClick={requestClose}>Cancel</Button>
          </div>
        )}
      </fetcher.Form>
    </dialog>
  );
}

type Contents = { count: number; onOpen: () => void };

function ContentsButton({ contents }: { contents: Contents }) {
  return (
    <Button
      type="button" variant="secondary" size="sm"
      onClick={(e) => { e.currentTarget.closest("details")!.open = false; contents.onOpen(); }}
    >
      Contents… ({contents.count})
    </Button>
  );
}

/** Lets the user mark an owned or assumed book outside the main group as a story collection, or undo that. */
function CollectionToggle({ row }: { row: CompareRow }) {
  if ((row.kind !== "owned" && row.kind !== "assumed") || !isGrouped(row.member)) return null;
  const m = row.member;
  if (m.group === "main" || m.compilation || m.anthology) return null;
  const on = row.work.collection;
  return (
    <Form method="post" preventScrollReset>
      <input type="hidden" name="intent" value="compare_collection" />
      <input type="hidden" name="workId" value={row.work.workId} />
      <input type="hidden" name="on" value={on ? "0" : "1"} />
      <Button type="submit" variant="secondary" size="sm">{on ? "Not a collection" : "Treat as a collection"}</Button>
    </Form>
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

function MarkReadUpTo({ row, group }: { row: CompareRow; group: GroupedRows }) {
  const works = markReadUpTo(group, row.member.externalId);
  if (!works?.length) return null;
  return (
    <details>
      <summary className="cursor-pointer text-xs text-gray-600 dark:text-gray-300">Mark read up to here…</summary>
      <Form method="post" preventScrollReset className="mt-1 max-w-xs space-y-1 text-xs">
        <input type="hidden" name="intent" value="compare_mark_read" />
        <input type="hidden" name="group" value={groupKey(group)} />
        <input type="hidden" name="bookId" value={row.member.externalId} />
        <p>These {works.length} books will be marked read:</p>
        <ul className="list-disc pl-4">{works.map((w) => <li key={w.workId}>{w.title}</li>)}</ul>
        <Button type="submit" variant="secondary" size="sm">Mark {works.length} read</Button>
      </Form>
    </details>
  );
}

function MenuItems({ row, group, followed, contents, keepIn }: {
  row: CompareRow; group: GroupedRows; followed: boolean; contents: Contents | null; keepIn: LibraryWork[];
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
          <StatusForm work={row.work} />
          <MarkReadUpTo row={row} group={group} />
          <WorkControls work={row.work} />
          <KindForm work={row.work} />
          {keepIn.map((c) => <KeepOnly key={c.workId} work={row.work} collection={c} />)}
          {contents ? <ContentsButton contents={contents} /> : null}
          <CollectionToggle row={row} />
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
          <StatusForm work={row.work} />
          <MarkReadUpTo row={row} group={group} />
          <WorkControls work={row.work} />
          <KindForm work={row.work} />
          {keepIn.map((c) => <KeepOnly key={c.workId} work={row.work} collection={c} />)}
          {contents ? <ContentsButton contents={contents} /> : null}
          <CollectionToggle row={row} />
        </>
      );
    case "duplicate":
      return (
        <>
          {row.works.map((w) => (
            <div key={w.workId} className="space-y-1">
              <Link to={`/works/${w.workId}`} className="block hover:text-orange-600 dark:hover:text-orange-400">Open {w.title}</Link>
              <StatusForm work={w} />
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

/** A row; a collection's also holds its Contents dialog. */
function MemberRow({ row, group, followed, compare, fold }: {
  row: CompareRow; group: GroupedRows; followed: boolean; compare: GroupedComparison; fold: Fold | null;
}) {
  const [open, setOpen] = useState(false);
  const m = isGrouped(row.member) ? row.member : null;
  const collection = contentsWork(row);
  const contents: Contents | null = collection ? { count: contentsCount(collection, compare), onOpen: () => setOpen(true) } : null;
  const nested = isNested(row);
  return (
    <>
      <tr id={nested ? nestedRowId(row) : undefined} className="border-t border-gray-100 align-top dark:border-gray-800">
        <td className="py-1 pr-2 text-gray-500 dark:text-gray-400">{m ? rowNumber(row) ?? "" : ""}</td>
        <td className={nested ? "py-1 border-l-2 border-orange-300 pl-2" : "py-1"}>
          <TitleCell row={row} />{m?.tags.map((t, i) => <Tag key={`${i}:${t}`}>{t}</Tag>)}
          {fold ? <FoldToggle fold={fold} /> : null}
        </td>
        <td className="py-1"><StatusCell row={row} /></td>
        <td className="py-1 text-right">
          {hasMenu(row) ? (
            <RowMenu label={`Actions for ${row.member.title}`}>
              <MenuItems row={row} group={group} followed={followed} contents={contents} keepIn={holdingCollections(compare, row)} />
              {isShown(row) ? <HideAgain row={row} /> : null}
            </RowMenu>
          ) : null}
          {collection ? <ContentsDialog work={collection} compare={compare} open={open} onClose={() => setOpen(false)} /> : null}
        </td>
      </tr>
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
              <KindForm work={w} />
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

/** A book Hardcover doesn't list that the user gave a kind, shown in its group. */
function UnlistedRow({ work: w }: { work: LibraryWork }) {
  return (
    <tr className="border-t border-gray-100 align-top dark:border-gray-800">
      <td className="py-1 pr-2 text-gray-500 dark:text-gray-400">{w.position ?? ""}</td>
      <td className="py-1">
        <Link to={`/works/${w.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link>
        <Tag>not in Hardcover's list</Tag>
      </td>
      <td className="py-1"><StatusBadge work={w} /></td>
      <td className="py-1 text-right">
        <RowMenu label={`Actions for ${w.title}`}>
          <PositionForm work={w} />
          <KindForm work={w} />
          <RemoveForm work={w} />
        </RowMenu>
      </td>
    </tr>
  );
}

function GroupTable({ group, followed, compare, folded, onToggle }: {
  group: GroupedRows; followed: boolean; compare: GroupedComparison;
  folded: ReadonlySet<number>; onToggle: (workId: number) => void;
}) {
  const heading = groupLabel(group);
  const rows = group.rows.filter((r) => r.kind !== "dismissed");
  const missing = missingMembers(group);
  // Books Hardcover doesn't list sit among the rows by number, not after them.
  const body = placeUnlisted(foldRows(rows, folded), (x) => x.row, group.unlisted).map((e) => e.kind === "unlisted"
    ? <UnlistedRow key={`unlisted-${e.work.workId}`} work={e.work} />
    : (
      <MemberRow
        key={e.item.row.member.externalId} row={e.item.row} group={group} followed={followed} compare={compare}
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
              <th className="w-12 py-1">#</th>
              <th className="py-1"><span className="sr-only">Title</span></th>
              <th className="w-24 py-1 sm:w-56"><span className="sr-only">Status</span></th>
              <th className="w-10 py-1"><span className="sr-only">Actions</span></th>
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
      {compare.groups.map((g) => <GroupTable key={groupKey(g)} group={g} followed={followed} compare={compare} folded={folded} onToggle={toggle} />)}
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
