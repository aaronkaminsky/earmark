import { type ChangeEvent, useMemo, useState } from "react";
import { useFetcher } from "react-router";
import { groupHistory, profilesOf, readNetflixCsv, type NetflixRow } from "../lib/netflix";
import type { action } from "../routes/_app.import_.netflix";
import { Button } from "./Button";
import { Select } from "./Select";

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** Choosing Netflix's file and whose viewing to take. The file is read here, and only that profile's titles are sent. */
export function HistoryLoad() {
  const fetcher = useFetcher<typeof action>();
  const [rows, setRows] = useState<NetflixRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState("");
  const profiles = useMemo(() => profilesOf(rows ?? []), [rows]);
  const found = useMemo(() => (rows && profile ? groupHistory(rows, profile) : null), [rows, profile]);
  const shows = found?.items.filter((i) => i.kind === "tv").length ?? 0;
  const sending = fetcher.state !== "idle";

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    setRows(null);
    setProfile("");
    setError(null);
    try {
      const read = readNetflixCsv(await file.text());
      if ("error" in read) setError(read.error);
      else if (!read.rows.length) setError("That file has no viewing in it.");
      else {
        setRows(read.rows);
        // With one profile there is nothing to choose.
        const all = profilesOf(read.rows);
        if (all.length === 1) setProfile(all[0].name);
      }
    } catch {
      setError("That file couldn't be read. Choose it again.");
    }
  }

  const failed = error ?? (fetcher.data && "error" in fetcher.data ? fetcher.data.error : null);
  return (
    <div className="max-w-xl space-y-3 text-sm">
      <label className="block">
        <span className="mb-1 block text-gray-600 dark:text-gray-300">
          Choose <code>ViewingActivity.csv</code> from the CONTENT_INTERACTION folder of your Netflix download.
        </span>
        <input type="file" accept=".csv,text/csv" onChange={onPick} aria-label="Netflix viewing file" className="block w-full text-sm file:mr-3 file:rounded-lg file:border file:border-gray-200 file:bg-white file:px-3 file:py-2 file:font-medium dark:file:border-gray-700 dark:file:bg-gray-900 dark:file:text-gray-100" />
      </label>
      {rows ? (
        <label className="flex items-center gap-2">
          Your profile
          <Select value={profile} onChange={(e) => setProfile(e.target.value)}>
            <option value="">Choose…</option>
            {profiles.map((p) => <option key={p.name} value={p.name}>{p.name} ({count(p.count, "row")})</option>)}
          </Select>
        </label>
      ) : null}
      {found ? (
        <>
          <p>
            {count(shows, "show")} and {count(found.items.length - shows, "film")}. Not counted: {count(found.extras, "trailer or clip", "trailers and clips")}, and {count(found.tooShort, "title")} watched for under 5 minutes.
          </p>
          <Button type="button" disabled={sending || !found.items.length} onClick={() => fetcher.submit({ intent: "load", items: JSON.stringify(found.items) }, { method: "post", action: "/import/netflix" })}>
            {sending ? "Loading…" : "Look these up"}
          </Button>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            The titles are looked up at TMDB, and nothing else from the file is sent there. Nothing joins your library until you add it on the next page.
          </p>
        </>
      ) : null}
      {failed ? <p role="alert" className="text-red-700 dark:text-red-400">{failed}</p> : null}
      <noscript><p>Loading a file needs JavaScript, because your browser reads it.</p></noscript>
    </div>
  );
}
