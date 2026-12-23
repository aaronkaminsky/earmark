import type { Db } from "../db/client.server";
import { googleBooksApiKey } from "../lib/config.server";
import { normalizeSeriesName } from "../lib/normalize";
import { cachedFetchJson } from "./http.server";
import type { MetadataProvider, WorkCandidate } from "./types";

type Volume = {
  id: string;
  volumeInfo: {
    title?: string; authors?: string[]; publishedDate?: string;
    industryIdentifiers?: { type: string; identifier: string }[];
    imageLinks?: { thumbnail?: string };
    language?: string;
    description?: string;
  };
};

function toCandidate(v: Volume): WorkCandidate {
  const info = v.volumeInfo;
  return {
    provider: "googlebooks",
    externalId: v.id,
    title: info.title ?? "",
    authors: info.authors ?? [],
    firstPublicationYear: info.publishedDate ? Number(info.publishedDate.slice(0, 4)) || undefined : undefined,
    isbns: (info.industryIdentifiers ?? [])
      .filter((i) => i.type === "ISBN_13" || i.type === "ISBN_10")
      .map((i) => i.identifier),
    coverUrl: info.imageLinks?.thumbnail,
    language: info.language,
    description: info.description,
  };
}

async function query(db: Db, q: string, opts: { orderBy?: string; maxResults?: number } = {}): Promise<WorkCandidate[]> {
  const maxResults = opts.maxResults ?? 10;
  const orderByParam = opts.orderBy ? `&orderBy=${opts.orderBy}` : "";
  const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}${orderByParam}&maxResults=${maxResults}`;
  const key = googleBooksApiKey();
  const fetchUrl = key ? `${url}&key=${encodeURIComponent(key)}` : url;
  const json = (await cachedFetchJson(db, "googlebooks", url, { minIntervalMs: 500, fetchUrl })) as { items?: Volume[] };
  return (json.items ?? []).filter((v) => v.volumeInfo?.title).map(toCandidate);
}

/**
 * Google Books' field operators return nothing for API-key requests.
 *
 * Measured 2026-10-11 with the configured key, three alternating rounds 8s apart:
 * `inauthor:"Steven Brust"` returned `totalItems: 0` every time while the bare quoted phrase
 * `"Steven Brust"` returned 177 every time. `intitle:dune` returns 0 while bare `dune`
 * returns 370, so it is not quoting, encoding or word count -- the operators themselves are
 * dead, consistent with the widely reported Google-side regression. Before this, every query
 * shape here used one, so the provider silently contributed nothing to anything.
 *
 * Only the author search is kept, because only it has useful volume as a plain phrase. A
 * plain phrase also matches books *about* and merely *mentioning* the person -- measured 55%
 * precision for Brust, 80% for Tchaikovsky -- so the filter below runs inside the provider,
 * keeping that noise out of callers that accept every candidate (a creator follow does).
 *
 * Title and ISBN lookups are dropped rather than left to fail: Open Library serves both, and
 * `resolve.server.ts` tries providers in turn per ISBN and takes the first hit, so returning
 * nothing here costs nothing. Issuing a request that can only come back empty is wasted quota
 * and, at `maxResults=40`, a frequent `503 backendFailed`.
 */
function creditsAuthor(c: WorkCandidate, author: string): boolean {
  const wanted = normalizeSeriesName(author);
  return c.authors.some((a) => normalizeSeriesName(a) === wanted);
}

export function googleBooksProvider(db: Db): MetadataProvider {
  return {
    name: "googlebooks",
    async searchWorks({ title, author, backlist }) {
      // A title narrows to one book, which needs intitle: -- dead. Returning nothing is
      // honest; Open Library serves that path and the caller merges across providers.
      if (title) return [];
      const a = author?.replace(/"/g, "");
      if (!a) return [];
      const found = await query(db, `"${a}"`, backlist ? { maxResults: 40 } : { orderBy: "newest", maxResults: 25 });
      return found.filter((c) => creditsAuthor(c, a));
    },
    async lookupByIsbn() {
      // `isbn:` is dead for keyed requests like the other operators, and there is no plain-query
      // substitute: searching the bare digits returns nothing useful. Open Library answers this
      // path, and resolve.server.ts takes the first provider that does.
      return null;
    },
  };
}
