import { useFetcher } from "react-router";
import { Button } from "./Button";
import { Input } from "./Input";
import { SaveFeedback, type SaveResult } from "./NoteField";

/** Where the user is in a season: the last episode watched. The + button is for having just watched one more. */
export function Bookmark({ last, of, action, compact }: { last: number | null; of: number | null; action?: string; compact?: boolean }) {
  const fetcher = useFetcher<SaveResult>();
  const next = (last ?? 0) + 1;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-600 dark:text-gray-300">
      <fetcher.Form method="post" action={action} className="flex items-center gap-2">
        <input type="hidden" name="intent" value="set_episode" />
        <label className="flex items-center gap-2">
          {compact ? "Episode" : "Last episode watched"}
          <Input
            key={last ?? ""} name="episode" defaultValue={last ?? ""} inputMode="numeric" autoComplete="off" aria-label="Last episode watched" className="w-16"
            onBlur={(e) => { if (e.currentTarget.value.trim() !== String(last ?? "")) fetcher.submit(e.currentTarget.form); }}
          />
        </label>
        {of !== null ? <span className="tabular-nums">of {of}</span> : null}
      </fetcher.Form>
      {of === null || next <= of ? (
        <fetcher.Form method="post" action={action}>
          <input type="hidden" name="intent" value="set_episode" />
          <Button type="submit" name="episode" value={String(next)} variant="secondary" size="sm">Watched episode {next}</Button>
        </fetcher.Form>
      ) : null}
      <SaveFeedback fetcher={fetcher} />
    </div>
  );
}
