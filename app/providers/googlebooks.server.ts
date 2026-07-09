import type { Db } from "../db/client.server";
import { cachedFetchJson } from "./http.server";
import { registerProvider } from "./index.server";
import type { MetadataProvider, WorkCandidate } from "./types";

type Volume = {
  id: string;
  volumeInfo: {
    title?: string; authors?: string[]; publishedDate?: string;
    industryIdentifiers?: { type: string; identifier: string }[];
    imageLinks?: { thumbnail?: string };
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
  };
}

async function query(db: Db, q: string): Promise<WorkCandidate[]> {
  const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=10`;
  const json = (await cachedFetchJson(db, "googlebooks", url, { minIntervalMs: 500 })) as { items?: Volume[] };
  return (json.items ?? []).filter((v) => v.volumeInfo?.title).map(toCandidate);
}

export function googleBooksProvider(db: Db): MetadataProvider {
  return {
    name: "googlebooks",
    async searchWorks({ title, author }) {
      return query(db, author ? `intitle:"${title}" inauthor:"${author}"` : `intitle:"${title}"`);
    },
    async lookupByIsbn(isbn) {
      const results = await query(db, `isbn:${isbn}`);
      return results[0] ?? null;
    },
  };
}

registerProvider(googleBooksProvider);
