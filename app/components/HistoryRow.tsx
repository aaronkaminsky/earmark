import { type FormEvent, useState } from "react";
import { useFetcher } from "react-router";
import { SERVICES, type Service } from "../lib/history";
import type { ReviewRow } from "../lib/history-page.server";
import { formatReadDate } from "../lib/read-date";
import { statusWord } from "../lib/status-label";
import { cn } from "../lib/cn";
import { TEXT_BUTTON } from "../lib/ui";
import type { historyAction } from "../lib/history-route.server";
import type { ScreenHit } from "../providers/types";
import { Button } from "./Button";
import { CoverThumb } from "./CoverThumb";
import { Input } from "./Input";
import { Select } from "./Select";

const QUIET = "text-gray-500 dark:text-gray-400";
/** `Select` sets its own height and padding, so these have to insist. */
const SMALL = "min-h-0! px-2! py-1! text-xs!";
const HISTORY_STATUSES = ["read", "abandoned", "in_progress", "want_to_read"];

/** The status it would be added with. Something in the library keeps its own, unless the user marks it watched. */
function StatusPick({ label, status, here, finish, onPick, onFinish }: {
  label: string; status: string; here: string | null; finish: boolean; onPick: (status: string) => void; onFinish: (on: boolean) => void;
}) {
  if (here === "read" || here === "excluded") return <span className={QUIET}>In your library: {statusWord(here, "tv", "title")}</span>;
  if (here) {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <span className={!finish && status === "read" ? "text-amber-700 dark:text-amber-400" : QUIET}>
          In your library: {statusWord(here, "tv", "title")}{finish ? ", will be marked watched" : status === "read" ? ", but watched here" : ""}
        </span>
        <Button type="button" variant="secondary" size="sm" aria-label={finish ? `Keep ${label} as it is` : `Mark ${label} watched`} onClick={() => onFinish(!finish)}>{finish ? "Keep as it is" : "Mark it watched"}</Button>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2">
      <Select value={status} onChange={(e) => onPick(e.target.value)} aria-label={`Status of ${label}`} className={SMALL}>
        {HISTORY_STATUSES.map((s) => <option key={s} value={s}>{statusWord(s, "tv", "title")}</option>)}
      </Select>
      {status === "abandoned" ? <Button type="button" variant="secondary" size="sm" aria-label={`Pick up ${label} again`} onClick={() => onPick("in_progress")}>Pick up again</Button> : null}
    </span>
  );
}

