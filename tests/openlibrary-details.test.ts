import { afterEach, expect, test, vi } from "vitest";
import "./no-waiting";
import { createTestDb } from "../app/db/client.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
import { openLibraryProvider } from "../app/providers/openlibrary.server";

afterEach(() => vi.unstubAllGlobals());
function serve(pages: Record<string, unknown>) {
  const mock = vi.fn(async (url: string) => {
    const body = pages[url.replace("https://openlibrary.org", "")];
    return typeof body === "number" ? new Response("", { status: body }) : new Response(JSON.stringify(body));
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
const get = (key: string) => openLibraryProvider(createTestDb()).detailsById!(key);

test("a description may be plain text or wrapped, and missing fields are empty", async () => {
  serve({ "/works/OL1W.json": { description: "Plain", subjects: ["War", 3] }, "/works/OL2W.json": { description: { value: "Wrapped" } }, "/works/OL3W.json": {} });
  expect(await get("/works/OL1W")).toEqual({ description: "Plain", subjects: ["War"] });
  expect(await get("/works/OL2W")).toEqual({ description: "Wrapped", subjects: [] });
  expect(await get("/works/OL3W")).toEqual({ description: null, subjects: [] });
}, 15_000);

test("one redirect is followed; a loop, a missing work and an odd id are null", async () => {
  const mock = serve({
    "/works/OL1W.json": { type: { key: "/type/redirect" }, location: "/works/OL2W" }, "/works/OL2W.json": { description: "Moved" },
    "/works/OL4W.json": { type: { key: "/type/redirect" }, location: "/works/OL4W" }, "/works/OL9W.json": 404,
  });
  expect(await get("/works/OL1W")).toEqual({ description: "Moved", subjects: [] });
  expect(await get("/works/OL4W")).toBeNull();
  expect(await get("/works/OL9W")).toBeNull();
  const calls = mock.mock.calls.length;
  expect(await get("../evil?x=")).toBeNull();
  expect(mock.mock.calls.length).toBe(calls);
}, 15_000);

test("an outage is thrown, not taken for an answer", async () => {
  serve({ "/works/OL5W.json": 503 });
  await expect(get("/works/OL5W")).rejects.toBeInstanceOf(ProviderUnavailableError);
}, 15_000);
