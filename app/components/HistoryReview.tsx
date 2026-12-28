import { useEffect, useState } from "react";
import { Form, Link, useFetcher, useRevalidator, useSubmit } from "react-router";
import { SERVICES, type Service } from "../lib/history";
import type { DoneRow, Tab } from "../lib/history-page.server";
import type { historyData } from "../lib/history-route.server";
import { cn } from "../lib/cn";
import { TEXT_BUTTON } from "../lib/ui";
import { Button } from "./Button";
import { HistoryLoad } from "./HistoryLoad";
import { HistoryRow } from "./HistoryRow";
import { PageHeader } from "./PageHeader";

const TAB_NAMES: Record<Tab, string> = { yours: "Probably yours", children: "Children's", barely: "Barely tried", unmatched: "Couldn't match", done: "Done" };
const ABOUT: Record<Tab, string> = {
  yours: "These are ticked already. Untick what someone else watched.",
  children: "Children's shows and animated family films. Tick any you watched yourself.",
  barely: "One episode, or part of a film. Tick any worth a record.",
  unmatched: "TMDB has no exact match, or no such season. Where there is a likely answer it is filled in: tick it if it's right. Otherwise search, or leave it out.",
  done: "What you have added and left out.",
};

function DoneList({ rows }: { rows: DoneRow[] }) {
  const fetcher = useFetcher();
  return (
    <ul className="divide-y divide-gray-100 dark:divide-gray-800">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
          <span className="min-w-0 flex-1">{r.href ? <Link to={r.href} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.name}</Link> : r.name}</span>
          <span className="text-gray-500 dark:text-gray-400">{r.added ? "Added" : "Left out"}</span>
          {r.added ? null : (
            <fetcher.Form method="post">
              <input type="hidden" name="intent" value="put_back" />
              <Button type="submit" name="id" value={r.id} variant="secondary" size="sm" aria-label={`Put back ${r.name}`}>Put back</Button>
            </fetcher.Form>
          )}
        </li>
      ))}
    </ul>
  );
}

const REFRESH_MS = 2000;

