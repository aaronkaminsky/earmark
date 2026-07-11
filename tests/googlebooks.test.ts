import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { googleBooksProvider } from "../app/providers/googlebooks.server";

const fixture = JSON.parse(readFileSync("tests/fixtures/googlebooks-volumes.json", "utf8"));
afterEach(() => vi.unstubAllGlobals());

test("searchWorks maps volumes to WorkCandidates", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))));
  const p = googleBooksProvider(createTestDb());
  const [c] = await p.searchWorks({ title: "The Incrementalists" });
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

test("searchWorks strips embedded double quotes from title/author before querying", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ totalItems: 0 })));
  vi.stubGlobal("fetch", fetchMock);
  const p = googleBooksProvider(createTestDb());
  await p.searchWorks({ title: 'The "Great" Book', author: 'Steven "Steve" Brust' });
  const calledUrl = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
  expect(calledUrl).toContain('intitle:"The Great Book" inauthor:"Steven Steve Brust"');
});