/** Choosing another film or show: what the lookup found besides, and a search. */
function FindMatch({ row, onMatch, busy }: { row: ReviewRow; onMatch: (h: ScreenHit) => void; busy: boolean }) {
  const search = useFetcher<typeof historyAction>();
  const [q, setQ] = useState(row.name);
  const hits = search.data && "hits" in search.data ? search.data.hits : row.others;
  const run = (e: FormEvent) => {
    e.preventDefault();
    search.submit({ intent: "find", q }, { method: "post" });
  };
  return (
    <div role="group" aria-label={`Find ${row.name}`} className="mt-2 space-y-2">
      <form onSubmit={run} className="flex gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Film or show" className="min-w-0 flex-1" />
        <Button type="submit" variant="secondary" disabled={search.state !== "idle" || !q.trim()}>{search.state === "idle" ? "Search" : "Searching…"}</Button>
      </form>
      {search.data && "error" in search.data ? <p role="alert" className="text-xs text-red-700 dark:text-red-400">{search.data.error}</p> : null}
      {search.data && "hits" in search.data && !hits.length ? <p role="status" className={cn("text-xs", QUIET)}>Nothing found. Try fewer words.</p> : null}
      <ul className="divide-y divide-gray-100 dark:divide-gray-800">
        {hits.map((h) => (
          <li key={`${h.kind} ${h.id}`} className="flex items-center gap-3 py-2">
            <CoverThumb coverUrl={h.posterUrl} mediaType={h.kind} />
            <span className="min-w-0 flex-1">{h.title} <span className={QUIET}>{[h.kind === "tv" ? "TV" : "Film", h.year].filter(Boolean).join(" · ")}</span></span>
            <Button type="button" variant="secondary" size="sm" disabled={busy} aria-label={`Match to ${h.title}${h.year ? `, ${h.year}` : ""}, ${h.kind === "tv" ? "TV" : "film"}`} onClick={() => onMatch(h)}>This one</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One title: what it was matched to, what adding it would record, and ways to change either. */
export function HistoryRow({ service, row, ticked, onTick, onMatched }: { service: Service; row: ReviewRow; ticked: boolean; onTick: (on: boolean) => void; onMatched: () => void }) {
  const save = useFetcher<typeof historyAction>();
  const [finding, setFinding] = useState(false);
  const id = String(row.id);
  const choose = (fields: Record<string, string>) => save.submit({ intent: "choose", id, ...fields }, { method: "post" });
  const match = (h: ScreenHit) => {
    onMatched();
    setFinding(false);
    save.submit({ intent: "match", id, kind: h.kind, tmdbId: String(h.id) }, { method: "post" });
  };
  const m = row.match;
  const near = m || finding ? null : row.others[0];
  const canAdd = !!row.film || row.seasons.some((s) => !s.off);
  return (
    <li className="flex gap-3 py-3">
      <input type="checkbox" checked={ticked && canAdd} disabled={!canAdd} onChange={(e) => onTick(e.target.checked)} aria-label={`Add ${row.name}`} className="mt-1 h-4 w-4 shrink-0 accent-orange-600" />
      <CoverThumb coverUrl={m?.posterUrl ?? null} mediaType={m?.kind ?? "movie"} />
      <div className="min-w-0 flex-1 space-y-1 text-sm">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{m?.title ?? row.name}</span>
          {m ? <span className={QUIET}>{[m.kind === "tv" ? "TV" : "Film", m.year].filter(Boolean).join(" · ")}</span> : null}
          {m?.guess || m?.check ? <span className="text-amber-700 dark:text-amber-400">{m.guess ? "Is this it? Tick it if so" : "Check this"}</span> : null}
          {row.also ? <span className={QUIET}>Also on another profile</span> : null}
        </p>
        {m && m.title !== row.name ? <p className={cn("text-xs", QUIET)}>{SERVICES[service].name} calls it {row.name}</p> : null}
        {m ? null : <p className={QUIET}>{formatReadDate(row.last)}</p>}
        {near ? (
          <p className="flex flex-wrap items-center gap-2">
            Perhaps {near.title} <span className={QUIET}>{[near.kind === "tv" ? "TV" : "Film", near.year].filter(Boolean).join(" · ")}</span>
            <Button type="button" variant="secondary" size="sm" disabled={save.state !== "idle"} aria-label={`Yes, ${row.name} is ${near.title}`} onClick={() => match(near)}>This one</Button>
          </p>
        ) : null}
        {row.film ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className={QUIET}>{formatReadDate(row.film.last)}{row.film.times > 1 ? `, watched ${row.film.times} times` : ""}</span>
            <StatusPick label={row.name} status={row.film.status} here={row.film.here} finish={row.film.finish} onPick={(status) => choose({ status })} onFinish={(on) => choose({ finish: on ? "1" : "0" })} />
          </div>
        ) : null}
        {row.seasons.length ? (
          <ul className="space-y-1">
            {row.seasons.map((s) => (
              <li key={s.number} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <label className="flex items-center gap-2">
                  {row.seasons.length > 1 ? <input type="checkbox" checked={!s.off} onChange={(e) => choose({ season: String(s.number), off: e.target.checked ? "0" : "1" })} aria-label={`Include season ${s.number} of ${row.name}`} className="h-3.5 w-3.5 accent-orange-600" /> : null}
                  Season {s.number}
                </label>
                <span className={cn("tabular-nums", QUIET)}>
                  {s.of === null ? `${s.watched} episodes` : `${s.watched} of ${s.of} episodes`}
                  {s.status !== "read" && s.stoppedAt ? `, stopped at ${s.stoppedAt}` : ""} · {formatReadDate(s.last)}
                </span>
                {s.off ? <span className={QUIET}>Left out</span>
                  : <StatusPick label={`season ${s.number} of ${row.name}`} status={s.status} here={s.here} finish={s.finish} onPick={(status) => choose({ season: String(s.number), status })}
                    onFinish={(on) => choose({ season: String(s.number), finish: on ? "1" : "0" })} />}
              </li>
            ))}
          </ul>
        ) : null}
        {row.unplaced.map((label) => (
          <label key={label} className="flex flex-wrap items-center gap-2 text-amber-700 dark:text-amber-400">
            {label ? `“${label}” isn't a season TMDB lists.` : `${SERVICES[service].name} doesn't say which season this was.`}
            <Select value="" onChange={(e) => choose({ label, season: e.target.value })} aria-label={`Season for ${label || "the rest"} of ${row.name}`} className={SMALL}>
              <option value="">Left out</option>
              {row.places.map((n) => <option key={n} value={n}>It's season {n}</option>)}
            </Select>
          </label>
        ))}
        {save.data && "error" in save.data ? <p role="alert" className="text-xs text-red-700 dark:text-red-400">{save.data.error}</p> : null}
        <div className="flex flex-wrap gap-x-4 text-xs">
          {m?.kind === "tv" ? (
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={row.follow} onChange={(e) => choose({ follow: e.target.checked ? "1" : "0" })} aria-label={`Follow ${row.name}`} className="h-3.5 w-3.5 accent-orange-600" /> Follow
            </label>
          ) : null}
          <button type="button" aria-expanded={finding} onClick={() => setFinding(!finding)} aria-label={`${m ? "Change the match of" : "Search for"} ${row.name}`} className={TEXT_BUTTON}>
            {finding ? "Close" : m ? "Change match" : "Search for it"}
          </button>
        </div>
        {finding ? <FindMatch row={row} onMatch={match} busy={save.state !== "idle"} /> : null}
      </div>
    </li>
  );
}
