import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

async function load(url: string): Promise<any> {
  const { loader } = await import("../app/routes/_app._index");
  try {
    return await (loader as any)({ request: await authedRequest(url), params: {} });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

test("old library links on / redirect to /library with the same query", async () => {
  for (const query of ["?q=dune&status=read", "?removed=Foo", "?sort=title&dir=asc", "?type=movie"]) {
    const res = await load(`http://x/${query}`);
    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(`/library${query}`);
  }
});

test("/ with no library params is Now", async () => {
  for (const url of ["http://x/", "http://x/?index", "http://x/?utm=1"]) {
    const data = await load(url);
    expect(data).not.toBeInstanceOf(Response);
    expect(data).toHaveProperty("backup");
    expect(data).toHaveProperty("releaseCheck");
  }
});

test("Now reports backup health: stale with no backup, ok after a fresh one", async () => {
  const db = getDb();
  const { jobRun } = await import("../app/db/schema");
  expect((await load("http://x/")).backup).toEqual({ kind: "stale", lastOkAt: null });
  const at = new Date().toISOString();
  db.insert(jobRun).values({ type: "backup", status: "done", startedAt: at, finishedAt: at }).run();
  expect((await load("http://x/")).backup).toEqual({ kind: "ok", lastOkAt: at });
});

/** A followed series matched to the fixture's Compare Saga (HC-CMP-1..4), with book 1 read. */
async function seedCompare(name: string): Promise<number> {
  const db = getDb();
  const { eq } = await import("drizzle-orm");
  const { series } = await import("../app/db/schema");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const { setSeriesFollowStatus } = await import("../app/lib/follows.server");
  const { workId } = ingestCandidate(db, { provider: "t", externalId: `${name}-1`, title: "Compare Dawn",
    authors: ["Compare Testauthor"], isbns: [], seriesName: name, seriesPosition: 1 });
  upsertLibraryEntry(db, workId, { status: "read" });
  const id = db.select().from(series).all().find((s) => s.name === name)!.id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 9002, hardcoverName: "Compare Saga", hardcoverSlug: "compare-saga" })
    .where(eq(series.id, id)).run();
  setSeriesFollowStatus(db, id, "active");
  const { action } = await import("../app/routes/_app.series_.$id");
  await (action as any)({
    request: await authedRequest(`http://x/series/${id}`, { method: "POST", body: new URLSearchParams({ intent: "compare_load" }) }),
    params: { id: String(id) },
  });
  return id;
}

let compareId: Promise<number> | undefined;
/** The one Compare Saga series this file shares: a second "Compare Dawn" would dedupe into the first work. */
const compareSeries = () => (compareId ??= seedCompare("Now Compare"));

async function act(fields: Record<string, string>): Promise<any> {
  const { action } = await import("../app/routes/_app._index");
  const res = await (action as any)({
    request: await authedRequest("http://x/?index", { method: "POST", body: new URLSearchParams(fields) }),
    params: {},
  });
  // data() results carry their status in `init`; plain objects are a 200.
  return res && typeof res === "object" && "init" in res && "data" in res ? { status: res.init?.status ?? 200, ...res.data } : { status: 200, ...res };
}

const workCount = async () => {
  const { work } = await import("../app/db/schema");
  return getDb().select().from(work).all().length;
};

test("a Hardcover-only next book is offered, and want_series_member adds it as want to read", async () => {
  const id = await compareSeries();
  const row = (await load("http://x/")).upNext.rows.find((r: any) => r.seriesId === id);
  expect(row).toMatchObject({ workId: null, bookId: "HC-CMP-2", status: null });
  const res = await act({ intent: "want_series_member", seriesId: String(id), bookId: "HC-CMP-2" });
  expect(res).toMatchObject({ status: 200, ok: true });
  const after = (await load("http://x/")).upNext.rows.find((r: any) => r.seriesId === id);
  expect(after.workId).toEqual(expect.any(Number));
  expect(after.status).toBe("want_to_read");
});

test("want_series_member with an unknown book id is a 400 with a message and writes nothing", async () => {
  const id = await compareSeries();
  const before = await workCount();
  const res = await act({ intent: "want_series_member", seriesId: String(id), bookId: "HC-NOPE" });
  expect(res.status).toBe(400);
  expect(res.error).toEqual(expect.stringMatching(/\S/));
  expect(await workCount()).toBe(before);
});

test("want_series_member without a Hardcover source is a 400 with a message", async () => {
  const id = await compareSeries();
  const token = process.env.HARDCOVER_API_TOKEN;
  delete process.env.FIXTURE_PROVIDERS;
  delete process.env.HARDCOVER_API_TOKEN;
  try {
    const res = await act({ intent: "want_series_member", seriesId: String(id), bookId: "HC-CMP-2" });
    expect(res.status).toBe(400);
    expect(res.error).toBe("Hardcover is not configured.");
  } finally {
    process.env.FIXTURE_PROVIDERS = "1";
    if (token !== undefined) process.env.HARDCOVER_API_TOKEN = token;
  }
});

test("upNext returns every row (Show all reveals past 5 in place) and counts them all", async () => {
  const db = getDb();
  const { series } = await import("../app/db/schema");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const { setSeriesFollowStatus } = await import("../app/lib/follows.server");
  const before = (await load("http://x/")).upNext.total;
  for (let i = 0; i < 7; i++) {
    const name = `Count Saga ${i}`;
    const first = ingestCandidate(db, { provider: "t", externalId: `${name}-1`, title: `${name} 1`, authors: [], isbns: [], seriesName: name, seriesPosition: 1 }).workId;
    ingestCandidate(db, { provider: "t", externalId: `${name}-2`, title: `${name} 2`, authors: [], isbns: [], seriesName: name, seriesPosition: 2 });
    upsertLibraryEntry(db, first, { status: "read" });
    setSeriesFollowStatus(db, db.select().from(series).all().find((s) => s.name === name)!.id, "active");
  }
  const { upNext } = await load("http://x/");
  expect(upNext.total).toBe(before + 7);
  expect(upNext.rows).toHaveLength(upNext.total);
});

test("Now reports notification health only when a topic is set", async () => {
  const { loader } = await import("../app/routes/_app._index");
  const load = async () => (await (loader as any)({ request: await authedRequest("http://x/") })).notify;
  delete process.env.NTFY_TOPIC;
  expect(await load()).toBeNull();
  process.env.NTFY_TOPIC = "t";
  try {
    expect(await load()).toEqual({ kind: "stale", lastOkAt: null });
  } finally {
    delete process.env.NTFY_TOPIC;
  }
});
