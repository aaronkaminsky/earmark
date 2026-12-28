import { type ChangeEvent, type ReactNode, useMemo, useState } from "react";
import { useFetcher } from "react-router";
import { SERVICES, type Service } from "../lib/history";
import type { historyAction } from "../lib/history-route.server";
import { groupHistory, profilesOf, readNetflixCsv, type HistoryItem, type NetflixRow } from "../lib/netflix";
import { groupPrime, readPrimeCsv, type PrimeRow } from "../lib/prime";
import { Button } from "./Button";
import { Select } from "./Select";

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const FILES: Record<Service, { which: ReactNode; extras: [string, string] }> = {
  netflix: { which: <><code>ViewingActivity.csv</code> from the CONTENT_INTERACTION folder of your Netflix download</>, extras: ["trailer or clip", "trailers and clips"] },
  prime: { which: <><code>Viewing History.csv</code> from your Amazon download</>, extras: ["promo, trailer or live stream", "promos, trailers and live streams"] },
};

type Read = { service: "netflix"; rows: NetflixRow[] } | { service: "prime"; rows: PrimeRow[] };
type Found = { items: HistoryItem[]; extras: number; tooShort: number };

/** Choosing a service's file, and at Netflix whose viewing to take. The file is read here, and only what the review needs is sent. */
export function HistoryLoad({ service }: { service: Service }) {
  const fetcher = useFetcher<typeof historyAction>();
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState("");
  const profiles = useMemo(() => (read?.service === "netflix" ? profilesOf(read.rows) : []), [read]);
  const found = useMemo((): Found | null => {
    if (read?.service === "prime") return groupPrime(read.rows);
    return read && profile ? groupHistory(read.rows, profile) : null;
  }, [read, profile]);
  const shows = found?.items.filter((i) => i.kind === "tv").length ?? 0;
  const sending = fetcher.state !== "idle";
  const { name, path } = SERVICES[service];

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    setRead(null);
    setProfile("");
    setError(null);
    try {
      const text = await file.text();
      const got = service === "netflix" ? { service, ...readNetflixCsv(text) } : { service, ...readPrimeCsv(text) };
      if ("error" in got) setError(got.error);
      else if (!got.rows.length) setError("That file has no viewing in it.");
      else {
        setRead(got);
        // With one profile there is nothing to choose.
        const all = got.service === "netflix" ? profilesOf(got.rows) : [];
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
        <span className="mb-1 block text-gray-600 dark:text-gray-300">Choose {FILES[service].which}.</span>
        <input type="file" accept=".csv,text/csv" onChange={onPick} aria-label={`${name} viewing file`} className="block w-full text-sm file:mr-3 file:rounded-lg file:border file:border-gray-200 file:bg-white file:px-3 file:py-2 file:font-medium dark:file:border-gray-700 dark:file:bg-gray-900 dark:file:text-gray-100" />
      </label>
      {profiles.length ? (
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
            {count(shows, "show")} and {count(found.items.length - shows, "film")}. Not counted: {count(found.extras, ...FILES[service].extras)}, and {count(found.tooShort, "title")} watched for under 5 minutes.
          </p>
          <Button type="button" disabled={sending || !found.items.length} onClick={() => fetcher.submit({ intent: "load", items: JSON.stringify(found.items) }, { method: "post", action: path })}>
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
