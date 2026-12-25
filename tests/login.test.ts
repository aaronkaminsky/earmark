import bcrypt from "bcryptjs";
import { beforeEach, expect, test, vi } from "vitest";
import { createLoginThrottle, waitText } from "../app/lib/login-throttle";

beforeEach(() => {
  vi.resetModules();
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("right", 4);
  process.env.SESSION_SECRET = "test-secret";
});

const MIN = 60_000;

test("five wrong tries are free, then the wait doubles up to 15 minutes", () => {
  let t = 1_000_000;
  const throttle = createLoginThrottle(() => t);
  for (let i = 0; i < 4; i++) { throttle.failed(); expect(throttle.waitMs()).toBe(0); }
  const waits = [];
  for (let i = 0; i < 7; i++) { throttle.failed(); waits.push(throttle.waitMs()); t += throttle.waitMs(); }
  expect(waits).toEqual([0.5 * MIN, MIN, 2 * MIN, 4 * MIN, 8 * MIN, 15 * MIN, 15 * MIN]);
});

test("a right password, or a quiet quarter hour, starts the count over", () => {
  let t = 1_000_000;
  const throttle = createLoginThrottle(() => t);
  for (let i = 0; i < 5; i++) throttle.failed();
  throttle.succeeded();
  throttle.failed();
  expect(throttle.waitMs()).toBe(0);
  for (let i = 0; i < 4; i++) throttle.failed();
  t += 0.5 * MIN + 15 * MIN + 1;
  expect(throttle.waitMs()).toBe(0);
  throttle.failed();
  expect(throttle.waitMs()).toBe(0);
});

test("the wait is told in seconds, then minutes, rounded up", () => {
  expect(waitText(29_001)).toBe("Too many wrong passwords. Try again in 30 seconds.");
  expect(waitText(61_000)).toBe("Too many wrong passwords. Try again in 2 minutes.");
  expect(waitText(500)).toBe("Too many wrong passwords. Try again in 1 second.");
});

async function logIn(password: string, headers: Record<string, string> = {}) {
  const { action } = await import("../app/routes/login");
  const request = new Request("http://x/login", { method: "POST", body: new URLSearchParams({ password }), headers });
  return (action as any)({ request, params: {} });
}

test("while waiting, even the right password is refused, without being checked", async () => {
  for (let i = 0; i < 5; i++) expect(await logIn("wrong")).toEqual({ error: "Wrong password" });
  const compare = vi.spyOn(bcrypt, "compareSync");
  const refused = await logIn("right");
  expect(refused.init.status).toBe(429);
  expect(refused.data.error).toMatch(/^Too many wrong passwords\. Try again in \d+ seconds\.$/);
  expect(compare).not.toHaveBeenCalled();
  compare.mockRestore();
});

test("a login over HTTPS gets a cookie only HTTPS sends; one over plain HTTP still works", async () => {
  const secure = (res: Response) => /;\s*Secure/i.test(res.headers.get("Set-Cookie")!);
  expect(secure(await logIn("right", { Origin: "https://earmark.example.ts.net" }))).toBe(true);
  expect(secure(await logIn("right", { Origin: "http://192.168.1.5:3000" }))).toBe(false);
  expect(secure(await logIn("right"))).toBe(false);
});
