import { Form, Link } from "react-router";
import { groupKey, markReadUpTo } from "../lib/series-bulk";
import type { CompareRow, LibraryWork } from "../lib/series-compare";
import { isCollection } from "../lib/series-contents";
import { isGrouped } from "../lib/series-groups";
import type { GroupedRows } from "../lib/series-standing";
import { statusLabel } from "../lib/status-label";
import { Button } from "./Button";
import { AddForm, KindForm, StatusForm, WorkControls } from "./SeriesRowForms";

export type Contents = { count: number; onOpen: () => void };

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

/** Lets the user mark an owned or assumed book outside the main group as a story collection, or say it is not one. */
function CollectionToggle({ row }: { row: CompareRow }) {
  if ((row.kind !== "owned" && row.kind !== "assumed") || !isGrouped(row.member)) return null;
  const m = row.member;
  if (m.group === "main") return null;
  const on = isCollection(row.work, m);
  return (
    <Form method="post" preventScrollReset>
      <input type="hidden" name="intent" value="compare_collection" />
      <input type="hidden" name="workId" value={row.work.workId} />
      <input type="hidden" name="on" value={on ? "0" : "1"} />
      <Button type="submit" variant="secondary" size="sm">{on ? "Not a collection" : "Treat as a collection"}</Button>
    </Form>
  );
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

export function MenuItems({ row, group, followed, contents, keepIn }: {
  row: CompareRow; group: GroupedRows; followed: boolean; contents: Contents | null; keepIn: LibraryWork[];
}) {
  switch (row.kind) {
    case "owned":
      return (
        <>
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
