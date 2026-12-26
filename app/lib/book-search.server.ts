import type { MetadataProvider, WorkCandidate } from "../providers/types";
import { UnavailableProviders } from "../providers/http.server";
import { matchKey } from "./normalize";

/** Asks every source for a title, and says which of them couldn't answer: that must not read as "nothing found". */
export async function searchSources(providers: MetadataProvider[], query: { title: string; author?: string }) {
  const lists: WorkCandidate[][] = [];
  const unavailable = new UnavailableProviders();
  for (const p of providers) {
    try {
      lists.push(await p.searchWorks(query));
    } catch (e) {
      unavailable.record(e);
    }
  }
  return { candidates: distinctCandidates(lists), unavailable: unavailable.list, providerNames: providers.map((p) => p.name) };
}

/**
 * One list per provider, in order. A provider's own results are all distinct books, even when they share a title
 * (Open Library files each Baltimore volume as plain "Baltimore"), so only an exact repeat is dropped. A later
 * provider's result is dropped when an earlier provider already offered that title and author.
 */
export function distinctCandidates(lists: WorkCandidate[][]): WorkCandidate[] {
  const out: WorkCandidate[] = [];
  const ids = new Set<string>();
  const earlierKeys = new Set<string>();
  for (const list of lists) {
    const keys = new Set<string>();
    for (const c of list) {
      const key = matchKey(c.title, c.authors[0]);
      const id = `${c.provider}\u0000${c.externalId}`;
      if (ids.has(id) || earlierKeys.has(key)) continue;
      ids.add(id); keys.add(key); out.push(c);
    }
    for (const k of keys) earlierKeys.add(k);
  }
  return out;
}

/** Whether a candidate that came back from the browser has the parts adding it needs. */
export function isValidCandidate(v: unknown): v is WorkCandidate {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.title === "string" && c.title.length > 0 &&
    typeof c.provider === "string" &&
    typeof c.externalId === "string" &&
    Array.isArray(c.authors) &&
    Array.isArray(c.isbns)
  );
}
