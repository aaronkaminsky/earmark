import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { CANON_ISBN } from "../app/providers/fixture.server";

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

function seedSeries(name: string, isbn: string): number {
  ingestCandidate(getDb(), { provider: "t", externalId: `${name}-1`, title: `${name} One`, authors: ["A"],
    isbns: [isbn], seriesName: name, seriesPosition: 1 });
  return getDb().select().from(series).all().find((s) => s.name === name)!.id;
}

async function act(id: number, fields: Record<string, string>): Promise<Response> {
  const { action } = await import("../app/routes/_app.series_.$id");
  return (action as any)({
    request: await authedRequest(`http://x/series/${id}`, { method: "POST", body: new URLSearchParams(fields) }),
    params: { id: String(id) },
  });
}

async function load(id: number) {
  const { loader } = await import("../app/routes/_app.series_.$id");
  return (loader as any)({ request: await authedRequest(`http://x/series/${id}`), params: { id: String(id) } });
}

const row = (id: number) => getDb().select().from(series).where(eq(series.id, id)).get()!;

test("the loader exposes a fresh series' Hardcover state, and hides it with no source", async () => {
  const id = seedSeries("Loader Saga", "9780000000202");
  expect((await load(id)).hardcover).toEqual({ status: null, name: null, slug: null });
  delete process.env.FIXTURE_PROVIDERS;
  try {
    expect((await load(id)).hardcover).toBeNull();
  } finally {
    process.env.FIXTURE_PROVIDERS = "1";
  }
});

test("hardcover_set with a Hardcover URL sets the series manually", async () => {
  const id = seedSeries("Set Saga", "9780000000203");
  const res = await act(id, { intent: "hardcover_set", ref: "https://hardcover.app/series/canon-saga" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(row(id)).toMatchObject({ hardcoverStatus: "manual", hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga" });
});

test("hardcover_set with a foreign URL reports the error and changes nothing", async () => {
  const id = seedSeries("Bad Ref Saga", "9780000000204");
  const res = await act(id, { intent: "hardcover_set", ref: "https://example.com/x" });
  expect(decodeURIComponent(res.headers.get("Location")!)).toMatch(/hardcoverError=.*URL or id/);
  expect(row(id).hardcoverStatus).toBeNull();
});

test("hardcover_unlink marks the series unlinked", async () => {
  const id = seedSeries("Unlink Saga", "9780000000205");
  await act(id, { intent: "hardcover_unlink" });
  expect(row(id).hardcoverStatus).toBe("unlinked");
});

test("hardcover_match resolves by ISBN and name", async () => {
  const id = seedSeries("Canon Saga Match", CANON_ISBN);
  const res = await act(id, { intent: "hardcover_match" });
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(row(id)).toMatchObject({ hardcoverStatus: "matched", hardcoverName: "Canon Saga" });
});
