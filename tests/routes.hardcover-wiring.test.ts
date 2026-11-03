import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test, vi } from "vitest";
import { getDb } from "../app/db/client.server";
import { release, series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { CANON_ISBN } from "../app/providers/fixture.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

async function authed(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}
const post = (url: string, fields: Record<string, string>) =>
  authed(url, { method: "POST", body: new URLSearchParams(fields) });

let seriesId = 0;
function seedCanon() {
  const db = getDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "cn1", title: "Canon Dawn", authors: ["Canon Testauthor"],
    isbns: [CANON_ISBN], seriesName: "Canon Saga", seriesPosition: 1 });
  upsertLibraryEntry(db, workId, { status: "read" });
  seriesId = db.select().from(series).all().find((s) => s.name === "Canon Saga")!.id;
  setSeriesFollowStatus(db, seriesId, "active");
}
const hardcoverRows = () => getDb().select().from(release).where(eq(release.provider, "hardcover")).all().map((r) => r.title).sort();
const reset = () => getDb().delete(release).run();
const expected = ["Canon End", "Canon Fall", "Canon Rising"];

test("the dashboard's background check uses the series source", async () => {
  seedCanon();
  const { loader } = await import("../app/routes/_app._index");
  await (loader as any)({ request: await authed("http://x/"), params: {} });
  await vi.waitFor(() => expect(hardcoverRows()).toEqual(expected));
});

test("the follows page's check uses the series source", async () => {
  reset();
  const { action } = await import("../app/routes/_app.follows");
  await (action as any)({ request: await post("http://x/follows", { intent: "check" }), params: {} });
  await vi.waitFor(() => expect(hardcoverRows()).toEqual(expected));
});

test("the releases page's check uses the series source", async () => {
  reset();
  const { action } = await import("../app/routes/_app.releases");
  await (action as any)({ request: await post("http://x/releases", { intent: "check" }), params: {} });
  await vi.waitFor(() => expect(hardcoverRows()).toEqual(expected));
});

test("Find missing books on the series page uses the series source", async () => {
  reset();
  const { action } = await import("../app/routes/_app.series_.$id");
  await (action as any)({ request: await post(`http://x/series/${seriesId}`, { intent: "find_missing" }), params: { id: String(seriesId) } });
  expect(hardcoverRows()).toEqual(expected);
});
