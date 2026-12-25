import { afterEach, expect, test, vi } from "vitest";
import "./no-waiting";
import { createTestDb } from "../app/db/client.server";
import { openLibraryProvider } from "../app/providers/openlibrary.server";

afterEach(() => vi.unstubAllGlobals());

/** An Open Library search response holding `n` distinct docs, numbered from `from`. */
function page(n: number, from: number, numFound: number) {
  return new Response(JSON.stringify({
    numFound,
    docs: Array.from({ length: n }, (_, i) => ({
      key: `/works/OL${from + i}W`,
      title: `Book ${from + i}`,
      author_name: ["Prolific Author"],
    })),
  }));
}

function offsetOf(url: string): number {
  return Number(new URL(url).searchParams.get("offset") ?? 0);
}

test("a backlist author search pages until the results run out", async () => {
  const db = createTestDb();
  // 250 matches at 100 per page: two full pages then a short one.
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(page(100, 0, 250))
    .mockResolvedValueOnce(page(100, 100, 250))
    .mockResolvedValueOnce(page(50, 200, 250));
  vi.stubGlobal("fetch", fetchMock);

  const out = await openLibraryProvider(db).searchWorks({ author: "Prolific Author", backlist: true });

  expect(out).toHaveLength(250);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  // Each request must ask for the next slice, or paging would re-fetch page one forever.
  expect(fetchMock.mock.calls.map((c) => offsetOf(String(c[0])))).toEqual([0, 100, 200]);
});

test("a backlist search stops early when a page comes back short", async () => {
  const db = createTestDb();
  // 120 matches: one full page, then a short page that ends it. A third request would
  // mean the loop is trusting numFound over what it actually received.
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(page(100, 0, 120))
    .mockResolvedValueOnce(page(20, 100, 120));
  vi.stubGlobal("fetch", fetchMock);

  const out = await openLibraryProvider(db).searchWorks({ author: "Prolific Author", backlist: true });

  expect(out).toHaveLength(120);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("a backlist search stops at the page cap rather than paging without bound", async () => {
  const db = createTestDb();
  // Every page is full, so only the cap can end this. Without one the loop runs 100 times.
  const fetchMock = vi.fn().mockImplementation((url: string) =>
    Promise.resolve(page(100, offsetOf(String(url)), 10_000)));
  vi.stubGlobal("fetch", fetchMock);

  const out = await openLibraryProvider(db).searchWorks({ author: "Prolific Author", backlist: true });

  expect(fetchMock).toHaveBeenCalledTimes(5);
  expect(out).toHaveLength(500);
  // 20s budget, not 5: cachedFetchJson enforces a 1s politeness interval per request, so five
  // sequential pages take ~4s of real waiting. That cost is the reason BACKLIST_MAX_PAGES is 5.
}, 20_000);

test("the routine sweep still makes exactly one request", async () => {
  const db = createTestDb();
  // Not a backlist pass: it wants the newest few, not a catalogue. Paging here would
  // multiply every scheduled sweep across every followed author.
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(page(25, 0, 250)));
  vi.stubGlobal("fetch", fetchMock);

  const out = await openLibraryProvider(db).searchWorks({ author: "Prolific Author" });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(out).toHaveLength(25);
  expect(String(fetchMock.mock.calls[0][0])).toContain("sort=new");
});

test("a title search does not page", async () => {
  const db = createTestDb();
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(page(10, 0, 500)));
  vi.stubGlobal("fetch", fetchMock);

  await openLibraryProvider(db).searchWorks({ title: "Some Book" });

  expect(fetchMock).toHaveBeenCalledTimes(1);
});
