import { useEffect, useRef } from "react";
import { Link, useFetcher } from "react-router";
import type { CollectedIn } from "../lib/collected-in";
import { formatReadDate } from "../lib/read-date";
import type { Reading } from "../lib/read-dates.server";
import { Button } from "./Button";
import { Input } from "./Input";
import { SaveFeedback, type SaveResult } from "./NoteField";
import { PopPanel } from "./PopPanel";

const QUIET = "border-b border-dotted border-gray-400 text-gray-600 hover:text-orange-700 dark:text-gray-300 dark:hover:text-orange-400";

/** One date, or the offer to add the first: press it for a box that takes a year, a month or a day. */
function DateBox({ reading, watched }: { reading?: Reading; watched: boolean }) {
  const fetcher = useFetcher<SaveResult>();
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data && "ok" in fetcher.data && box.current) box.current.open = false;
  }, [fetcher.state, fetcher.data]);
  const shown = reading ? formatReadDate(reading.date) : "";
  return (
    <PopPanel
      ref={box} trigger={reading ? shown : watched ? "Add a date watched" : "Add a read date"} className="max-md:static"
      triggerClass={QUIET} panelClass="w-64 space-y-2"
    >
      <fetcher.Form method="post" className="space-y-2">
        {reading ? <input type="hidden" name="eventId" value={reading.id} /> : null}
        <label className="block text-xs text-gray-500 dark:text-gray-400">
          {watched ? "When you watched it" : "When you read it"}
          <Input key={shown} name="date" defaultValue={shown} placeholder="2024, Mar 2024 or Mar 12, 2024" className="mt-1 w-full" required />
        </label>
        <div className="flex gap-2">
          <Button type="submit" name="intent" value={reading ? "set_reading" : "add_reading"} size="sm">Save date</Button>
          {reading ? <Button type="submit" name="intent" value="remove_reading" formNoValidate variant="secondary" size="sm">Remove date</Button> : null}
        </div>
      </fetcher.Form>
      {fetcher.data && "error" in fetcher.data ? <SaveFeedback fetcher={fetcher} /> : null}
    </PopPanel>
  );
}

/** When a read book was read: its dates, or a way to add the first. `within` are the collections it was read as part of. */
export function ReadDates({ readings, within = [], watched = false }: { readings: Reading[]; within?: CollectedIn[]; watched?: boolean }) {
  const done = watched ? "Watched" : "Read";
  const fetcher = useFetcher<SaveResult>();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
      {within.length ? (
        <>
          <span>
            Read in {within.map((c, i) => (
              <span key={c.workId}>{i > 0 ? ", " : ""}<Link to={`/works/${c.workId}`} className="italic hover:text-orange-700 dark:hover:text-orange-400">{c.title}</Link></span>
            ))}
          </span>
          <span aria-hidden="true">·</span>
        </>
      ) : null}
      {readings.length ? <span>{done}</span> : <DateBox key="new" watched={watched} />}
      {readings.map((r) => <DateBox key={r.id} reading={r} watched={watched} />)}
      <span aria-hidden="true">·</span>
      <fetcher.Form method="post">
        <input type="hidden" name="intent" value="add_reading" />
        <button type="submit" className={QUIET}>{readings.length ? `${done} again` : `${done} today`}</button>
      </fetcher.Form>
      <SaveFeedback fetcher={fetcher} />
    </div>
  );
}
