import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("correct-horse", 10);
  process.env.SESSION_SECRET = "test-secret";
});

test("createSessionCookie returns cookie for right password, null for wrong", async () => {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  expect(await createSessionCookie("wrong")).toBeNull();
  const cookie = await createSessionCookie("correct-horse");
  expect(cookie).toContain("__session=");
});

test("requireAuth redirects without session and passes with one", async () => {
  const { createSessionCookie, requireAuth } = await import("../app/lib/auth.server");
  await expect(requireAuth(new Request("http://x/"))).rejects.toMatchObject({ status: 302 });
  const cookie = (await createSessionCookie("correct-horse"))!;
  await expect(
    requireAuth(new Request("http://x/", { headers: { Cookie: cookie } })),
  ).resolves.toBeUndefined();
});
