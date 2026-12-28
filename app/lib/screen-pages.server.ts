import { and, eq, inArray } from "drizzle-orm";
import { data, redirect } from "react-router";
import type { Db } from "../db/client.server";
import { externalId } from "../db/schema";
import { ProviderUnavailableError } from "../providers/http.server";
import { getScreenSource } from "../providers/index.server";
import { outageFailureNotice } from "../providers/outage";
import type { ScreenHit, ScreenShow, ScreenSource } from "../providers/types";
import type { LibraryStatus } from "./import.server";
import { addMovie, addScreenByHand, addShow, matchMovie, matchSeason, TMDB_MOVIE, TMDB_SEASON, TMDB_SHOW } from "./screen.server";
import { seriesFamilies } from "./series-type.server";

/** What the Add and work pages need for films and shows: searching TMDB, and turning their forms into additions and matches. */

export const NO_TMDB = "Looking up films and shows needs a TMDB key. Set TMDB_TOKEN in .env and restart.";
export const GONE = "TMDB no longer has that one. Search again.";
const STATUSES: readonly string[] = ["want_to_read", "in_progress", "read", "abandoned"];

function lookupError(e: unknown): string {
  console.error("looking up at TMDB failed:", e);
  return outageFailureNotice(e instanceof ProviderUnavailableError ? [{ provider: "tmdb", retryAfterMs: e.retryAfterMs }] : []);
}

const wholeNumber = (v: unknown): number | null => (typeof v === "string" && /^[1-9]\d{0,9}$/.test(v.trim()) ? Number(v) : null);

type Looked = { hits: ScreenHit[]; show: ScreenShow | null; error: string | null };

async function lookUp(source: ScreenSource | null, q: string, showId: number | null, only?: Parameters<ScreenSource["search"]>[1]): Promise<Looked> {
  const none: Looked = { hits: [], show: null, error: null };
  if (!source) return none;
  try {
    if (showId !== null) {
      const show = await source.show(showId);
      return show ? { ...none, show } : { ...none, error: GONE };
    }
    return q ? { ...none, hits: await source.search(q, only) } : none;
  } catch (e) {
    return { ...none, error: lookupError(e) };
  }
}

/** The page of the film or show with this TMDB number, or null when it isn't here. */
function pageOf(db: Db, kind: ScreenHit["kind"], id: number): string | null {
  const row = db.select().from(externalId).where(and(eq(externalId.provider, kind === "movie" ? TMDB_MOVIE : TMDB_SHOW), eq(externalId.value, String(id)))).get();
  return row ? `/${kind === "movie" ? "works" : "series"}/${row.entityId}` : null;
}

export type ScreenAddData = {
  configured: boolean; q: string; error: string | null; show: ScreenShow | null; showHere: string | null;
  hits: (ScreenHit & { here: string | null })[]; seriesNames: string[];
};

export async function screenAddData(db: Db, url: URL): Promise<ScreenAddData> {
  const source = getScreenSource(db);
  const q = url.searchParams.get("q")?.trim() ?? "";
  const { hits, show, error } = await lookUp(source, q, wholeNumber(url.searchParams.get("show")));
  return {
    configured: !!source, q, error, show, showHere: show && pageOf(db, "tv", show.id),
    hits: hits.map((h) => ({ ...h, here: pageOf(db, h.kind, h.id) })),
    seriesNames: seriesFamilies(db).filter((s) => s.family === "watching").map((s) => s.name).sort((a, b) => a.localeCompare(b)),
  };
}

export const SCREEN_ADD_INTENTS = new Set(["add_movie", "add_show", "add_screen_by_hand"]);

