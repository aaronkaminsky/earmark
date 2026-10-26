import bcrypt from "bcryptjs";
import { beforeAll, expect, test, vi } from "vitest";

// Every provider fails, so checkFollow throws AllProvidersFailedError and the
// find_missing action takes its catch branch. Scoped to this file: the happy
// path in routes.series.test.ts needs the real fixture provider.
vi.mock("../app/providers/index.server", () => ({
  getSeriesSource: () => null,
  getProviders: () => [
    {
      name: "googlebooks",
      async searchWorks() {
        const { ProviderUnavailableError } = await import("../app/providers/http.server");
        throw new ProviderUnavailableError("googlebooks", 174_000, "googlebooks cooling down");
      },
      async lookupByIsbn() { return null; },
    },
  ],
}));

import { getDb } from "../app/db/client.server";
import { series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";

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

/** A series with an author, so checkFollow makes at least one provider attempt. */
function seedSeries(name: string, externalId: string) {
  const db = getDb();
  ingestCandidate(db, {
    provider: "t", externalId, title: `${name} Book`, authors: ["Frank Herbert"],
    isbns: [], seriesName: name,
  });
  return db.select().from(series).all().find((s) => s.name === name)!;
}

async function postFindMissing(seriesId: number) {
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "find_missing");
  return (await (action as any)({
    request: await authedRequest(`http://x/series/${seriesId}`, { method: "POST", body: form }),
    params: { id: String(seriesId) },
  })) as Response;
}

test("a total outage still announces a follow find_missing created", async () => {
  const s = seedSeries("Outage Unfollowed", "OU1");
  expect(getSeriesFollow(getDb(), s.id)).toBeNull();

  const res = await postFindMissing(s.id);

  // The follow was created before the providers failed, so the button silently
  // flipped from Follow to Archive — the notice is what explains that.
  expect(res.status).toBe(302);
  const location = res.headers.get("Location")!;
  expect(location).toContain("findError=1");
  expect(location).toContain("nowWatching=1");
  expect(getSeriesFollow(getDb(), s.id)?.status).toBe("active");
});

test("a total outage on an already-followed series does not claim a new follow", async () => {
  const s = seedSeries("Outage Followed", "OF1");
  setSeriesFollowStatus(getDb(), s.id, "active");

  const res = await postFindMissing(s.id);

  expect(res.status).toBe(302);
  const location = res.headers.get("Location")!;
  expect(location).toContain("findError=1");
  expect(location).not.toContain("nowWatching");
});
