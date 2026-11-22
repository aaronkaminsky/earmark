import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test, vi } from "vitest";

// Hardcover is reachable from the cache but fails live: Up next built its row from an old cache,
// and Add to want to read's live member lookup then throws. Scoped to this file.
vi.mock("../app/providers/index.server", () => ({
  getProviders: () => [],
  getSeriesSource: () => ({
    name: "hardcover",
    async booksByIsbn() { return new Map(); },
    async listMembers() {
      const { ProviderUnavailableError } = await import("../app/providers/http.server");
      throw new ProviderUnavailableError("hardcover", 60_000, "hardcover rate limited");
    },
    async findSeries() { return null; },
  }),
}));

import { getDb } from "../app/db/client.server";
import { series, work } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";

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

test("a live Hardcover failure on Add to want to read is a 400 saying so, and writes nothing", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "HE-1", title: "Errors One", authors: ["A"], isbns: [], seriesName: "Error Saga", seriesPosition: 1 });
  const id = db.select().from(series).all().find((s) => s.name === "Error Saga")!.id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 9100, hardcoverName: "Error Saga", hardcoverSlug: "error-saga" })
    .where(eq(series.id, id)).run();
  const before = db.select().from(work).all().length;
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const { action } = await import("../app/routes/_app._index");
    const res = await (action as any)({
      request: await authedRequest("http://x/?index", {
        method: "POST", body: new URLSearchParams({ intent: "want_series_member", seriesId: String(id), bookId: "HB-2" }),
      }),
      params: {},
    });
    expect(res.init?.status).toBe(400);
    expect(res.data.error).toBe("Hardcover is unavailable right now. Try again later.");
    expect(spy).toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
  expect(db.select().from(work).all().length).toBe(before);
});