export async function screenAddAction(db: Db, form: FormData) {
  const intent = form.get("intent");
  const hand = intent === "add_screen_by_hand";
  const fail = (error: string) => data({ error, form: hand ? "hand" as const : "lookup" as const }, { status: 400 });
  const text = (k: string) => String(form.get(k) ?? "").trim();
  const status = text("status");
  if (intent !== "add_show" && !STATUSES.includes(status)) return fail("Choose a status.");

  if (hand) {
    const type = text("type");
    if (type !== "movie" && type !== "tv") return fail("Choose a type.");
    if (text("year") && !/^\d{4}$/.test(text("year"))) return fail("Enter the year as four digits.");
    if (text("position") && !/^\d+(\.\d+)?$/.test(text("position"))) return fail(`Enter the ${type === "tv" ? "season" : "series"} number as a number.`);
    if (type === "tv" && text("episodes") && wholeNumber(text("episodes")) === null) return fail("Enter a whole number of episodes.");
    const added = addScreenByHand(db, {
      type, title: text("title"), year: text("year") ? Number(text("year")) : null, episodes: wholeNumber(text("episodes")),
      seriesName: text("seriesName"), position: text("position") ? Number(text("position")) : null, status: status as LibraryStatus,
    });
    return "error" in added ? fail(added.error) : redirect(`/works/${added.workId}`);
  }

  const source = getScreenSource(db);
  if (!source) return fail(NO_TMDB);
  const id = wholeNumber(text("tmdbId"));
  if (id === null) return fail(GONE);
  try {
    if (intent === "add_movie") {
      const movie = await source.movie(id);
      return movie ? redirect(`/works/${addMovie(db, movie, status as LibraryStatus).workId}`) : fail(GONE);
    }
    const [through, current, episode] = ["through", "current", "episode"].map((k) => (text(k) === "" ? 0 : Number(text(k))));
    if (![through, current, episode].every((n) => Number.isInteger(n) && n >= 0)) return fail("Enter the episode as a whole number.");
    const show = await source.show(id);
    if (!show) return fail(GONE);
    const added = addShow(db, show, { through, current: current || null, episode: episode || null, follow: form.get("follow") === "1" });
    return "error" in added ? fail(added.error) : redirect(`/series/${added.seriesId}`);
  } catch (e) {
    return fail(lookupError(e));
  }
}

export type ScreenFinder = Looked & { type: "movie" | "tv"; query: string };

/** A film or season's place at TMDB, and the search for it when the address asks for one. */
export async function screenMatch(db: Db, w: { id: number; mediaType: string; firstPublicationYear: number | null }, url: URL): Promise<{ href: string | null; canSearch: boolean; finder: ScreenFinder | null }> {
  const source = getScreenSource(db);
  const type = w.mediaType === "tv" ? "tv" : "movie";
  const row = db.select().from(externalId).where(and(eq(externalId.entityType, "work"), eq(externalId.entityId, w.id), inArray(externalId.provider, [TMDB_MOVIE, TMDB_SEASON]))).get();
  let href: string | null = null;
  if (row?.provider === TMDB_MOVIE) href = `https://www.themoviedb.org/movie/${row.value}`;
  else if (row) {
    // A season's page is found by its show and number; the number here may be the user's own order in another series.
    const show = db.$client.prepare(
      `SELECT x.value id, sw.position number FROM series_work sw
       JOIN external_id x ON x.entity_type = 'series' AND x.entity_id = sw.series_id AND x.provider = '${TMDB_SHOW}' WHERE sw.work_id = ? LIMIT 1`,
    ).get(w.id) as { id: string; number: number | null } | undefined;
    href = show ? `https://www.themoviedb.org/tv/${show.id}${Number.isInteger(show.number) ? `/season/${show.number}` : ""}` : null;
  }
  const q = url.searchParams.get("tmdbQ")?.trim();
  if (q === undefined || !source) return { href, canSearch: !!source, finder: null };
  const looked = await lookUp(source, q, type === "tv" ? wholeNumber(url.searchParams.get("tmdbShow")) : null,
    // A season's year is not its show's.
    { kind: type, year: type === "movie" ? w.firstPublicationYear : null });
  return { href, canSearch: true, finder: { ...looked, hits: looked.hits.filter((h) => h.kind === type), type, query: q } };
}

export async function screenMatchAction(db: Db, workId: number, form: FormData) {
  const source = getScreenSource(db);
  const id = wholeNumber(form.get("tmdbId"));
  let result: ReturnType<typeof matchMovie>;
  try {
    if (!source) result = { error: NO_TMDB };
    else if (id === null) result = { error: GONE };
    else if (form.get("intent") === "match_movie") {
      const movie = await source.movie(id);
      result = movie ? matchMovie(db, workId, movie) : { error: GONE };
    } else {
      const show = await source.show(id);
      result = show ? matchSeason(db, workId, show, Number(form.get("season"))) : { error: GONE };
    }
  } catch (e) {
    result = { error: lookupError(e) };
  }
  return "error" in result ? data(result, { status: 400 }) : redirect(`/works/${workId}`);
}
