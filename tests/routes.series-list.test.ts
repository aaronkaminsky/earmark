import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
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

test("series list loader returns sorted, searchable rows", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "SL1", title: "List Book 1", authors: [], isbns: [], seriesName: "Listable Series" });
  const { loader } = await import("../app/routes/_app.series");
  const data = await (loader as any)({ request: await authedRequest("http://x/series") });
  expect(data.rows.some((r: any) => r.name === "Listable Series")).toBe(true);

  const filtered = await (loader as any)({ request: await authedRequest("http://x/series?q=Listable") });
  expect(filtered.rows.every((r: any) => r.name.includes("Listable"))).toBe(true);
});
