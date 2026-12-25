import type { Db } from "../db/client.server";

const KEEP_HARDCOVER_DAYS = 365;

/**
 * Deletes saved lookups that have expired, and says how many. Pages show Hardcover's answers from the cache even
 * after they expire (`cacheOnly`), so those stay for a year more. Nothing reads the other sources' expired ones.
 */
export function purgeProviderCache(db: Db, now = new Date()): number {
  const yearAgo = new Date(now.getTime() - KEEP_HARDCOVER_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return db.$client.prepare(
    "DELETE FROM provider_cache WHERE expires_at < CASE provider WHEN 'hardcover' THEN ? ELSE ? END",
  ).run(yearAgo, now.toISOString()).changes;
}
