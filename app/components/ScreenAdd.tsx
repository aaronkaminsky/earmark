import { Search } from "lucide-react";
import { useState } from "react";
import { Form, Link } from "react-router";
import type { ScreenAddData } from "../lib/screen-pages.server";
import { statusWord } from "../lib/status-label";
import { TEXT_BUTTON } from "../lib/ui";
import { Button } from "./Button";
import { Card } from "./Card";
import { CoverThumb } from "./CoverThumb";
import { EmptyState } from "./EmptyState";
import { Input } from "./Input";
import { Select } from "./Select";

export type ScreenAddResult = { error?: string; form?: "lookup" | "hand" };

const STATUSES = ["want_to_read", "in_progress", "read", "abandoned"] as const;
const QUIET = "text-gray-500 dark:text-gray-400";

function StatusSelect({ initial, className }: { initial: string; className?: string }) {
  return (
    <Select name="status" defaultValue={initial} aria-label="Status" className={className}>
      {STATUSES.map((s) => <option key={s} value={s}>{statusWord(s, "movie", "title")}</option>)}
    </Select>
  );
}

/** Where the user is in a show, asked once for the whole show. */
function ShowForm({ show, here }: { show: NonNullable<ScreenAddData["show"]>; here: string | null }) {
  const [through, setThrough] = useState(0);
  const [current, setCurrent] = useState(0);
  const [follow, setFollow] = useState<boolean | null>(null);
  const underway = current > through ? show.seasons.find((s) => s.number === current) : undefined;
  return (
    <Card className="mb-6">
      <Form method="post" aria-label={`Add ${show.title}`} className="space-y-4 text-sm">
        <input type="hidden" name="intent" value="add_show" />
        <input type="hidden" name="tmdbId" value={show.id} />
        <div>
          <h2 className="font-serif text-lg font-semibold">{show.title}</h2>
          <p className={QUIET}>{[show.year, `${show.seasons.length} season${show.seasons.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}</p>
          {here ? <p className="mt-1">You already have <Link to={here} className={TEXT_BUTTON}>this show</Link>. Adding it again adds only the seasons that are missing.</p> : null}
        </div>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <label className="space-y-1">
            <span className="block">I&apos;ve watched through</span>
            <Select name="through" value={through} onChange={(e) => setThrough(Number(e.currentTarget.value))}>
              <option value={0}>Nothing yet</option>
              {show.seasons.map((s) => <option key={s.id} value={s.number}>Season {s.number}</option>)}
            </Select>
          </label>
          <label className="space-y-1">
            <span className="block">I&apos;m partway through</span>
            <Select name="current" value={underway?.number ?? 0} onChange={(e) => setCurrent(Number(e.currentTarget.value))}>
              <option value={0}>None</option>
              {show.seasons.map((s) => <option key={s.id} value={s.number} disabled={s.number <= through}>Season {s.number}</option>)}
            </Select>
          </label>
          <label className="space-y-1">
            <span className="block">Last episode watched</span>
            <span className="flex items-center gap-2">
              <Input name="episode" inputMode="numeric" autoComplete="off" className="w-16" />
              {underway?.episodes ? <span className="tabular-nums">of {underway.episodes}</span> : null}
            </span>
          </label>
        </div>
        <label className="flex items-center gap-2">
          <input
            type="checkbox" name="follow" value="1" className="h-4 w-4 accent-orange-600"
            checked={follow ?? (through > 0 || !!underway)} onChange={(e) => setFollow(e.currentTarget.checked)}
          />
          Follow this show, so its next season is in Up next
        </label>
        {through === 0 && !underway ? <p className={QUIET}>Not started: Season 1 goes on your list as something to watch.</p> : null}
        <Button type="submit">Add show</Button>
        <details>
          <summary className="cursor-pointer">Seasons</summary>
          <ul className={`mt-2 space-y-1 ${QUIET}`}>
            {show.seasons.map((s) => (
              <li key={s.id}>{[`Season ${s.number}`, s.releaseDate?.slice(0, 4) ?? "no date yet", s.episodes ? `${s.episodes} episodes` : null].filter(Boolean).join(" · ")}</li>
            ))}
          </ul>
        </details>
      </Form>
    </Card>
  );
}

function ByHand({ seriesNames, error, open }: { seriesNames: string[]; error?: string; open: boolean }) {
  const [type, setType] = useState("movie");
  return (
    <details className="mt-8" open={open || undefined}>
      <summary className="cursor-pointer text-sm font-medium text-gray-700 hover:text-orange-700 dark:text-gray-300 dark:hover:text-orange-400">
        Can&apos;t find it? Add by hand
      </summary>
      <Form method="post" aria-label="Add a film or season by hand" className="mt-3 grid max-w-xl gap-3 text-sm sm:grid-cols-2">
        <input type="hidden" name="intent" value="add_screen_by_hand" />
        {error ? <p role="alert" className="text-red-700 sm:col-span-2 dark:text-red-400">{error}</p> : null}
        <label className="space-y-1">
          <span>Type</span>
          <Select name="type" value={type} onChange={(e) => setType(e.currentTarget.value)} className="w-full">
            <option value="movie">Movie</option>
            <option value="tv">TV season</option>
          </Select>
        </label>
        <label className="space-y-1"><span>Status</span><StatusSelect initial="want_to_read" className="w-full" /></label>
        <label className="space-y-1 sm:col-span-2"><span>Title{type === "tv" ? " (or leave empty and give the show and season)" : ""}</span><Input name="title" className="w-full" /></label>
        <label className="space-y-1"><span>{type === "tv" ? "Show" : "Series"}</span><Input name="seriesName" list="screen-series" autoComplete="off" className="w-full" /></label>
        <label className="space-y-1"><span>{type === "tv" ? "Season number" : "Number in series"}</span><Input name="position" inputMode="decimal" className="w-full" /></label>
        <label className="space-y-1"><span>Year</span><Input name="year" inputMode="numeric" className="w-full" /></label>
        {type === "tv" ? <label className="space-y-1"><span>Episodes</span><Input name="episodes" inputMode="numeric" className="w-full" /></label> : null}
        <datalist id="screen-series">{seriesNames.map((n) => <option key={n} value={n} />)}</datalist>
        <div className="sm:col-span-2"><Button type="submit">Add</Button></div>
      </Form>
    </details>
  );
}

/** Adding a film or a show: search TMDB, or type it in. */
export function ScreenAdd({ data: d, result }: { data: ScreenAddData; result?: ScreenAddResult }) {
  return (
    <div>
      {d.configured ? (
        <Form method="get" action="/add" className="mb-6 flex flex-wrap gap-2">
          <input type="hidden" name="kind" value="screen" />
          <Input key={d.q} name="q" defaultValue={d.q} placeholder="film or show, with its year if you know it" aria-label="Film or show" className="min-w-48 flex-1" />
          <Button type="submit">Search</Button>
        </Form>
      ) : (
        <div role="note" className="mb-6 rounded-lg border border-gray-200 bg-white p-3 text-sm dark:border-gray-800 dark:bg-gray-900">
          Searching for films and shows needs a free key from TMDB. Put its API Read Access Token in <code>.env</code> as <code>TMDB_TOKEN</code> and
          restart Earmark; the README has the steps. You can add by hand without it.
        </div>
      )}
      {result?.error && result.form !== "hand" ? <p role="alert" className="mb-4 text-sm text-red-700 dark:text-red-400">{result.error}</p> : null}
      {d.error ? <p role="alert" className="mb-4 text-sm text-amber-600 dark:text-amber-400">{d.error}</p> : null}
      {d.show ? <ShowForm key={d.show.id} show={d.show} here={d.showHere} /> : null}
      <ul className="space-y-2">
        {d.hits.map((h) => (
          <li key={`${h.kind}-${h.id}`} className="flex flex-wrap items-center gap-3 rounded-xl bg-white p-3 shadow-raised dark:bg-gray-900 dark:shadow-raised-dark">
            <CoverThumb coverUrl={h.posterUrl} mediaType={h.kind} />
            <div className="min-w-40 flex-1 text-sm">
              <p><span className="font-medium">{h.title}</span>{h.year ? ` (${h.year})` : ""} <span className={QUIET}>{h.kind === "movie" ? "Movie" : "TV show"}</span></p>
              {h.overview ? <p className={`line-clamp-2 text-xs ${QUIET}`}>{h.overview}</p> : null}
            </div>
            {h.here ? <Link to={h.here} className={`text-sm ${TEXT_BUTTON}`}>In your library</Link> : null}
            {h.kind === "tv" ? (
              <Link
                to={`/add?${new URLSearchParams({ kind: "screen", q: d.q, show: String(h.id) })}`} aria-label={`Choose seasons of ${h.title}`}
                className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:hover:bg-gray-800"
              >
                Choose seasons
              </Link>
            ) : h.here ? null : (
              <Form method="post" className="flex items-center gap-2">
                <input type="hidden" name="intent" value="add_movie" />
                <input type="hidden" name="tmdbId" value={h.id} />
                <StatusSelect initial="want_to_read" />
                <Button type="submit" variant="secondary" aria-label={`Add ${h.title}`}>Add</Button>
              </Form>
            )}
          </li>
        ))}
      </ul>
      {d.configured && d.q && !d.hits.length && !d.show && !d.error ? <EmptyState icon={Search} message="No results. Try a different search." className="mt-4" /> : null}
      <ByHand seriesNames={d.seriesNames} error={result?.form === "hand" ? result.error : undefined} open={result?.form === "hand"} />
    </div>
  );
}
