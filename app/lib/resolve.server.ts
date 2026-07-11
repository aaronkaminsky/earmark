import type { MetadataProvider, WorkCandidate } from "../providers/types";
import { cleanIsbn, matchKey, normalizeCreatorName, parseSjplSeries, parseSjplTitle } from "./normalize";

export type SjplRecord = {
  title?: string | null;
  authors: string[];
  isbns: string[];
  series: string[];
  [k: string]: unknown;
};

export type Resolution =
  | { kind: "auto"; candidate: WorkCandidate; method: "isbn" | "title_author" }
  | { kind: "needs_review"; candidates: WorkCandidate[] }
  | { kind: "unresolved"; error?: string };

export function mergeSeriesFromRecord(candidate: WorkCandidate, series: string[]): WorkCandidate {
  if (candidate.seriesName || !series[0]) return candidate;
  const parsed = parseSjplSeries(series[0]);
  if (!parsed) return candidate;
  return {
    ...candidate,
    seriesName: parsed.name,
    ...(parsed.position !== null ? { seriesPosition: parsed.position } : {}),
  };
}

export async function resolveSjplRecord(
  record: SjplRecord,
  providers: MetadataProvider[],
): Promise<Resolution> {
  let lastError: string | undefined;

  const isbns = record.isbns.map(cleanIsbn).filter((i): i is string => !!i);
  for (const isbn of isbns) {
    for (const p of providers) {
      try {
        const hit = await p.lookupByIsbn(isbn);
        if (hit) return { kind: "auto", candidate: mergeSeriesFromRecord(hit, record.series), method: "isbn" };
      } catch (e) {
        lastError = String(e);
      }
    }
  }

  const title = record.title ? parseSjplTitle(record.title) : "";
  if (!title) return { kind: "unresolved", error: "no title" };
  const author = record.authors[0] ? normalizeCreatorName(record.authors[0]) : undefined;

  const candidates: WorkCandidate[] = [];
  for (const p of providers) {
    try {
      candidates.push(...(await p.searchWorks({ title, author })));
    } catch (e) {
      lastError = String(e);
    }
  }

  const key = matchKey(title, author);
  const exact = candidates.find((c) => matchKey(c.title, c.authors[0]) === key);
  if (exact) return { kind: "auto", candidate: mergeSeriesFromRecord(exact, record.series), method: "title_author" };
  if (candidates.length) return { kind: "needs_review", candidates: candidates.slice(0, 5) };
  return { kind: "unresolved", error: lastError };
}
