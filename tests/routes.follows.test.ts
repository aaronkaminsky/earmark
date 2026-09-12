import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { follow, series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";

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

test("follows loader lists follows; status action updates them", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "FL1", title: "Book A", authors: [], isbns: [], seriesName: "Series A" });
  ingestCandidate(db, { provider: "t", externalId: "FL2", title: "Book B", authors: [], isbns: [], seriesName: "Series B" });
  const all = db.select().from(series).all();
  const a = all.find((s) => s.name === "Series A")!;
  const b = all.find((s) => s.name === "Series B")!;
  setSeriesFollowStatus(db, a.id, "active");
  setSeriesFollowStatus(db, b.id, "archived");

  const { loader, action } = await import("../app/routes/_app.follows");
  const data = await (loader as any)({ request: await authedRequest("http://x/follows") });
  expect(data.rows.map((r: any) => r.seriesName)).toEqual(["Series A", "Series B"]);

  const [bf] = db.select().from(follow).all().filter((f) => f.targetId === b.id);
  const fd = new FormData();
  fd.set("intent", "status");
  fd.set("followId", String(bf.id));
  fd.set("status", "active");
  const res = (await (action as any)({
    request: await authedRequest("http://x/follows", { method: "POST", body: fd }),
  })) as Response;
  expect(res.status).toBe(302);
  expect(db.select().from(follow).all().find((f) => f.id === bf.id)?.status).toBe("active");

  const bad = new FormData();
  bad.set("intent", "status");
  bad.set("followId", String(bf.id));
  bad.set("status", "nope");
  let caught: any;
  try {
    await (action as any)({ request: await authedRequest("http://x/follows", { method: "POST", body: bad }) });
  } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});

test("app layout loader exposes new-release count", async () => {
  const { loader } = await import("../app/routes/_app");
  const data = await (loader as any)({ request: await authedRequest("http://x/") });
  expect(typeof data.newReleases).toBe("number");
});
