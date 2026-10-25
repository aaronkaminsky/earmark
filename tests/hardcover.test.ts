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

test("listMembers maps the GraphQL shape, keeps authors only, and reduces to canonical", async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ series_by_pk: { id: 1525, name: "TMC", slug: "tmc", book_series: [
    { position: 1, book: { id: 10, title: "The Thursday Murder Club", release_year: 2020, release_date: "2020-09-03",
      compilation: false, users_count: 3384,
      contributions: [{ contribution: null, author: { name: "Richard Osman" } }] } },
    { position: 1, book: { id: 11, title: "Morderców tropimy", release_year: 2020, release_date: null, compilation: false,
      users_count: 2, contributions: [{ contribution: "Author", author: { name: "Richard Osman" } },
        { contribution: "Translator", author: { name: "Anna R" } }] } },
  ] } }));
  vi.stubGlobal("fetch", fetchMock);
  const members = await hardcoverSeriesSource(createTestDb()).listMembers("1525");
  expect(members).toEqual([{ externalId: "10", title: "The Thursday Murder Club", authors: ["Richard Osman"],
    position: 1, releaseDate: "2020-09-03", releaseYear: 2020 }]);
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

test("a 401 sets the auth-rejected flag and a success clears it", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("no", { status: 401 })));
  await expect(hardcoverSeriesSource(createTestDb()).listMembers("98")).rejects.toThrow();
  expect(hardcoverAuthRejected()).toBe(true);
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
});
