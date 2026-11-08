import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { hardcoverAuthRejected, hardcoverSeriesSource } from "../app/providers/hardcover.server";
import { getSeriesSource } from "../app/providers/index.server";

beforeEach(() => { process.env.HARDCOVER_API_TOKEN = "test-token"; });
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.HARDCOVER_API_TOKEN;
  delete process.env.FIXTURE_PROVIDERS;
});

const ok = (data: unknown) => new Response(JSON.stringify({ data }));
const body = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);

test("listMembers maps the GraphQL shape, keeps authors only, and hides a less-read edition at the same position", async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ series_by_pk: { id: 1525, name: "TMC", slug: "tmc", book_series: [
    { position: 1, book: { id: 10, title: "The Thursday Murder Club", release_year: 2020, release_date: "2020-09-03",
      compilation: false, users_count: 3384,
      contributions: [{ contribution: null, author: { name: "Richard Osman" } },
        { contribution: "Translator", author: { name: "Some Translator" } }] } },
    { position: 1, book: { id: 11, title: "Morderców tropimy", release_year: 2020, release_date: null, compilation: false,
      users_count: 2, contributions: [{ contribution: "Author", author: { name: "Richard Osman" } },
        { contribution: "Translator", author: { name: "Anna R" } }] } },
  ] } }));
  vi.stubGlobal("fetch", fetchMock);
  const members = await hardcoverSeriesSource(createTestDb()).listMembers("1525");
  expect(members).toMatchObject([{ externalId: "10", title: "The Thursday Murder Club", authors: ["Richard Osman"],
    position: 1, releaseDate: "2020-09-03", releaseYear: 2020, group: "main" }]);
  const sent = body(fetchMock.mock.calls[0]);
  expect(sent.variables).toEqual({ id: 1525 });
  expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ authorization: "Bearer test-token" });
}, 15_000);

test("booksByIsbn queries isbn_13 or isbn_10 by length and skips unknown ISBNs", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(ok({ editions: [{ book: { id: 5, book_series: [{ series: { id: 1, name: "S", slug: "s" } }] } }] }))
    .mockResolvedValueOnce(ok({ editions: [] }));
  vi.stubGlobal("fetch", fetchMock);
  const out = await hardcoverSeriesSource(createTestDb()).booksByIsbn(["9781984880970", "0765334224"]);
  expect([...out.entries()]).toEqual([["9781984880970", { bookId: "5", series: [{ externalId: "1", name: "S", slug: "s" }] }]]);
  expect(body(fetchMock.mock.calls[0]).variables).toEqual({ w: { isbn_13: { _eq: "9781984880970" } } });
  expect(body(fetchMock.mock.calls[1]).variables).toEqual({ w: { isbn_10: { _eq: "0765334224" } } });
}, 15_000);

test("findSeries by slug and by id; unknown is null", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(ok({ series: [{ id: 1525, name: "TMC", slug: "tmc" }] }))
    .mockResolvedValueOnce(ok({ series_by_pk: { id: 7, name: "Silo", slug: "silo" } }))
    .mockResolvedValueOnce(ok({ series: [] }));
  vi.stubGlobal("fetch", fetchMock);
  const src = hardcoverSeriesSource(createTestDb());
  expect(await src.findSeries({ slug: "tmc" })).toEqual({ externalId: "1525", name: "TMC", slug: "tmc" });
  expect(await src.findSeries({ id: 7 })).toEqual({ externalId: "7", name: "Silo", slug: "silo" });
  expect(await src.findSeries({ slug: "nope" })).toBeNull();
}, 15_000);

test("a GraphQL error body throws instead of returning partial data", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ errors: [{ message: "field not found" }] }))));
  await expect(hardcoverSeriesSource(createTestDb()).listMembers("99")).rejects.toThrow("field not found");
}, 15_000);

const sharedDb = createTestDb();

test("listMembers skips a null book, tolerates null contributions, and ignores a non-numeric id", async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ series_by_pk: { id: 2, book_series: [
    { position: 1, book: null },
    { position: 2, book: { id: 20, title: "Solo", release_year: 2021, release_date: null, compilation: false,
      users_count: 5, contributions: null } },
  ] } }));
  vi.stubGlobal("fetch", fetchMock);
  const src = hardcoverSeriesSource(createTestDb());
  // Null contributions give no authors; an authorless entry still represents its main number (rule 4).
  const grouping = (await src.listGrouping!("2"))!;
  expect(grouping.hidden).toEqual([]);
  expect(grouping.groups.flatMap((g) => g.members)).toMatchObject([
    { externalId: "20", title: "Solo", authors: [], position: 2, releaseDate: null, releaseYear: 2021, group: "main" }]);
  expect(await src.listMembers("not-a-number")).toBeNull();
  expect(await src.listGrouping!("not-a-number")).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
}, 15_000);

test("listMembers honours the track mode: Issues drops compilation-only volumes that Volumes keeps", async () => {
  const vol = (position: number, id: number) => ({ position, book: { id, title: `Vol. ${position}`, release_year: 2010,
    release_date: null, compilation: true, users_count: 50, contributions: [{ contribution: null, author: { name: "J" } }] } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ series_by_pk: { id: 5, book_series: [vol(1, 51), vol(2, 52)] } })));
  const src = hardcoverSeriesSource(createTestDb());
  expect((await src.listMembers("5"))?.map((m) => m.title)).toEqual(["Vol. 1", "Vol. 2"]);
  expect((await src.listMembers("5", { mode: "volumes" }))?.map((m) => m.title)).toEqual(["Vol. 1", "Vol. 2"]);
  expect(await src.listMembers("5", { mode: "issues" })).toEqual([]);
  expect((await src.listGrouping!("5", { mode: "issues" }))?.hidden.map((h) => h.reason)).toEqual(["other edition", "other edition"]);
}, 15_000);

