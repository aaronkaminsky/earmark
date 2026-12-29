import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { externalId, importItem, libraryEntry } from "../db/schema";
import { ProviderUnavailableError } from "../providers/http.server";
import type { ScreenHit, ScreenSource } from "../providers/types";
import { fetchMatch } from "./history-match.server";
import { filmOf, isTicked, pileOf, seasonsOf, type Choice, type HistoryStatus, type Match, type Pile, type SeasonView, type Service } from "./history";
import { fullMatch, historyRows, type HistoryRow } from "./history.server";
import { GONE, NO_TMDB } from "./screen-pages.server";
import { movieHere, seasonHere, TMDB_SHOW } from "./screen.server";

/** What the review page of viewing history shows, and the changes made on it. */

export const PAGE_SIZE = 50;
export const TABS = ["yours", "children", "barely", "unmatched", "done"] as const;
export type Tab = (typeof TABS)[number];

export type ReviewRow = {
  id: number;
  /** The service's name for it. */
  name: string;
  also: boolean; ticked: boolean; follow: boolean; last: string;
  match: { kind: "movie" | "tv"; id: number; title: string; year: number | null; posterUrl: string | null; check: boolean; guess: boolean } | null;
  others: ScreenHit[];
  /** `here` is the status it already has in the library; `finish`, that the user wants it marked watched. */
  seasons: (SeasonView & { here: string | null; finish: boolean })[];
  film: { status: HistoryStatus; last: string; times: number; here: string | null; finish: boolean } | null;
  /** The service's names for seasons TMDB has no place for, and the seasons there are to choose from. */
  unplaced: string[]; places: number[];
};
export type DoneRow = { id: number; name: string; added: boolean; href: string | null };
export type ReviewPage = {
  total: number; waiting: number; counts: Record<Tab, number>;
  tab: Tab; years: string[]; year: string; page: number; pages: number;
  rows: ReviewRow[]; done: DoneRow[];
};

const lastOf = (r: HistoryRow): string => [...r.item.sittings.map((s) => s.day), ...r.item.seasons.map((s) => s.last)].sort().at(-1)!;

const statusOf = (db: Db, workId: number | null): string | null =>
  (workId === null ? undefined : db.select({ s: libraryEntry.status }).from(libraryEntry).where(eq(libraryEntry.workId, workId)).get()?.s) ?? null;
const seriesHere = (db: Db, showId: number): number | null =>
  db.select({ id: externalId.entityId }).from(externalId)
    .where(and(eq(externalId.entityType, "series"), eq(externalId.provider, TMDB_SHOW), eq(externalId.value, String(showId)))).get()?.id ?? null;

function reviewRow(db: Db, r: HistoryRow, pile: Pile): ReviewRow {
  const m = fullMatch(r);
  const row: ReviewRow = {
    id: r.id, name: r.item.name, also: r.item.also, ticked: isTicked(pile, r.choice), follow: !!r.choice.follow, last: lastOf(r),
    match: null, others: m?.others ?? [], seasons: [], film: null, unplaced: [], places: [],
  };
  if (m?.kind === "movie") {
    const f = filmOf(r.item, m.movie, r.choice);
    row.match = { kind: "movie", id: m.movie.id, title: m.movie.title, year: m.movie.releaseDate ? Number(m.movie.releaseDate.slice(0, 4)) : null, posterUrl: m.movie.posterUrl, check: m.check, guess: !!m.guess && !r.choice.stay };
    row.film = { status: f.status, last: f.last, times: f.viewings.length, here: statusOf(db, movieHere(db, m.movie)), finish: !!r.choice.finish };
  } else if (m?.kind === "tv") {
    const { seasons, unplaced } = seasonsOf(r.item, m.show, r.choice);
    const seriesId = seriesHere(db, m.show.id);
    row.match = { kind: "tv", id: m.show.id, title: m.show.title, year: m.show.year, posterUrl: m.show.posterUrl, check: m.check, guess: !!m.guess && !r.choice.stay };
    row.seasons = seasons.map((s) => ({ ...s, finish: !!r.choice.seasons?.[s.number]?.finish, here: seriesId === null ? null : statusOf(db, seasonHere(db, seriesId, m.show.seasons.find((x) => x.number === s.number)!)) }));
    row.unplaced = unplaced;
    row.places = m.show.seasons.map((s) => s.number);
  }
  return row;
}

