import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function seedOne() {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "E1", title: 'Say "Hi"', authors: ["A, B"], isbns: ["9780000000002"],
  });
  upsertLibraryEntry(db, workId, { status: "read", notes: "line1\nline2" });
}

test("json and csv exports round-trip content", async () => {
  await seedOne();
  const { loader } = await import("../app/routes/_app.export");
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;

  const jsonRes: Response = await (loader as any)({
    request: new Request("http://x/export?format=json", { headers: { Cookie: cookie } }),
  });
  const data = await jsonRes.json();
  expect(data[0]).toMatchObject({ title: 'Say "Hi"', status: "read", isbn13: "9780000000002" });

  const csvRes: Response = await (loader as any)({
    request: new Request("http://x/export?format=csv", { headers: { Cookie: cookie } }),
  });
  const csv = await csvRes.text();
  expect(csv.split("\n")[0]).toBe("title,authors,series,series_position,media_type,status,rating,notes,isbn13");
  expect(csv).toContain('"Say ""Hi"""');
});
