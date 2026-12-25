import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useFetcher, useLocation } from "react-router";
import type { CompareRow, LibraryWork } from "../lib/series-compare";
import { contentsWork } from "../lib/series-contents";
import { groupKey } from "../lib/series-bulk";
import { isGrouped } from "../lib/series-groups";
import { isRescued } from "../lib/series-problems";
import { groupLabel, rowTitle, type GroupedComparison, type GroupedRows } from "../lib/series-standing";
import { Button } from "./Button";
import { Input } from "./Input";
import { Grey } from "./SeriesRowForms";

function contentCandidates(rows: CompareRow[], work: LibraryWork): CompareRow[] {
  return rows.filter((r) => r.kind !== "typed" && !isRescued(r) && contentsWork(r)?.workId !== work.workId);
}

export function contentsCount(work: LibraryWork, compare: GroupedComparison): number {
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
      key: `book:${r.member.externalId}`, title: rowTitle(r), kind: "book", bookId: r.member.externalId,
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
          <details key="main" open={g === ownerGroup}>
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