test("null book_series on an edition and on a series yields empty results, not a throw", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(ok({ editions: [{ book: { id: 6, book_series: null } }] }))
    .mockResolvedValueOnce(ok({ series_by_pk: { id: 3, book_series: null } })));
  const src = hardcoverSeriesSource(createTestDb());
  expect([...(await src.booksByIsbn(["9781984880970"])).values()]).toEqual([{ bookId: "6", series: [] }]);
  expect(await src.listMembers("3")).toEqual([]);
}, 15_000);

test("listMembers returns null for a series Hardcover no longer has", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ series_by_pk: null })));
  expect(await hardcoverSeriesSource(createTestDb()).listMembers("404")).toBeNull();
}, 15_000);

test("a token already prefixed with Bearer is sent unchanged", async () => {
  process.env.HARDCOVER_API_TOKEN = "Bearer abc";
  const fetchMock = vi.fn().mockResolvedValue(ok({ series: [] }));
  vi.stubGlobal("fetch", fetchMock);
  await hardcoverSeriesSource(createTestDb()).findSeries({ slug: "bearer-check" });
  expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ authorization: "Bearer abc" });
}, 15_000);

test("cacheOnly: listMembers is undefined and booksByIsbn empty until a normal call caches them", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(ok({ series_by_pk: { id: 4242, book_series: [
      { position: 1, book: { id: 1, title: "Only", release_year: 2001, release_date: null, compilation: false,
        users_count: 9, contributions: [{ contribution: null, author: { name: "A" } }] } },
    ] } }))
    .mockResolvedValueOnce(ok({ editions: [{ book: { id: 1, book_series: [] } }] }));
  vi.stubGlobal("fetch", fetchMock);
  const db = createTestDb();
  const src = hardcoverSeriesSource(db);
  expect(await src.listMembers("4242", { cacheOnly: true })).toBeUndefined();
  expect((await src.booksByIsbn(["9781111111111"], { cacheOnly: true })).size).toBe(0);
  expect(fetchMock).not.toHaveBeenCalled();
  expect((await src.listMembers("4242"))?.map((m) => m.title)).toEqual(["Only"]);
  await src.booksByIsbn(["9781111111111"]);
  expect((await src.listMembers("4242", { cacheOnly: true }))?.map((m) => m.title)).toEqual(["Only"]);
  expect([...(await src.booksByIsbn(["9781111111111"], { cacheOnly: true })).keys()]).toEqual(["9781111111111"]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
}, 15_000);

test("cacheOnly: listGrouping on an empty cache is undefined, not an error, and does not fetch", async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ series_by_pk: { id: 1, book_series: [
    { position: 1, book: { id: 1, title: "Only", release_year: 2001, release_date: null, compilation: false,
      users_count: 9, contributions: [{ contribution: null, author: { name: "A" } }] } },
  ] } }));
  vi.stubGlobal("fetch", fetchMock);
  const src = hardcoverSeriesSource(createTestDb());
  expect(await src.listGrouping!("1", { cacheOnly: true })).toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
  // Positive control: once a normal call caches it, the cache-only read returns the grouping.
  await src.listGrouping!("1");
  expect((await src.listGrouping!("1", { cacheOnly: true }))?.groups.map((g) => g.kind)).toEqual(["main"]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
}, 15_000);

test("seed the cache for the later cooldown test", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ series: [{ id: 42, name: "Cached", slug: "cached-slug" }] })));
  expect(await hardcoverSeriesSource(sharedDb).findSeries({ slug: "cached-slug" }))
    .toEqual({ externalId: "42", name: "Cached", slug: "cached-slug" });
}, 15_000);

test("a 401 sets the auth-rejected flag and a success clears it", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("no", { status: 401 })));
  await expect(hardcoverSeriesSource(createTestDb()).listMembers("98")).rejects.toThrow();
  expect(hardcoverAuthRejected()).toBe(true);
}, 15_000);

test("a cache hit during the cooldown does not clear the auth-rejected flag", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  expect(await hardcoverSeriesSource(sharedDb).findSeries({ slug: "cached-slug" }))
    .toEqual({ externalId: "42", name: "Cached", slug: "cached-slug" });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(hardcoverAuthRejected()).toBe(true);
});

test("a real success after the cooldown clears the auth-rejected flag", async () => {
  expect(hardcoverAuthRejected()).toBe(true);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.now() + 7 * 3600_000);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ series: [] })));
    await hardcoverSeriesSource(createTestDb()).findSeries({ slug: "after-cooldown" });
    expect(hardcoverAuthRejected()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
}, 15_000);

test("getSeriesSource: null without a token, fixture under FIXTURE_PROVIDERS, else hardcover", () => {
  const db = createTestDb();
  delete process.env.HARDCOVER_API_TOKEN;
  expect(getSeriesSource(db)).toBeNull();
  process.env.FIXTURE_PROVIDERS = "1";
  expect(getSeriesSource(db)?.name).toBe("fixture");
  delete process.env.FIXTURE_PROVIDERS;
  process.env.HARDCOVER_API_TOKEN = "t";
  expect(getSeriesSource(db)?.name).toBe("hardcover");
  process.env.FIXTURE_PROVIDERS = "1";
  expect(getSeriesSource(db)?.name).toBe("fixture");
});
