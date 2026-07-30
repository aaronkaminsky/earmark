import path from "node:path";
import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { flatRoutes } from "@react-router/fs-routes";
import { matchRoutes } from "react-router";
import { getDb } from "../app/db/client.server";
import { ingestCandidate } from "../app/lib/catalog.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

test("/series/new resolves to the new-series route, not /series/:id", async () => {
  (globalThis as any).__reactRouterAppDirectory = path.resolve("app");
  const routes = await flatRoutes();
  const matched = matchRoutes(routes as any, "/series/new");
  expect(matched?.map((m: any) => m.route.file)).toEqual([
    "routes/_app.tsx",
    "routes/_app.series_.new.tsx",
  ]);
});

test("new-series loader returns no works without an author query", async () => {
  const db = getDb();
  ingestCandidate(db, {
    provider: "t", externalId: "NL1", title: "Nobody Searched For This",
    authors: ["Unqueried Author"], isbns: [],
  });
  const { loader } = await import("../app/routes/_app.series_.new");
  const data = await (loader as any)({ request: await authedRequest("http://x/series/new") });
  expect(data.works).toEqual([]);
  expect(data.name).toBe("");
  expect(data.author).toBe("");
  expect(data.mediaType).toBe("book");
});

test("new-series loader prefills positions by year with nulls last", async () => {
  const db = getDb();
  ingestCandidate(db, {
    provider: "t", externalId: "NP0", title: "No Year At All",
    authors: ["Prefill Author"], isbns: [],
  });
  ingestCandidate(db, {
    provider: "t", externalId: "NP2", title: "Later Book",
    authors: ["Prefill Author"], isbns: [], firstPublicationYear: 2021,
  });
  ingestCandidate(db, {
    provider: "t", externalId: "NP1", title: "Earlier Book",
    authors: ["Prefill Author"], isbns: [], firstPublicationYear: 2020,
  });

  const { loader } = await import("../app/routes/_app.series_.new");
  const data = await (loader as any)({
    request: await authedRequest("http://x/series/new?name=Prefill+Series&mediaType=book&author=Prefill"),
  });
  expect(data.name).toBe("Prefill Series");
  expect(data.author).toBe("Prefill");
  expect(data.works.map((w: any) => [w.title, w.defaultPosition])).toEqual([
    ["Earlier Book", 1],
    ["Later Book", 2],
    ["No Year At All", 3],
  ]);
  expect(data.works[0].authorName).toBe("Prefill Author");
});

test("new-series loader falls back to book for an unknown media type", async () => {
  const { loader } = await import("../app/routes/_app.series_.new");
  const data = await (loader as any)({
    request: await authedRequest("http://x/series/new?mediaType=vinyl&author=Prefill"),
  });
  expect(data.mediaType).toBe("book");
});
