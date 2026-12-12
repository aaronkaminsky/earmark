import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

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

test.each(["http://x/follows", "http://x/follows?x=1"])("%s redirects to the Followed series filter", async (url) => {
  const { loader } = await import("../app/routes/_app.follows");
  let caught: any;
  try {
    await (loader as any)({ request: await authedRequest(url) });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(302);
  expect(caught.headers.get("location")).toBe("/series?follow=active");
});

test("app layout loader exposes the Tidy up count", async () => {
  const { loader } = await import("../app/routes/_app");
  const data = await (loader as any)({ request: await authedRequest("http://x/") });
  expect(typeof data.tidyCount).toBe("number");
});
