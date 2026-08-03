import type { Db } from "../db/client.server";
import { googleBooksApiKey } from "../lib/config.server";
import { cachedFetchJson } from "./http.server";
import type { MetadataProvider, WorkCandidate } from "./types";

type Volume = {
  id: string;
  volumeInfo: {
    title?: string; authors?: string[]; publishedDate?: string;
    industryIdentifiers?: { type: string; identifier: string }[];
    imageLinks?: { thumbnail?: string };
    language?: string;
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

export function googleBooksProvider(db: Db): MetadataProvider {
  return {
    name: "googlebooks",
    async searchWorks({ title, author, backlist }) {
      const t = title?.replace(/"/g, "");
      const a = author?.replace(/"/g, "");
      if (t && a) return query(db, `intitle:"${t}" inauthor:"${a}"`);
      if (t) return query(db, `intitle:"${t}"`);
      if (a) return query(db, `inauthor:"${a}"`, backlist ? { maxResults: 40 } : { orderBy: "newest", maxResults: 25 });
      return [];
    },
    async lookupByIsbn(isbn) {
      const results = await query(db, `isbn:${isbn}`);
      return results[0] ?? null;
    },
  };
}
