import bcrypt from "bcryptjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { Extraction } from "../app/providers/vision.server";

/** vi.mock factories are hoisted above imports, so the holder must be too. */
const vision = vi.hoisted(() => ({ impl: null as null | (() => Promise<Extraction>) }));

vi.mock("../app/providers/vision.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/providers/vision.server")>();
  return {
    ...actual,
    extractBooks: (
      image: Parameters<typeof actual.extractBooks>[0],
      opts: Parameters<typeof actual.extractBooks>[1],
    ) => (vision.impl ? vision.impl() : actual.extractBooks(image, opts)),
  };
});

/** Same hoisting reason as above — lets one test make staging fail after billing. */
const scanServer = vi.hoisted(() => ({ stageImpl: null as null | (() => never) }));

vi.mock("../app/lib/scan.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/lib/scan.server")>();
  return {
    ...actual,
    createBatchFromPhoto: (
      ...args: Parameters<typeof actual.createBatchFromPhoto>
    ) => (scanServer.stageImpl ? scanServer.stageImpl() : actual.createBatchFromPhoto(...args)),
  };
});

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

afterEach(() => {
  vision.impl = null;
  scanServer.stageImpl = null;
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
    .toEqual(["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"]);
  expect(data.models.map((m: any) => m.label)).toEqual(["Opus 5.6", "Sonnet 5.6", "Haiku 5.5"]);
  for (const m of data.models) {
    expect(m.prices).toEqual(PRICES[m.id as keyof typeof PRICES]);
  }
  expect(data.defaultModel).toBe("claude-opus-5-6");
});

test("loader honours VISION_MODEL as the default", async () => {
  process.env.VISION_MODEL = "claude-haiku-5-5";
  const { loader } = await import("../app/routes/_app.scan");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.defaultModel).toBe("claude-haiku-5-5");
});

test("loader reports the running spend", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { recordVisionUsage } = await import("../app/lib/scan.server");
  const { loader } = await import("../app/routes/_app.scan");

  recordVisionUsage(getDb(), { model: "claude-haiku-5-5", inputTokens: 1600, outputTokens: 400 }, 2);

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

function scanForm(over: Record<string, string> = {}) {
  const form = new FormData();
  form.set("image", new File([Buffer.from([0xff, 0xd8, 0xff, 0xe0])], "s.jpg", { type: "image/jpeg" }));
  form.set("width", "2576");
  form.set("height", "1932");
  form.set("model", "claude-sonnet-5-6");
  form.set("status", "read");
  for (const [k, v] of Object.entries(over)) form.set(k, v);
  return form;
}

test("action rejects a model outside the allowlist", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", {
      method: "POST", body: scanForm({ model: "gpt-4o" }),
    }),
  });
  expect(res).toMatchObject({ error: expect.stringContaining("model") });
});

test("action rejects an oversized photo", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const form = scanForm();
  form.set(
    "image",
    new File([Buffer.alloc(9 * 1024 * 1024)], "big.jpg", { type: "image/jpeg" }),
  );
  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", { method: "POST", body: form }),
  });
  expect(res).toMatchObject({ error: expect.stringContaining("too large") });
});

test("action rejects an oversized body before parsing it", async () => {
  process.env.FIXTURE_VISION = "1";
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const { action } = await import("../app/routes/_app.scan");
  const cookie = (await createSessionCookie("pw"))!;

  // `content-length` is a forbidden header name, so a real Request will not carry a
  // hand-set one — the guard is exercised through the minimal shape the action uses.
  let parsed = false;
  const request = {
    headers: new Headers({ Cookie: cookie, "content-length": String(9 * 1024 * 1024) }),
    formData: async () => {
      parsed = true;
      return scanForm();
    },
  };

  const res: any = await (action as any)({ request });
  expect(res).toMatchObject({ error: expect.stringContaining("too large") });
  expect(parsed).toBe(false);
});

test("action rejects a non-image upload", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const form = scanForm();
  form.set("image", new File([Buffer.from("nope")], "s.txt", { type: "text/plain" }));
  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", { method: "POST", body: form }),
  });
  expect(res).toMatchObject({ error: expect.stringContaining("image") });
});

test("action rejects missing dimensions", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", {
      method: "POST", body: scanForm({ width: "0" }),
    }),
  });
  expect(res).toMatchObject({ error: expect.stringContaining("dimensions") });
});

test("action stages a batch and redirects carrying the status", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { scanCost } = await import("../app/lib/scan.server");

  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", {
      method: "POST", body: scanForm({ status: "want_to_read" }),
    }),
  });

  expect(res.status).toBe(302);
  const location = res.headers.get("Location") as string;
  expect(location).toMatch(/^\/scan\/\d+\?status=want_to_read$/);

  const batchId = Number(location.split("/")[2].split("?")[0]);
  const [batch] = getDb().select().from(importBatch).all();
  expect(batch.source).toBe("photo");
  expect(batch.imageWidth).toBe(2576);
  expect(batch.imageHeight).toBe(1932);
  // the run was recorded against the batch, so the review page can price it
  expect(scanCost(getDb(), batchId)).toBeGreaterThan(0);
});

test("action falls back to read for a status outside the allowlist", async () => {
  process.env.FIXTURE_VISION = "1";
  const { action } = await import("../app/routes/_app.scan");
  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", {
      method: "POST", body: scanForm({ status: "devoured" }),
    }),
  });
  expect(res.headers.get("Location")).toMatch(/\?status=read$/);
});

