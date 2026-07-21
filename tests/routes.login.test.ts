import bcrypt from "bcryptjs";
import { afterEach, beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret";
});

afterEach(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
});

test("action returns a wrong-password error instead of redirecting", async () => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  const { action } = await import("../app/routes/login");
  const form = new FormData();
  form.set("password", "nope");
  const data = await (action as any)({
    request: new Request("http://x/login", { method: "POST", body: form }),
  });
  expect(data).toEqual({ error: "Wrong password" });
});

test("action surfaces a clear, actionable error instead of throwing when APP_PASSWORD_HASH is unset", async () => {
  delete process.env.APP_PASSWORD_HASH;
  const { action } = await import("../app/routes/login");
  const form = new FormData();
  form.set("password", "anything");
  const data = await (action as any)({
    request: new Request("http://x/login", { method: "POST", body: form }),
  });
  expect(data.error).toMatch(/APP_PASSWORD_HASH/);
  expect(data.error).toMatch(/\.env/);
});
