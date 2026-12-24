import { Link } from "react-router";
import type { CollectionListing, Story } from "../lib/collection-listing.server";
import { STATUS_LABEL } from "../lib/merge-entries";
import { HEADING } from "../lib/ui";
import { ActionButton, RemoveButton, SMALL_FIELD } from "./EditFields";
import { AddBox } from "./EditNames";

const LINK = "hover:text-orange-700 dark:hover:text-orange-400";
const MORE = "text-orange-600 hover:underline dark:text-orange-400";
const QUIET = "text-xs text-gray-500 dark:text-gray-400";

function StoryRow({ story: s, editing }: { story: Story; editing: boolean }) {
  return (
    <li className="flex items-start gap-2">
      <span className="w-10 shrink-0 text-right tabular-nums text-gray-500 dark:text-gray-400">{s.number != null ? `#${s.number}` : ""}</span>
      <span className="min-w-0 flex-1">
        {s.workId != null ? <Link to={`/works/${s.workId}`} className={LINK}>{s.title}</Link> : s.title}
        {s.byline ? <span className={`${QUIET} ml-1.5`}>{s.byline}</span> : null}
      </span>
      {s.status ? <span className={`${QUIET} shrink-0 leading-5`}>{STATUS_LABEL[s.status]}</span> : null}
      {editing && s.workId == null ? <ActionButton label={`Add ${s.title} to library`} fields={{ intent: "add_story_to_library", key: s.key }}>Add to library</ActionButton> : null}
      {editing ? <span className="-my-px shrink-0"><RemoveButton label={`Take ${s.title} off the list`} fields={{ intent: "remove_story", key: s.key }} /></span> : null}
    </li>
  );
}

/** The books and stories a collection holds. In the Edit view they can be changed; `bookNames` are the library books to suggest. */
export function CollectionBooks({ workId, listing: { stories, unlisted, lists }, editing, bookNames }: {
  workId: number; listing: CollectionListing; editing: boolean; bookNames: string[];
}) {
  const [total, owned] = [stories.length + unlisted, stories.filter((s) => s.workId != null).length];
  return (
    <section aria-labelledby="collection-contents" className="max-w-[590px] text-sm">
      <h2 id="collection-contents" className={HEADING}>What&apos;s in it</h2>
      {total ? (
        <p className={`${QUIET} -mt-1 mb-2`}>{total} {total === 1 ? "story" : "stories"}{owned ? ` · ${owned} also in your library` : ""}</p>
      ) : (
        <p className="text-gray-500 dark:text-gray-400">
          Nothing listed yet.{editing ? null : <> <Link to="?edit=1#field-contents" replace className={MORE}>Add what&apos;s in it</Link></>}
        </p>
      )}
      <ul className="space-y-1">{stories.map((s) => <StoryRow key={s.key} story={s} editing={editing} />)}</ul>
      {unlisted ? <p className={`${QUIET} mt-1.5`}>{unlisted} more on a Hardcover list that isn&apos;t loaded. Its series page loads it.</p> : null}
      {editing ? (
        <>
          <ul className="mt-2">
            <AddBox id="field-contents" intent="add_story" label="Add a story or book" known={bookNames} newLabel="Add as a story" knownLabel="Add your book" boxClass="w-64">
              <input name="position" inputMode="decimal" aria-label="Number in the collection" placeholder="#" autoComplete="off" className={`${SMALL_FIELD} w-12`} />
            </AddBox>
          </ul>
          {lists.map((l) => (
            <p key={l.seriesId} className="mt-2">
              <Link to={`/series/${l.seriesId}?contents=${workId}`} className={MORE}>Pick from {l.seriesName}</Link>
            </p>
          ))}
        </>
      ) : null}
    </section>
  );
}
