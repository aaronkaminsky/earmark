import { expect, test } from "vitest";
import { sendPush, waitForServer } from "../app/lib/ntfy.server";

const CONFIG = { server: "https://ntfy.example", topic: "secret-topic" };
const PUSH = { title: `Émile’s "Été" 🎉`, message: "Line one\nLine “two”" };

function recorder(respond: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: unknown, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return respond();
  }) as typeof fetch;
  return { calls, fetchFn };
}

test("a push is JSON posted to the server root, so any title survives and the topic stays out of the URL", async () => {
  const { calls, fetchFn } = recorder(() => new Response("{}"));
  await sendPush(CONFIG, PUSH, fetchFn);
  expect(calls).toHaveLength(1);
  expect(new URL(calls[0].url).href).toBe("https://ntfy.example/");
  expect(calls[0].init.method).toBe("POST");
  expect(JSON.parse(String(calls[0].init.body))).toEqual({ topic: "secret-topic", ...PUSH });
  expect(new Headers(calls[0].init.headers).has("authorization")).toBe(false);
});

test("a token is sent as a bearer token", async () => {
  const { calls, fetchFn } = recorder(() => new Response("{}"));
  await sendPush({ ...CONFIG, token: "tk_secret" }, PUSH, fetchFn);
  expect(new Headers(calls[0].init.headers).get("authorization")).toBe("Bearer tk_secret");
});

test("a refused push names the status and nothing secret", async () => {
  const { fetchFn } = recorder(() => new Response("limit reached for secret-topic tk_secret", { status: 429 }));
  const e = await sendPush({ ...CONFIG, token: "tk_secret" }, PUSH, fetchFn).catch((x) => x);
  expect(e.message).toBe("ntfy answered 429");
});

test("an unreachable server says so and nothing secret", async () => {
  const { fetchFn } = recorder(() => { throw new Error("connect failed secret-topic"); });
  const e = await sendPush(CONFIG, PUSH, fetchFn).catch((x) => x);
  expect(e.message).toBe("ntfy could not be reached");
  expect(e.cause).toBeUndefined();
});

test("waiting ends at the first answer, whatever its status", async () => {
  let n = 0;
  const { calls, fetchFn } = recorder(() => {
    if (++n < 3) throw new Error("offline");
    return new Response(null, { status: 404 });
  });
  expect(await waitForServer(CONFIG, { timeoutMs: 1000, intervalMs: 1, fetchFn })).toBe(true);
  expect(calls).toHaveLength(3);
});

test("waiting gives up once the time is over", async () => {
  const { calls, fetchFn } = recorder(() => { throw new Error("offline"); });
  expect(await waitForServer(CONFIG, { timeoutMs: 20, intervalMs: 5, fetchFn })).toBe(false);
  expect(calls.length).toBeGreaterThan(1);
});
