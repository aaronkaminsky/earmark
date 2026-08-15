import bcrypt from "bcryptjs";
import { afterEach, beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.FIXTURE_VISION;
  delete process.env.VISION_MODEL;
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

test("loader reports a missing key", async () => {
  const { loader } = await import("../app/routes/_app.scan");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.configured).toBe(false);
});

test("loader reports configured when a key is set", async () => {
  process.env.ANTHROPIC_API_KEY = "sk-test";
  const { loader } = await import("../app/routes/_app.scan");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.configured).toBe(true);
});

test("fixture mode needs no key", async () => {
  process.env.FIXTURE_VISION = "1";
  const { loader } = await import("../app/routes/_app.scan");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.configured).toBe(true);
});

test("loader offers exactly the three allowlisted models with their prices", async () => {
  const { loader } = await import("../app/routes/_app.scan");
  const { PRICES } = await import("../app/lib/vision-pricing");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });

  expect(data.models.map((m: any) => m.id))
    .toEqual(["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"]);
  for (const m of data.models) {
    expect(m.prices).toEqual(PRICES[m.id as keyof typeof PRICES]);
    expect(typeof m.label).toBe("string");
  }
  expect(data.defaultModel).toBe("claude-opus-5");
});

test("loader honours VISION_MODEL as the default", async () => {
  process.env.VISION_MODEL = "claude-haiku-4-5";
  const { loader } = await import("../app/routes/_app.scan");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.defaultModel).toBe("claude-haiku-4-5");
});

test("loader reports the running spend", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { recordVisionUsage } = await import("../app/lib/scan.server");
  const { loader } = await import("../app/routes/_app.scan");

  recordVisionUsage(getDb(), { model: "claude-haiku-4-5", inputTokens: 1600, outputTokens: 400 }, 2);

  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.spend.scans).toBe(1);
  expect(data.spend.usd).toBeGreaterThan(0);
});

test("loader requires a session", async () => {
  const { loader } = await import("../app/routes/_app.scan");
  let caught: any;
  try {
    await (loader as any)({ request: new Request("http://x/scan") });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(302);
});