function doneRow(db: Db, r: HistoryRow): DoneRow {
  const seriesId = r.status === "resolved" && r.match?.kind === "tv" && "id" in r.match ? seriesHere(db, r.match.id) : null;
  return { id: r.id, name: r.item.name, added: r.status === "resolved", href: r.workId !== null ? `/works/${r.workId}` : seriesId !== null ? `/series/${seriesId}` : null };
}

export function reviewPage(db: Db, service: Service, url: URL): ReviewPage {
  const all = historyRows(db, service);
  const placed = all.flatMap((r): { r: HistoryRow; tab: Tab; last: string }[] =>
    r.status === "pending" ? [] : [{ r, tab: r.status === "resolved" || r.status === "skipped" ? "done" : pileOf(r.item, fullMatch(r), r.choice), last: lastOf(r) }]);
  const counts = Object.fromEntries(TABS.map((t) => [t, placed.filter((p) => p.tab === t).length])) as Record<Tab, number>;
  const asked = url.searchParams.get("pile");
  const tab = TABS.find((t) => t === asked) ?? TABS.find((t) => t !== "done" && counts[t]) ?? "yours";
  const mine = placed.filter((p) => p.tab === tab).sort((a, b) => b.last.localeCompare(a.last) || a.r.id - b.r.id);
  const years = [...new Set(mine.map((p) => p.last.slice(0, 4)))];
  const year = years.find((y) => y === url.searchParams.get("year")) ?? "";
  const shown = year ? mine.filter((p) => p.last.startsWith(year)) : mine;
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Math.trunc(Number(url.searchParams.get("page"))) || 1));
  const rows = shown.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((p) => p.r);
  return {
    total: all.length, waiting: all.length - placed.length, counts, tab, years, year, page, pages,
    rows: tab === "done" ? [] : rows.map((r) => reviewRow(db, r, tab)), done: tab === "done" ? rows.map((r) => doneRow(db, r)) : [],
  };
}

type Result = { ok: true } | { error: string };
const DECIDED = { error: "That one is no longer waiting. Reload the page." };
const STATUSES: readonly string[] = ["read", "abandoned", "in_progress", "want_to_read"] satisfies HistoryStatus[];

function openRow(db: Db, service: Service, id: number): HistoryRow | null {
  const r = Number.isInteger(id) ? historyRows(db, service, [id])[0] : undefined;
  return r && r.status !== "resolved" && r.status !== "skipped" ? r : null;
}
const saveChoice = (db: Db, id: number, choice: Choice) =>
  db.update(importItem).set({ choice: JSON.stringify(choice), updatedAt: new Date().toISOString() }).where(eq(importItem.id, id)).run();

/** Ticks or unticks rows. */
export function tick(db: Db, service: Service, ids: number[], on: boolean): Result {
  db.transaction(() => { for (const r of historyRows(db, service, ids)) if (openRow(db, service, r.id)) saveChoice(db, r.id, { ...r.choice, tick: on }); });
  return { ok: true };
}

