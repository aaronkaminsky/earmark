import type { Db } from "../db/client.server";
import { pickLanguage } from "../lib/language";
import { cachedFetchJson, ProviderUnavailableError } from "./http.server";
import type { MetadataProvider, WorkCandidate } from "./types";

type OlDoc = {
  key: string; title: string; author_name?: string[];
  first_publish_year?: number; isbn?: string[]; cover_i?: number;
  language?: string[];
};

function toCandidate(d: OlDoc): WorkCandidate {
  return {
    provider: "openlibrary",
    externalId: d.key,
    title: d.title,
    authors: d.author_name ?? [],
    firstPublicationYear: d.first_publish_year,
    isbns: d.isbn ?? [],
    coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : undefined,
    language: pickLanguage(d.language ?? []) ?? undefined,
  };
}

/**
 * A backlist pass fetches at most this many pages. Open Library caps `limit` at 100, so a
 * prolific author needs several requests: measured 2026-10-09, Brian K. Vaughan has 327
 * matches, Jeff Lemire 302, Frank Herbert 283. Five pages covers all of them with headroom
 * while bounding the worst case -- cachedFetchJson enforces a 1s politeness interval, so
 * each extra page costs about a second of wall clock.
 */
const BACKLIST_MAX_PAGES = 5;

async function query(
  db: Db,
  q: string,
  opts: { sort?: string; limit?: number; offset?: number } = {},
): Promise<WorkCandidate[]> {
  const limit = opts.limit ?? 10;
  const sortParam = opts.sort ? `&sort=${opts.sort}` : "";
  const offsetParam = opts.offset ? `&offset=${opts.offset}` : "";
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}${sortParam}&limit=${limit}${offsetParam}&fields=key,title,author_name,first_publish_year,isbn,cover_i,language`;
  const json = (await cachedFetchJson(db, "openlibrary", url)) as { docs?: OlDoc[] };
  return (json.docs ?? []).map(toCandidate);
}

/**
 * Page through an author's whole catalogue, for a deliberate backlist pass only.
 *
 * Stops on a short page rather than on `numFound`: the reported total and the docs actually
 * returned have disagreed in practice, and trusting the total would keep requesting empty
 * pages. Each page is a separate cachedFetchJson call, so caching, retry and the cooldown
 * ladder apply per page rather than to the run as a whole.
 */
async function queryAllPages(db: Db, q: string, perPage: number): Promise<WorkCandidate[]> {
  const all: WorkCandidate[] = [];
  for (let pageIndex = 0; pageIndex < BACKLIST_MAX_PAGES; pageIndex++) {
    const batch = await query(db, q, { limit: perPage, offset: pageIndex * perPage });
    all.push(...batch);
    if (batch.length < perPage) break;
  }
  return all;
}

type OlWork = { type?: { key?: string }; location?: string; description?: unknown; subjects?: unknown };

/** A work's own record. Merged works answer with a redirect, followed once. */
async function workRecord(db: Db, key: string, hops = 1): Promise<OlWork | null> {
  if (!/^\/works\/OL\d+W$/.test(key)) return null;
  let json: OlWork;
  try {
    json = (await cachedFetchJson(db, "openlibrary", `https://openlibrary.org${key}.json`)) as OlWork;
  } catch (e) {
    if (e instanceof ProviderUnavailableError) throw e;
    return null; // it answered, but not with a work (404)
  }
  if (json.type?.key !== "/type/redirect") return json;
  return hops > 0 && json.location ? workRecord(db, json.location, hops - 1) : null;
}

export function openLibraryProvider(db: Db): MetadataProvider {
  return {
    name: "openlibrary",
    async searchWorks({ title, author, backlist, limit }) {
      const t = title?.replace(/"/g, "");
      const a = author?.replace(/"/g, "");
      if (t && a) return query(db, `title:"${t}" author:"${a}"`, { limit });
      if (t) return query(db, `title:"${t}"`, { limit });
      if (a) {
        // A backlist pass wants the whole catalogue, so it pages. The routine sweep wants the
        // newest few and must stay one request: paging it would multiply every scheduled sweep
        // by five, across every followed series and creator.
        return backlist
          ? queryAllPages(db, `author:"${a}"`, 100)
          : query(db, `author:"${a}"`, { sort: "new", limit: 25 });
      }
      return [];
    },
    async lookupByIsbn(isbn) {
      const results = await query(db, `isbn:${isbn}`);
      return results[0] ?? null;
    },
    async detailsById(externalId) {
      const w = await workRecord(db, externalId);
      if (!w) return null;
      const d = w.description;
      const text = typeof d === "string" ? d : (d as { value?: unknown } | null | undefined)?.value;
      return {
        description: typeof text === "string" ? text : null,
        subjects: Array.isArray(w.subjects) ? w.subjects.filter((s): s is string => typeof s === "string") : [],
      };
    },
  };
}
