import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { providerCache } from "../app/db/schema";
import { purgeProviderCache } from "../app/lib/provider-cache.server";

const now = new Date("2026-12-25T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

test("expired answers go, except Hardcover's, which pages still show for a year", () => {
  const db = createTestDb();
  const put = (provider: string, key: string, expiresAt: string) =>
    db.insert(providerCache).values({ provider, key, payload: "{}", expiresAt }).run();
  put("openlibrary", "current", daysAgo(-1));
  put("openlibrary", "expired", daysAgo(1));
  put("googlebooks", "expired", daysAgo(1));
  put("hardcover", "expired", daysAgo(300));
  put("hardcover", "ancient", daysAgo(366));
  expect(purgeProviderCache(db, now)).toBe(3);
  expect(db.select().from(providerCache).all().map((r) => `${r.provider} ${r.key}`).sort())
    .toEqual(["hardcover expired", "openlibrary current"]);
});