/** The review of one service's viewing history. */
export function HistoryReview({ service, page: p }: { service: Service; page: ReturnType<typeof historyData> }) {
  const submit = useSubmit();
  const bulk = useFetcher();
  const { revalidate } = useRevalidator();
  /** Ticks as pressed, ahead of the server's. */
  const [pressed, setPressed] = useState<Record<number, boolean>>({});
  const working = p.running && p.waiting > 0;
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => void revalidate(), REFRESH_MS);
    return () => clearInterval(t);
  }, [working, revalidate]);

  const canAdd = (r: (typeof p.rows)[number]) => !!r.film || r.seasons.some((s) => !s.off);
  const isTicked = (r: (typeof p.rows)[number]) => canAdd(r) && (pressed[r.id] ?? r.ticked);
  const setTicks = (ids: number[], on: boolean) => {
    setPressed((was) => ({ ...was, ...Object.fromEntries(ids.map((id) => [id, on])) }));
    const form = new FormData();
    form.set("intent", "tick");
    form.set("on", on ? "1" : "0");
    for (const id of ids) form.append("id", String(id));
    // A fetcher of its own for each, so that a quick second press doesn't cut the first short.
    submit(form, { method: "post", navigate: false, fetcherKey: `tick ${ids.join(" ")}` });
  };
  const ticked = p.rows.filter(isTicked);
  const left = p.rows.length - ticked.length;
  const at = (more: Record<string, string | number>) => `?${new URLSearchParams(Object.entries({ pile: p.tab, ...(p.year ? { year: p.year } : {}), ...more }).map(([k, v]) => [k, String(v)]))}`;

  return (
    <div>
      <PageHeader title={`${SERVICES[service].name} history`} action={p.total ? <span className="text-sm tabular-nums text-gray-500 dark:text-gray-400">{p.counts.done} of {p.total} decided</span> : null} />
      {p.waiting && !p.configured ? <p role="alert" className="mb-4 text-sm text-amber-700 dark:text-amber-400">Looking these up needs a TMDB key. Set <code>TMDB_TOKEN</code> in <code>.env</code> and restart.</p> : null}
      {p.waiting && p.configured ? (
        <p role="status" className="mb-4 text-sm text-gray-600 dark:text-gray-300">
          {p.running ? `Looking up titles: ${p.total - p.waiting} of ${p.total}. You can start on the ones below.` : `${p.waiting} titles are waiting for TMDB, which isn't answering. Reload this page in a minute.`}
        </p>
      ) : null}
      {!p.total ? <HistoryLoad service={service} /> : (
        <>
          <nav aria-label="Piles" className="mb-3 flex flex-wrap gap-2 text-sm">
            {(Object.keys(TAB_NAMES) as Tab[]).map((t) => (
              <Link key={t} to={`?pile=${t}`} aria-current={p.tab === t ? "page" : undefined} className={cn("rounded-full border px-3 py-1", p.tab === t
                ? "border-gray-800 bg-gray-800 font-semibold text-white dark:border-gray-100 dark:bg-gray-100 dark:text-gray-900"
                : "border-gray-200 bg-white hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:hover:bg-gray-800")}>
                {TAB_NAMES[t]} <span className="tabular-nums">{p.counts[t]}</span>
              </Link>
            ))}
          </nav>
          <p className="mb-3 text-sm text-gray-500 dark:text-gray-400">{ABOUT[p.tab]}</p>
          <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            {p.years.length > 1 ? (
              <Form method="get" className="flex items-center gap-2">
                <input type="hidden" name="pile" value={p.tab} />
                <label className="flex items-center gap-2">Last watched in
                  <select name="year" value={p.year} onChange={(e) => submit(e.currentTarget.form)} className="rounded-lg border border-gray-300 bg-white px-2 py-1 dark:border-gray-700 dark:bg-gray-900">
                    <option value="">any year</option>
                    {p.years.map((y) => <option key={y} value={y}>{y}</option>)}
                  </select>
                </label>
                <noscript><button type="submit">Show</button></noscript>
              </Form>
            ) : null}
            {p.rows.length ? (
              <>
                <button type="button" className={TEXT_BUTTON} onClick={() => setTicks(p.rows.filter(canAdd).map((r) => r.id), true)}>Tick all shown</button>
                <button type="button" className={TEXT_BUTTON} onClick={() => setTicks(p.rows.map((r) => r.id), false)}>Untick all shown</button>
              </>
            ) : null}
          </div>
          {p.tab === "done" ? <DoneList rows={p.done} /> : (
            <ul className="divide-y divide-gray-100 dark:divide-gray-800">
              {p.rows.map((r) => (
                <HistoryRow key={r.id} service={service} row={r} ticked={isTicked(r)} onTick={(on) => setTicks([r.id], on)}
                  onMatched={() => setPressed(({ [r.id]: _, ...rest }) => rest)} />
              ))}
            </ul>
          )}
          {!p.rows.length && !p.done.length ? <p className="py-6 text-sm text-gray-500 dark:text-gray-400">Nothing here.</p> : null}
          {p.pages > 1 ? (
            <nav aria-label="Pages" className="mt-3 flex items-center gap-4 text-sm">
              {p.page > 1 ? <Link to={at({ page: p.page - 1 })} className={TEXT_BUTTON}>Newer</Link> : null}
              <span className="tabular-nums text-gray-500 dark:text-gray-400">Page {p.page} of {p.pages}</span>
              {p.page < p.pages ? <Link to={at({ page: p.page + 1 })} className={TEXT_BUTTON}>Older</Link> : null}
            </nav>
          ) : null}
          {p.rows.length ? (
            <bulk.Form method="post" className="sticky bottom-16 mt-4 flex flex-wrap gap-3 border-t border-gray-200 bg-gray-50 py-3 md:bottom-0 dark:border-gray-800 dark:bg-gray-950">
              {p.rows.map((r) => <input key={r.id} type="hidden" name="shown" value={r.id} />)}
              {ticked.map((r) => <input key={r.id} type="hidden" name="ticked" value={r.id} />)}
              <Button type="submit" name="intent" value="add" disabled={!ticked.length || bulk.state !== "idle"}>Add {ticked.length} ticked</Button>
              <Button type="submit" name="intent" value="leave" variant="secondary" disabled={!left || bulk.state !== "idle"}>Leave out {left} unticked</Button>
            </bulk.Form>
          ) : null}
          <details className="mt-8 text-sm">
            <summary className="cursor-pointer text-gray-600 dark:text-gray-300">Load a newer file</summary>
            <div className="mt-3"><HistoryLoad service={service} /></div>
          </details>
        </>
      )}
    </div>
  );
}
