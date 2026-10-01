import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { databasePath } from "../lib/config.server";
import { matchKey } from "../lib/normalize";
import { mergeDuplicateSeries, restampSeriesMediaTypes } from "../lib/series.server";
import * as schema from "./schema";

export type Db = ReturnType<typeof create>;

function create(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const sqlite = new Database(path);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  // Migration 0010 backfills release.match_key by calling this. normalizeSeriesName uses
  // Unicode property escapes (\p{L}, \p{N}) that SQLite cannot express, so the migration
  // calls the real function rather than an approximation of it -- an approximate key would
  // silently break every dismissal it failed to match. Registered before migrate() because
  // the migration runs during it. Do not remove: 0010 re-runs on every fresh database,
  // including each createTestDb() and every e2e reset.
  sqlite.function("app_match_key", (title: unknown, author: unknown) =>
    matchKey(String(title ?? ""), author == null ? undefined : String(author)));
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "drizzle" });
  const restamped = restampSeriesMediaTypes(db);
  if (restamped > 0) console.log(`restamped ${restamped} series media types`);
  const mergedCount = mergeDuplicateSeries(db);
  if (mergedCount > 0) console.log(`merged ${mergedCount} duplicate series`);
  return db;
}

let singleton: Db | undefined;
export function getDb(): Db {
  singleton ??= create(databasePath());
  return singleton;
}

export function createTestDb(): Db {
  return create(":memory:");
}
