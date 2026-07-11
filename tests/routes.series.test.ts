import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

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

test("series loader tolerates non-numeric id", async () => {
  const { loader } = await import("../app/routes/_app.series.$id");
  const result = await (loader as any)({
    request: await authedRequest("http://x/series/abc"),
    params: { id: "abc" },
  });
  expect(result.seriesName).toBe("(unknown)");
  expect(result.works).toEqual([]);
});

test("series loader tolerates unknown numeric id", async () => {
  const { loader } = await import("../app/routes/_app.series.$id");
  const result = await (loader as any)({
    request: await authedRequest("http://x/series/999999"),
    params: { id: "999999" },
  });
  expect(result.seriesName).toBe("(unknown)");
  expect(result.works).toEqual([]);
  expect(result.lastReadWorkId).toBe(null);
  expect(result.nextUnreadWorkId).toBe(null);
});
