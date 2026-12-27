import type { Db } from "../db/client.server";
import type { MergeCandidate } from "./merge-entries";
import { SMALL_WORDS, wordsIn } from "./normalize";

const SHOWN = 10;

const wordsOf = (text: string) => wordsIn(text).map((w) => w.word);
const starts = (words: string[], q: string) => words.some((w) => w.startsWith(q));

/** How well a title answers the search, 0 best. The last is a match that needed the author or series. */
function rank(title: string[], q: string[]): number {
  const [t, wanted] = [title.join(" "), q.join(" ")];
  if (t === wanted) return 0;
  if (`${t} `.startsWith(`${wanted} `)) return 1;
  if (q.every((w) => title.includes(w))) return 2;
  return q.every((w) => starts(title, w)) ? 3 : 4;
}

/** The share of the two titles' telling words that both have. */
function likeness(a: string[], b: string[]): number {
  const [x, y] = [a, b].map((words) => new Set(words.filter((w) => !SMALL_WORDS.has(w))));
  return [...x].filter((w) => y.has(w)).length / Math.max(x.size, y.size, 1);
}

/**
 * What the book could be merged with: every word of the search starts a word of the title, an author or a series.
 * Best matches first, then those most like the book itself. Things with no status are listed too.
 */
export function mergeCandidates(db: Db, q: string, workId: number): { rows: MergeCandidate[]; total: number } {
  const wanted = wordsOf(q);
  if (!wanted.length) return { rows: [], total: 0 };
  const all = db.$client.prepare(
    `SELECT w.id workId, w.title, w.media_type mediaType, le.status,
            (SELECT json_group_array(DISTINCT c.name) FROM work_creator wc JOIN creator c ON c.id = wc.creator_id WHERE wc.work_id = w.id) authors,
            (SELECT group_concat(s.name, ' ') FROM series_work sw JOIN series s ON s.id = sw.series_id WHERE sw.work_id = w.id) series
     FROM work w LEFT JOIN library_entry le ON le.work_id = w.id`,
  ).all() as (Omit<MergeCandidate, "authors"> & { authors: string; series: string | null })[];
  const own = wordsOf(all.find((w) => w.workId === workId)?.title ?? "");
  const matches = all.flatMap(({ authors: names, series, ...w }) => {
    if (w.workId === workId) return [];
    const authors = JSON.parse(names) as string[];
    const title = wordsOf(w.title);
    const words = [...title, ...wordsOf(`${authors.join(" ")} ${series ?? ""}`)];
    return wanted.every((t) => starts(words, t)) ? [{ row: { ...w, authors }, rank: rank(title, wanted), like: likeness(title, own) }] : [];
  }).sort((a, b) => a.rank - b.rank || b.like - a.like || a.row.title.localeCompare(b.row.title, "en", { numeric: true }));
  return { rows: matches.slice(0, SHOWN).map((m) => m.row), total: matches.length };
}
