import type { Db } from "../db/client.server";
import { cachedFetchJson } from "./http.server";
import { registerProvider } from "./index.server";
import type { MetadataProvider, WorkCandidate } from "./types";

type OlDoc = {
  key: string; title: string; author_name?: string[];
  first_publish_year?: number; isbn?: string[]; cover_i?: number;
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
  };
}

async function query(db: Db, q: string): Promise<WorkCandidate[]> {
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=10&fields=key,title,author_name,first_publish_year,isbn,cover_i`;
  const json = (await cachedFetchJson(db, "openlibrary", url)) as { docs?: OlDoc[] };
  return (json.docs ?? []).map(toCandidate);
}

export function openLibraryProvider(db: Db): MetadataProvider {
  return {
    name: "openlibrary",
    async searchWorks({ title, author }) {
      return query(db, author ? `title:"${title}" author:"${author}"` : `title:"${title}"`);
    },
    async lookupByIsbn(isbn) {
      const results = await query(db, `isbn:${isbn}`);
      return results[0] ?? null;
    },
  };
}

registerProvider(openLibraryProvider);
