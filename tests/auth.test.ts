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

test("destroySessionCookie clears an authed session so requireAuth rejects it afterward", async () => {
  const { createSessionCookie, destroySessionCookie, requireAuth } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("correct-horse"))!;
  const cleared = await destroySessionCookie(new Request("http://x/", { headers: { Cookie: cookie } }));
  await expect(
    requireAuth(new Request("http://x/", { headers: { Cookie: cleared } })),
  ).rejects.toMatchObject({ status: 302 });
});

test("the logout route action requires auth, destroys the session, and redirects to /login", async () => {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const { action } = await import("../app/routes/logout");
  const cookie = (await createSessionCookie("correct-horse"))!;

  const res = (await (action as any)({
    request: new Request("http://x/logout", { method: "POST", headers: { Cookie: cookie } }),
    params: {},
  })) as Response;
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/login");
  const newCookie = res.headers.get("Set-Cookie")!;
  expect(newCookie).toContain("__session=");

  const { requireAuth } = await import("../app/lib/auth.server");
  await expect(
    requireAuth(new Request("http://x/", { headers: { Cookie: newCookie } })),
  ).rejects.toMatchObject({ status: 302 });
});

test("the logout route action redirects unauthenticated requests to /login too", async () => {
  const { action } = await import("../app/routes/logout");
  let caught: any;
  try {
    await (action as any)({ request: new Request("http://x/logout", { method: "POST" }), params: {} });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(302);
});