/** One choice about a row: whether to follow it, a status, a season to leave out, or where a season belongs. */
export function choose(db: Db, service: Service, form: FormData): Result {
  const r = openRow(db, service, Number(form.get("id")));
  if (!r) return DECIDED;
  const text = (k: string) => (form.has(k) ? String(form.get(k)) : null);
  const { choice } = r;
  const follow = text("follow");
  if (follow !== null) choice.follow = follow === "1";
  const label = text("label");
  const season = text("season");
  if (label !== null) {
    const m = fullMatch(r);
    if (m?.kind !== "tv" || !m.show.seasons.some((s) => String(s.number) === season)) return { error: "Choose a season the show has." };
    // Placing the first season would move the row to another pile while the user is on it.
    if (pileOf(r.item, m, choice) === "unmatched") choice.stay = true;
    choice.places = { ...choice.places, [label]: Number(season) };
  } else {
    const status = text("status");
    if (status !== null && !STATUSES.includes(status)) return { error: "Choose a status." };
    const off = text("off");
    const finish = text("finish");
    if (season === null) {
      if (status) choice.status = status as HistoryStatus;
      if (finish !== null) choice.finish = finish === "1";
    }
    else if (!/^\d{1,4}$/.test(season)) return { error: "Choose a season the show has." };
    else choice.seasons = { ...choice.seasons, [season]: { ...choice.seasons?.[season], ...(status ? { status: status as HistoryStatus } : {}), ...(off === null ? {} : { off: off === "1" }), ...(finish === null ? {} : { finish: finish === "1" }) } };
  }
  saveChoice(db, r.id, choice);
  return { ok: true };
}

const hitOf = (m: Match): ScreenHit[] => (m.kind === "movie"
  ? [{ kind: "movie", id: m.movie.id, title: m.movie.title, year: m.movie.releaseDate ? Number(m.movie.releaseDate.slice(0, 4)) : null, posterUrl: m.movie.posterUrl, overview: null }]
  : m.kind === "tv" ? [{ kind: "tv", id: m.show.id, title: m.show.title, year: m.show.year, posterUrl: m.show.posterUrl, overview: null }] : []);

/** The message can hold a title, so only the kind of failure is logged. */
function lookupFailed(e: unknown): { error: string } {
  console.error("looking up viewing history at TMDB failed:", e instanceof ProviderUnavailableError ? "TMDB isn't answering" : e instanceof Error ? e.name : typeof e);
  return { error: "TMDB isn't answering. Try again in a minute." };
}

/** "It is this one." What was chosen for the seasons of another match goes. */
export async function matchRow(db: Db, service: Service, source: ScreenSource | null, form: FormData): Promise<Result> {
  const id = Number(form.get("id"));
  const kind = form.get("kind");
  const tmdbId = Number(form.get("tmdbId"));
  if (!source) return { error: NO_TMDB };
  if ((kind !== "movie" && kind !== "tv") || !Number.isInteger(tmdbId) || tmdbId <= 0) return { error: GONE };
  const asked = openRow(db, service, id);
  if (!asked) return DECIDED;
  let match: Match | null;
  try {
    match = await fetchMatch(source, { kind, id: tmdbId }, asked.item, new Date());
  } catch (e) {
    return lookupFailed(e);
  }
  if (!match) return { error: GONE };
  const r = openRow(db, service, id);
  if (!r) return DECIDED;
  const before = fullMatch(r);
  match.others = before ? [...hitOf(before), ...before.others].filter((h) => h.kind !== kind || h.id !== tmdbId) : [];
  const choice: Choice = { follow: r.choice.follow, tick: true, ...(pileOf(r.item, before, r.choice) === "unmatched" ? { stay: true } : {}) };
  db.update(importItem).set({ status: "needs_review", candidates: JSON.stringify(match), choice: JSON.stringify(choice), updatedAt: new Date().toISOString() }).where(eq(importItem.id, id)).run();
  return { ok: true };
}

export async function findHits(source: ScreenSource | null, q: string): Promise<{ hits: ScreenHit[] } | { error: string }> {
  if (!source) return { error: NO_TMDB };
  if (!q.trim()) return { error: "Enter a title to search for." };
  try {
    return { hits: (await source.search(q.trim())).slice(0, 10) };
  } catch (e) {
    return lookupFailed(e);
  }
}
