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
