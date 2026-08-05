import type { Db } from "../db/client.server";
import { pickLanguage } from "../lib/language";
import { cachedFetchJson } from "./http.server";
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

async function query(db: Db, q: string, opts: { sort?: string; limit?: number } = {}): Promise<WorkCandidate[]> {
  const limit = opts.limit ?? 10;
  const sortParam = opts.sort ? `&sort=${opts.sort}` : "";
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}${sortParam}&limit=${limit}&fields=key,title,author_name,first_publish_year,isbn,cover_i,language`;
  const json = (await cachedFetchJson(db, "openlibrary", url)) as { docs?: OlDoc[] };
  return (json.docs ?? []).map(toCandidate);
}

export function openLibraryProvider(db: Db): MetadataProvider {
  return {
    name: "openlibrary",
    async searchWorks({ title, author, backlist }) {
      const t = title?.replace(/"/g, "");
      const a = author?.replace(/"/g, "");
      if (t && a) return query(db, `title:"${t}" author:"${a}"`);
      if (t) return query(db, `title:"${t}"`);
      if (a) return query(db, `author:"${a}"`, backlist ? { limit: 100 } : { sort: "new", limit: 25 });
      return [];
    },
    async lookupByIsbn(isbn) {
      const results = await query(db, `isbn:${isbn}`);
      return results[0] ?? null;
    },
  };
}
