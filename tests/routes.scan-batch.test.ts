import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, expect, test } from "vitest";
import type { WorkCandidate } from "../app/providers/types";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});
beforeEach(() => {
  process.env.SCANS_DIR = mkdtempSync(join(tmpdir(), "scans-"));
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function candidate(over: Partial<WorkCandidate> = {}): WorkCandidate {
  return {
    provider: "openlibrary", externalId: "OL1W", title: "Piranesi",
    authors: ["Susanna Clarke"], isbns: [], ...over,
  };
}

/** Builds a batch whose items cover every group the page renders. */
async function fixture() {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = getDb();

  const owned = candidate({ externalId: "OL-OWNED", title: "Owned Book" });
  const { workId } = ingestCandidate(db, owned);
  upsertLibraryEntry(db, workId, { status: "read" });

  const { batchId } = createBatchFromPhoto(db, [
    { title: "Ambiguous", authors: [] },
    { title: "Ready", authors: [] },
    { title: "Owned Book", authors: [] },
    { title: "Missing", authors: [] },
  ], { bytes: jpeg, width: 2576, height: 1932 });

  const items = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  const set = (id: number, values: Record<string, unknown>) =>
    db.update(importItem).set(values).where(eq(importItem.id, id)).run();

  set(items[0].id, {
    status: "needs_review",
    candidates: JSON.stringify([
      candidate({ externalId: "OL-A", title: "Ambiguous One" }),
      candidate({ externalId: "OL-B", title: "Ambiguous Two" }),
    ]),
  });
  set(items[1].id, {
    status: "needs_review",
    candidates: JSON.stringify([candidate({ externalId: "OL-R", title: "Ready" })]),
  });
  set(items[2].id, { status: "needs_review", candidates: JSON.stringify([owned]) });
  set(items[3].id, { status: "unresolved", error: "no match" });

  return { batchId, items, workId };
}

function groupOf(data: any, key: string) {
  return data.groups.find((g: any) => g.key === key)?.items ?? [];
}

test("groups every row by the decision it needs", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });

  expect(groupOf(data, "pick").map((i: any) => i.book.title)).toEqual(["Ambiguous"]);
  expect(groupOf(data, "ready").map((i: any) => i.book.title)).toEqual(["Ready"]);
  expect(groupOf(data, "owned").map((i: any) => i.book.title)).toEqual(["Owned Book"]);
  expect(groupOf(data, "no_match").map((i: any) => i.book.title)).toEqual(["Missing"]);
  expect(groupOf(data, "added")).toEqual([]);
});

test("an owned book reports the entry it already has", async () => {
  const { batchId, workId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });

  expect(groupOf(data, "owned")[0].candidates[0].existing).toEqual({ workId, status: "read" });
});

test("a multi-candidate row stays under pick even when one candidate is owned", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importItem } = await import("../app/db/schema");
  const { createBatchFromPhoto } = await import("../app/lib/scan.server");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  const db = getDb();

  const owned = candidate({ externalId: "OL-DUP", title: "Owned Twice" });
  const { workId } = ingestCandidate(db, owned);
  upsertLibraryEntry(db, workId, { status: "read" });

  const { batchId } = createBatchFromPhoto(
    db, [{ title: "Owned Twice", authors: [] }], { bytes: jpeg, width: 100, height: 100 },
  );
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  db.update(importItem).set({
    status: "needs_review",
    candidates: JSON.stringify([owned, candidate({ externalId: "OL-OTHER", title: "Other" })]),
  }).where(eq(importItem.id, item.id)).run();

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });

  expect(groupOf(data, "pick")).toHaveLength(1);
  expect(groupOf(data, "owned")).toHaveLength(0);
  expect(groupOf(data, "pick")[0].candidates[0].existing).not.toBeNull();
});

test("carries a valid status through and falls back on a bad one", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const good: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}?status=want_to_read`),
    params: { batchId: String(batchId) },
  });
  expect(good.status).toBe("want_to_read");

  const bad: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}?status=devoured`),
    params: { batchId: String(batchId) },
  });
  expect(bad.status).toBe("read");

  const absent: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(absent.status).toBe("read");
});

test("reports this scan's cost when one was recorded", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { recordVisionUsage } = await import("../app/lib/scan.server");
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  recordVisionUsage(
    getDb(), { model: "claude-sonnet-5", inputTokens: 4784, outputTokens: 900 }, 4, batchId,
  );

  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.cost).toBeGreaterThan(0);
  expect(data.spend.scans).toBe(1);
});

test("cost is null, not zero, when no run named the batch", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  const data: any = await (loader as any)({
    request: await authedRequest(`http://x/scan/${batchId}`),
    params: { batchId: String(batchId) },
  });
  expect(data.cost).toBeNull();
});

test("404s for an sjpl batch", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { importBatch } = await import("../app/db/schema");
  const { loader } = await import("../app/routes/_app.scan_.$batchId");

  const [batch] = getDb().insert(importBatch).values({ source: "sjpl" }).returning().all();

  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest(`http://x/scan/${batch.id}`),
      params: { batchId: String(batch.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("requires a session", async () => {
  const { batchId } = await fixture();
  const { loader } = await import("../app/routes/_app.scan_.$batchId");
  let caught: any;
  try {
    await (loader as any)({
      request: new Request(`http://x/scan/${batchId}`),
      params: { batchId: String(batchId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(302);
});
