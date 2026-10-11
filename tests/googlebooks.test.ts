import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { googleBooksProvider } from "../app/providers/googlebooks.server";

const fixture = JSON.parse(readFileSync("tests/fixtures/googlebooks-volumes.json", "utf8"));
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GOOGLE_BOOKS_API_KEY;
});

test("searchWorks maps volumes to WorkCandidates", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = googleBooksProvider(createTestDb());
  // An author search, not a title search: title lookups no longer issue a request, because
  // intitle: returns nothing for keyed requests. The fixture volume credits Steven Brust.
  const [c] = await p.searchWorks({ author: "Steven Brust" });
  expect(c).toMatchObject({
    provider: "googlebooks",
    externalId: "9UdGAAAAQBAJ",
    title: "The Incrementalists",
    authors: ["Steven Brust", "Skyler White"],
    firstPublicationYear: 2013,
    isbns: ["9780765334220", "0765334224"],
  });
});

test("lookupByIsbn returns null on empty result", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ totalItems: 0 }))));
  const p = googleBooksProvider(createTestDb());
  expect(await p.lookupByIsbn("9999999999999")).toBeNull();
});

test("searchWorks strips embedded double quotes from the author before querying", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ totalItems: 0 })));
  vi.stubGlobal("fetch", fetchMock);
  const p = googleBooksProvider(createTestDb());
  await p.searchWorks({ author: 'Steven "Steve" Brust' });
  const calledUrl = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
  // A quote inside the phrase would terminate it early and change the query's meaning.
  expect(calledUrl).toContain('"Steven Steve Brust"');
});

test("appends API key to request but not cache key", async () => {
  process.env.GOOGLE_BOOKS_API_KEY = "k123";
  const db = createTestDb();
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [] })));
  vi.stubGlobal("fetch", fetchMock);
  await googleBooksProvider(db).searchWorks({ author: "Frank Herbert" });
  expect(String(fetchMock.mock.calls[0][0])).toContain("key=k123");
  const [row] = db.$client.prepare("SELECT key FROM provider_cache").all() as { key: string }[];
  expect(row.key).not.toContain("key=k123");
  delete process.env.GOOGLE_BOOKS_API_KEY;
});

test("searchWorks with author only sends a plain phrase, sorts newest first, and raises the result limit", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [] })));
  vi.stubGlobal("fetch", fetchMock);
  const p = googleBooksProvider(createTestDb());
  await p.searchWorks({ author: "Jim Butcher" });
  const calledUrl = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
  expect(calledUrl).toContain('"Jim Butcher"');
  // No field operators: measured 2026-10-11, inauthor: and intitle: both return totalItems 0
  // for keyed requests while a bare quoted phrase returns results.
  expect(calledUrl).not.toContain("inauthor:");
  expect(calledUrl).not.toContain("intitle:");
  expect(calledUrl).toContain("orderBy=newest");
  expect(calledUrl).toContain("maxResults=25");
});

test("searchWorks with backlist: true requests depth instead of recency", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [] })));
  vi.stubGlobal("fetch", fetchMock);
  const p = googleBooksProvider(createTestDb());
  await p.searchWorks({ author: "Jim Butcher", backlist: true });
  const calledUrl = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
  expect(calledUrl).not.toContain("orderBy=");
  expect(calledUrl).toContain("maxResults=40");
});

test("searchWorks carries volumeInfo.language through", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = googleBooksProvider(createTestDb());
  const results = await p.searchWorks({ author: "Steven Brust" });
  expect(results[0].language).toBe("en");
});

test("searchWorks leaves language undefined when the volume declares none", async () => {
  const item = { id: "X1", volumeInfo: { title: "Untitled", authors: ["A"] } };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [item] }))));
  const p = googleBooksProvider(createTestDb());
  const results = await p.searchWorks({ author: "A" });
  expect(results[0].language).toBeUndefined();
});
