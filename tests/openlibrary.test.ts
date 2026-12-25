import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import "./no-waiting";
import { createTestDb } from "../app/db/client.server";
import { openLibraryProvider } from "../app/providers/openlibrary.server";

const fixture = JSON.parse(readFileSync("tests/fixtures/openlibrary-search.json", "utf8"));
afterEach(() => vi.unstubAllGlobals());

test("searchWorks maps docs to WorkCandidates", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = openLibraryProvider(createTestDb());
  const results = await p.searchWorks({ title: "The Incrementalists", author: "Steven Brust" });
  expect(results[0]).toMatchObject({
    provider: "openlibrary",
    externalId: "/works/OL16810307W",
    title: "The Incrementalists",
    authors: ["Steven Brust", "Skyler White"],
    firstPublicationYear: 2013,
    isbns: ["9780765334220", "0765334224"],
  });
  expect(results[0].coverUrl).toContain("7898938");
});

test("lookupByIsbn returns first candidate or null", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = openLibraryProvider(createTestDb());
  expect((await p.lookupByIsbn("9780765334220"))?.externalId).toBe("/works/OL16810307W");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ numFound: 0, docs: [] }))));
  expect(await p.lookupByIsbn("9999999999999")).toBeNull();
});

test("searchWorks strips embedded double quotes from title/author before querying", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ numFound: 0, docs: [] })));
  vi.stubGlobal("fetch", fetchMock);
  const p = openLibraryProvider(createTestDb());
  await p.searchWorks({ title: 'The "Great" Book', author: 'Steven "Steve" Brust' });
  const calledUrl = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
  expect(calledUrl).toContain('title:"The Great Book" author:"Steven Steve Brust"');
});

test("searchWorks with author only omits the title term, sorts newest first, and raises the result limit", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ numFound: 0, docs: [] })));
  vi.stubGlobal("fetch", fetchMock);
  const p = openLibraryProvider(createTestDb());
  await p.searchWorks({ author: "Jim Butcher" });
  const calledUrl = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
  expect(calledUrl).toContain('q=author:"Jim Butcher"');
  expect(calledUrl).not.toContain("title:");
  expect(calledUrl).toContain("sort=new");
  expect(calledUrl).toContain("limit=25");
});

test("searchWorks with backlist: true requests depth instead of recency", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ numFound: 0, docs: [] })));
  vi.stubGlobal("fetch", fetchMock);
  const p = openLibraryProvider(createTestDb());
  await p.searchWorks({ author: "Jim Butcher", backlist: true });
  const calledUrl = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
  expect(calledUrl).not.toContain("sort=");
  expect(calledUrl).toContain("limit=100");
});

test("searchWorks carries language through, collapsing the array and normalizing MARC codes", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = openLibraryProvider(createTestDb());
  const results = await p.searchWorks({ author: "Steven Brust" });
  expect(results[0].language).toBe("en");
});

test("searchWorks requests the language field and leaves it undefined when absent", async () => {
  const doc = { key: "/works/OL1W", title: "Untitled", author_name: ["A"], isbn: [] };
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ numFound: 1, docs: [doc] })));
  vi.stubGlobal("fetch", fetchMock);
  const p = openLibraryProvider(createTestDb());
  const results = await p.searchWorks({ author: "A" });
  const calledUrl = new URL(fetchMock.mock.calls[0][0] as string);
  const fields = (calledUrl.searchParams.get("fields") ?? "").split(",");
  expect(fields).toContain("language");
  expect(results[0].language).toBeUndefined();
});