test("zero books creates no batch but still records the spend", async () => {
  process.env.FIXTURE_VISION = "1";
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { totalVisionSpend } = await import("../app/lib/scan.server");
  const { action } = await import("../app/routes/_app.scan");

  vision.impl = async () => ({
    books: [],
    usage: { model: "claude-sonnet-5-6", inputTokens: 4784, outputTokens: 100 },
  });

  const before = getDb().select().from(importBatch).all().length;
  const spendBefore = totalVisionSpend(getDb()).usd;

  const res: any = await (action as any)({
    request: await authedRequest("http://x/scan", { method: "POST", body: scanForm() }),
  });

  expect(res).toMatchObject({ empty: true });
  expect(getDb().select().from(importBatch).all()).toHaveLength(before);
  expect(totalVisionSpend(getDb()).usd).toBeGreaterThan(spendBefore);
});

test("each vision failure renders its own copy", async () => {
  const { VisionError } = await import("../app/providers/vision.server");
  const { action } = await import("../app/routes/_app.scan");
  process.env.FIXTURE_VISION = "1";

  const seen = new Set<string>();
  const kinds = [
    "not_configured", "key_rejected", "billing", "rate_limited", "overloaded",
    "unreachable", "refused", "truncated", "bad_response",
  ] as const;

  for (const kind of kinds) {
    vision.impl = async () => {
      throw new VisionError(kind, "boom");
    };
    const res: any = await (action as any)({
      request: await authedRequest("http://x/scan", { method: "POST", body: scanForm() }),
    });
    expect(res.error, kind).toEqual(expect.any(String));
    expect(res.error.length, kind).toBeGreaterThan(10);
    seen.add(res.error);
  }
  // nine kinds, nine distinct messages — no copy shared between two conditions
  expect(seen.size).toBe(kinds.length);
});

test("a charged failure still records its usage", async () => {
  process.env.FIXTURE_VISION = "1";
  const { getDb } = await import("../app/db/client.server");
  const { totalVisionSpend } = await import("../app/lib/scan.server");
  const { VisionError } = await import("../app/providers/vision.server");
  const { action } = await import("../app/routes/_app.scan");

  vision.impl = async () => {
    throw new VisionError("truncated", "cut off", {
      usage: { model: "claude-opus-5-6", inputTokens: 4784, outputTokens: 4096 },
    });
  };

  const before = totalVisionSpend(getDb()).usd;
  await (action as any)({
    request: await authedRequest("http://x/scan", { method: "POST", body: scanForm() }),
  });
  expect(totalVisionSpend(getDb()).usd).toBeGreaterThan(before);
});

test("a staging failure after billing still records the spend", async () => {
  process.env.FIXTURE_VISION = "1";
  const { getDb } = await import("../app/db/client.server");
  const { totalVisionSpend } = await import("../app/lib/scan.server");
  const { action } = await import("../app/routes/_app.scan");

  scanServer.stageImpl = () => {
    throw new Error("disk full");
  };

  const before = totalVisionSpend(getDb()).usd;

  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/scan", { method: "POST", body: scanForm() }),
    });
  } catch (e) {
    caught = e;
  }

  expect(caught).toBeInstanceOf(Error);
  expect(totalVisionSpend(getDb()).usd).toBeGreaterThan(before);
});

async function clearScans() {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch, importItem } = await import("../app/db/schema");
  getDb().delete(importItem).run();
  getDb().delete(importBatch).run();
}

async function seedWaiting(titles: string[], statuses: string[]) {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch, importItem } = await import("../app/db/schema");
  const [batch] = getDb().insert(importBatch).values({ source: "photo" }).returning().all();
  titles.forEach((title, i) => {
    getDb().insert(importItem).values({
      batchId: batch.id, raw: JSON.stringify({ title, authors: [] }), status: statuses[i] as never,
    }).run();
  });
  return batch.id;
}

async function renderScan(): Promise<string> {
  process.env.FIXTURE_VISION = "1";
  const route = await import("../app/routes/_app.scan");
  const data = await (route.loader as any)({ request: await authedRequest("http://x/scan"), params: {} });
  const Stub = createRoutesStub([{ id: "scan", path: "/scan", Component: route.default as any, loader: () => data }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/scan"], hydrationData: { loaderData: { scan: data } } }));
}

test("the page shows no waiting section when no scan has open books", async () => {
  await clearScans();
  expect(await renderScan()).not.toContain("Scans waiting for review");
});

test("the loader returns waiting scans and the page links each to its review", async () => {
  const id = await seedWaiting(["Left One", "Left Two", "Left Three", "Left Four", "Added"], ["pending", "needs_review", "unresolved", "pending", "resolved"]);
  process.env.FIXTURE_VISION = "1";
  const { loader } = await import("../app/routes/_app.scan");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/scan") });
  expect(data.waiting).toMatchObject([{ batchId: id, open: 4, titles: ["Left One", "Left Two", "Left Three"] }]);

  const html = await renderScan();
  expect(html).toContain("Scans waiting for review");
  expect(html).toContain(`href="/scan/${id}"`);
  expect(html).toContain("Left One · Left Two · Left Three");
  expect(html).toContain("+1 more");
  expect(html).not.toContain("Added");
});

test("the capture page names statuses in words and still sends their codes", async () => {
  const select = (await renderScan()).match(/<select[^>]*name="status"[\s\S]*?<\/select>/)![0];
  expect([...select.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]])).toEqual([
    ["read", "Read"], ["in_progress", "In progress"], ["want_to_read", "Want to read"], ["abandoned", "Abandoned"],
  ]);
});
