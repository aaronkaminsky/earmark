import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test, vi } from "vitest";

// The series source fails, so resolveSeries throws inside the hardcover_match action.
vi.mock("../app/providers/index.server", () => ({
  getProviders: () => [],
  getSeriesSource: () => ({
    name: "hardcover",
    async booksByIsbn() {
      const { ProviderUnavailableError } = await import("../app/providers/http.server");
      throw new ProviderUnavailableError("hardcover", 30_000, "down");
    },
    async listMembers() { return []; },
    async findSeries() { return null; },
  }),
}));

import { getDb } from "../app/db/client.server";
import { series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

test("hardcover_match leaves the series cleared and reports the error when the source is down", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "down-1", title: "Down One", authors: ["A"],
    isbns: ["9780000000301"], seriesName: "Down Saga", seriesPosition: 1 });
  const id = db.select().from(series).all().find((s) => s.name === "Down Saga")!.id;
  db.update(series).set({ hardcoverSeriesId: 9001, hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga",
    hardcoverStatus: "manual" }).where(eq(series.id, id)).run();

  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  const { action } = await import("../app/routes/_app.series_.$id");
  const res: Response = await (action as any)({
    request: new Request(`http://x/series/${id}`, {
      method: "POST", headers: { Cookie: cookie },
      body: new URLSearchParams({ intent: "hardcover_match" }),
    }),
    params: { id: String(id) },
  });

  expect(decodeURIComponent(res.headers.get("Location")!)).toMatch(/hardcoverError=.*unavailable/);
  expect(db.select().from(series).where(eq(series.id, id)).get()).toMatchObject({
    hardcoverStatus: null, hardcoverName: null, hardcoverSlug: null,
  });
});
