import { afterEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { googleBooksProvider } from "../app/providers/googlebooks.server";

afterEach(() => vi.unstubAllGlobals());

/** A Google Books volumes response. Each entry is [title, ...authors]. */
function volumes(...entries: [string, ...string[]][]) {
  return new Response(JSON.stringify({
    totalItems: entries.length,
    items: entries.map(([title, ...authors], i) => ({
      id: `GB-${i}`,
      volumeInfo: { title, authors },
    })),
  }));
}

test("an author search asks for a quoted phrase, not the dead inauthor operator", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn().mockImplementation(() =>
    Promise.resolve(volumes(["Jhereg", "Steven Brust"])));
  vi.stubGlobal("fetch", fetchMock);

  await googleBooksProvider(db).searchWorks({ author: "Steven Brust" });

  const url = String(fetchMock.mock.calls[0][0]);
  // Measured 2026-10-11: inauthor: returns totalItems 0 for every author while a bare
  // quoted phrase returns results, so the operator must not reappear here.
  expect(url).not.toContain("inauthor");
  expect(decodeURIComponent(url)).toContain('"Steven Brust"');
});

test("an author search keeps only volumes that actually credit that author", async () => {
  const db = createTestDb();
  // A plain phrase matches books by, about, and merely mentioning the person: measured
  // 55% precision for Steven Brust. The provider filters so noise never leaves it.
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(volumes(
    ["Jhereg", "Steven Brust"],
    ["A Critical Study of Steven Brust", "Someone Else"],
    ["The Incrementalists", "Steven Brust", "Skyler White"],
    ["Unrelated Fantasy", "Other Author"],
  )));
  vi.stubGlobal("fetch", fetchMock);

  const out = await googleBooksProvider(db).searchWorks({ author: "Steven Brust" });

  expect(out.map((c) => c.title)).toEqual(["Jhereg", "The Incrementalists"]);
});

test("the author filter ignores case and punctuation differences", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(volumes(
    ["Some Dresden Book", "jim butcher"],
    ["Another One", "Jim  Butcher"],
  )));
  vi.stubGlobal("fetch", fetchMock);

  const out = await googleBooksProvider(db).searchWorks({ author: "Jim Butcher" });

  expect(out).toHaveLength(2);
});

test("a title search makes no request at all", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);

  const out = await googleBooksProvider(db).searchWorks({ title: "Dune" });

  // intitle: is as dead as inauthor:, and Open Library already serves title search.
  // Issuing a request that can only return nothing is wasted quota and a 503 risk.
  expect(out).toEqual([]);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("a title-and-author search makes no request at all", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);

  const out = await googleBooksProvider(db).searchWorks({ title: "Dune", author: "Frank Herbert" });

  expect(out).toEqual([]);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("lookupByIsbn makes no request and reports no hit", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);

  const out = await googleBooksProvider(db).lookupByIsbn("9780765334220");

  // resolve.server.ts tries each provider per ISBN and takes the first hit, so returning
  // null here costs nothing: Open Library already answers that path.
  expect(out).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("a volume's description comes along, for a row no other source has a plot for", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
    items: [{ id: "GB-1", volumeInfo: { title: "Jhereg", authors: ["Steven Brust"], description: "An assassin and his jhereg." } }],
  }))));
  const [c] = await googleBooksProvider(createTestDb()).searchWorks({ author: "Steven Brust" });
  expect(c.description).toBe("An assassin and his jhereg.");
});
