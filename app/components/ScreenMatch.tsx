import { Form, Link } from "react-router";
import type { ScreenFinder } from "../lib/screen-pages.server";
import { cn } from "../lib/cn";
import { HEADING, TEXT_BUTTON } from "../lib/ui";
import { CoverThumb } from "./CoverThumb";

const PICK = "shrink-0 rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium dark:border-gray-700 dark:bg-gray-900";

function Pick({ intent, tmdbId, season, label }: { intent: string; tmdbId: number; season?: number; label: string }) {
  return (
    <Form method="post">
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="tmdbId" value={tmdbId} />
      {season === undefined ? null : <input type="hidden" name="season" value={season} />}
      <button type="submit" aria-label={label} className={PICK}>This one</button>
    </Form>
  );
}

/** Choosing the TMDB film or season this is. A search on the page itself, so it needs no JavaScript. */
export function ScreenMatch({ workId, finder: f }: { workId: number; finder: ScreenFinder }) {
  return (
    <section aria-labelledby="tmdb-heading" className="max-w-[590px] rounded-xl border border-gray-200 bg-white p-4 text-sm dark:border-gray-800 dark:bg-gray-900">
      <div className="flex items-baseline justify-between">
        <h2 id="tmdb-heading" className={HEADING}>Match on TMDB</h2>
        <Link to={`/works/${workId}`} replace preventScrollReset className={cn("text-xs", TEXT_BUTTON)}>Close</Link>
      </div>
      <Form method="get" preventScrollReset replace className="flex gap-2">
        <input
          key={f.query} name="tmdbQ" defaultValue={f.query} aria-label="Search TMDB" placeholder={f.type === "tv" ? "The show's name" : "The film's title"} autoComplete="off"
          className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-2.5 py-1 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30 dark:border-gray-700 dark:bg-gray-950"
        />
        <button type="submit" className="rounded-lg border border-gray-300 px-3 py-1 font-medium dark:border-gray-700">Search</button>
      </Form>
      {f.error ? <p role="alert" className="mt-2 text-red-700 dark:text-red-400">{f.error}</p> : null}
      {f.show ? (
        <>
          <p className="mt-3 font-medium">Which season of {f.show.title}?</p>
          <ul className="mt-1 divide-y divide-gray-100 dark:divide-gray-800">
            {f.show.seasons.map((s) => (
              <li key={s.id} className="flex items-center gap-3 py-2">
                <span className="flex-1">{[`Season ${s.number}`, s.releaseDate?.slice(0, 4), s.episodes ? `${s.episodes} episodes` : null].filter(Boolean).join(" · ")}</span>
                <Pick intent="match_season" tmdbId={f.show!.id} season={s.number} label={`Match to Season ${s.number}`} />
              </li>
            ))}
          </ul>
        </>
      ) : f.hits.length ? (
        <ul className="mt-2 divide-y divide-gray-100 dark:divide-gray-800">
          {f.hits.map((h) => (
            <li key={h.id} className="flex items-center gap-3 py-2">
              <CoverThumb coverUrl={h.posterUrl} mediaType={h.kind} />
              <span className="min-w-0 flex-1">{h.title}{h.year ? ` (${h.year})` : ""}</span>
              {h.kind === "movie" ? <Pick intent="match_movie" tmdbId={h.id} label={`Match to ${h.title}${h.year ? `, ${h.year}` : ""}`} />
                : <Link to={`?${new URLSearchParams({ tmdbQ: f.query, tmdbShow: String(h.id) })}`} replace preventScrollReset aria-label={`Seasons of ${h.title}`} className={PICK}>Seasons</Link>}
            </li>
          ))}
        </ul>
      ) : f.query && !f.error ? <p className="mt-2 text-gray-500 dark:text-gray-400">No results. Try a different search.</p> : null}
    </section>
  );
}
