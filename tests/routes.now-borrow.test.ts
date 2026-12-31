import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

test("Now sends each Up next row's author", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { series } = await import("../app/db/schema");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const { setSeriesFollowStatus } = await import("../app/lib/follows.server");
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const route = await import("../app/routes/_app._index");
  const db = getDb();
  const add = (title: string, seriesPosition: number) => ingestCandidate(db, {
    provider: "t", externalId: title, title, authors: ["Ada Quill"], isbns: [], seriesName: "Salt Roads", seriesPosition,
  }).workId;
  upsertLibraryEntry(db, add("Fog", 1), { status: "read" });
  add("Night Ferry", 2);
  setSeriesFollowStatus(db, db.select().from(series).get()!.id, "active");
  const request = new Request("http://x/", { headers: { Cookie: (await createSessionCookie("pw"))! } });
  const data = await (route.loader as any)({ request, params: {} });
  expect(data.upNext.rows.map((r: any) => [r.title, r.creator])).toEqual([["Night Ferry", "Ada Quill"]]);
});
