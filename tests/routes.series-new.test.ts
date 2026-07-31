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

test("new-series action creates the series with links, positions and a follow", async () => {
  const db = getDb();
  const a = ingestCandidate(db, {
    provider: "t", externalId: "CR1", title: "Create Book One",
    authors: ["Create Author"], isbns: [], firstPublicationYear: 2010,
  }).workId;
  const b = ingestCandidate(db, {
    provider: "t", externalId: "CR2", title: "Create Book Two",
    authors: ["Create Author"], isbns: [], firstPublicationYear: 2011,
  }).workId;

  const form = new FormData();
  form.set("name", "Created Series");
  form.set("mediaType", "book");
  form.append("workId", String(a));
  form.set(`position_${a}`, "1");
  form.append("workId", String(b));
  form.set(`position_${b}`, "2");
  form.set("follow", "on");

  const { action } = await import("../app/routes/_app.series_.new");
  const res = (await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  })) as Response;
  expect(res.status).toBe(302);

  const seriesId = Number(res.headers.get("Location")!.split("/").pop());
  const { seriesProgress } = await import("../app/lib/series.server");
  const p = seriesProgress(db, seriesId);
  expect(p.seriesName).toBe("Created Series");
  expect(p.works.map((w) => [w.title, w.position])).toEqual([
    ["Create Book One", 1],
    ["Create Book Two", 2],
  ]);

  const { getSeriesFollow } = await import("../app/lib/follows.server");
  expect(getSeriesFollow(db, seriesId)?.status).toBe("active");
});

test("new-series action stores a null position for a ticked work with a cleared position", async () => {
  const db = getDb();
  const w = ingestCandidate(db, {
    provider: "t", externalId: "NULLP1", title: "Unpositioned Book",
    authors: ["Nullpos Author"], isbns: [],
  }).workId;

  const form = new FormData();
  form.set("name", "Nullpos Series");
  form.set("mediaType", "book");
  form.append("workId", String(w));
  form.set(`position_${w}`, "");

  const { action } = await import("../app/routes/_app.series_.new");
  const res = (await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  })) as Response;
  const seriesId = Number(res.headers.get("Location")!.split("/").pop());
  const { seriesProgress } = await import("../app/lib/series.server");
  expect(seriesProgress(db, seriesId).works.map((x) => x.position)).toEqual([null]);
});

test("new-series action creates a series with zero works and no follow when unticked", async () => {
  const db = getDb();
  const form = new FormData();
  form.set("name", "Empty Series");
  form.set("mediaType", "book");

  const { action } = await import("../app/routes/_app.series_.new");
  const res = (await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  })) as Response;
  expect(res.status).toBe(302);

  const seriesId = Number(res.headers.get("Location")!.split("/").pop());
  const { seriesProgress } = await import("../app/lib/series.server");
  expect(seriesProgress(db, seriesId).works).toEqual([]);
  const { getSeriesFollow } = await import("../app/lib/follows.server");
  expect(getSeriesFollow(db, seriesId)).toBe(null);
});

test("new-series action returns an inline error and a link for a duplicate normalized name", async () => {
  const form = new FormData();
  form.set("name", "Dupe Target Series");
  form.set("mediaType", "book");
  const { action } = await import("../app/routes/_app.series_.new");
  const first = (await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  })) as Response;
  const existingId = Number(first.headers.get("Location")!.split("/").pop());

  const dupe = new FormData();
  dupe.set("name", "The Dupe Target Series!");
  dupe.set("mediaType", "book");
  const result = await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: dupe }),
  });
  expect(result.existingSeriesId).toBe(existingId);
  expect(result.error).toMatch(/already exists/);
});

test("new-series action returns an inline error for a blank name", async () => {
  const form = new FormData();
  form.set("name", "   ");
  form.set("mediaType", "book");
  const { action } = await import("../app/routes/_app.series_.new");
  const result = await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  });
  expect(result.error).toMatch(/name/i);
  expect(result.existingSeriesId).toBe(null);
});

test("new-series action 400s on an unknown media type", async () => {
  const form = new FormData();
  form.set("name", "Bad Type Series");
  form.set("mediaType", "vinyl");
  const { action } = await import("../app/routes/_app.series_.new");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("new-series action 400s on a non-integer work id", async () => {
  const form = new FormData();
  form.set("name", "Bad Work Series");
  form.set("mediaType", "book");
  form.append("workId", "not-a-number");
  const { action } = await import("../app/routes/_app.series_.new");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("new-series action 400s on a blank work id", async () => {
  const form = new FormData();
  form.set("name", "Blank Work Series");
  form.set("mediaType", "book");
  form.append("workId", "");
  const { action } = await import("../app/routes/_app.series_.new");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("new-series action 400s on a non-numeric position", async () => {
  const db = getDb();
  const w = ingestCandidate(db, {
    provider: "t", externalId: "BADPOS1", title: "Badpos Book",
    authors: ["Badpos Author"], isbns: [],
  }).workId;
  const form = new FormData();
  form.set("name", "Bad Position Series");
  form.set("mediaType", "book");
  form.append("workId", String(w));
  form.set(`position_${w}`, "abc");
  const { action } = await import("../app/routes/_app.series_.new");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("new-series action stores a decimal position for a ticked work", async () => {
  const db = getDb();
  const w = ingestCandidate(db, {
    provider: "t", externalId: "DECPOS1", title: "Decpos Book",
    authors: ["Decpos Author"], isbns: [],
  }).workId;

  const form = new FormData();
  form.set("name", "Decpos Series");
  form.set("mediaType", "book");
  form.append("workId", String(w));
  form.set(`position_${w}`, "1.5");

  const { action } = await import("../app/routes/_app.series_.new");
  const res = (await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  })) as Response;
  const seriesId = Number(res.headers.get("Location")!.split("/").pop());
  const { seriesProgress } = await import("../app/lib/series.server");
  expect(seriesProgress(db, seriesId).works.map((x) => x.position)).toEqual([1.5]);
});

test("new-series action leaves the existing series' works untouched on a duplicate name", async () => {
  const db = getDb();
  const form = new FormData();
  form.set("name", "Dupe Preserve Series");
  form.set("mediaType", "book");
  const { action } = await import("../app/routes/_app.series_.new");
  const first = (await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: form }),
  })) as Response;
  const existingId = Number(first.headers.get("Location")!.split("/").pop());

  const w2 = ingestCandidate(db, {
    provider: "t", externalId: "DUPEPRES1", title: "Dupe Preserve Book",
    authors: ["Dupe Preserve Author"], isbns: [],
  }).workId;

  const dupe = new FormData();
  dupe.set("name", "The Dupe Preserve Series!");
  dupe.set("mediaType", "book");
  dupe.append("workId", String(w2));
  dupe.set(`position_${w2}`, "1");
  await (action as any)({
    request: await authedRequest("http://x/series/new", { method: "POST", body: dupe }),
  });

  const { seriesProgress } = await import("../app/lib/series.server");
  expect(seriesProgress(db, existingId).works).toEqual([]);
});
