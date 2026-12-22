import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";

test("0023 replaces treat_as_collection with a nullable is_collection", () => {
  const db = createTestDb();
  const cols = db.$client.prepare("PRAGMA table_info(work)").all() as { name: string; notnull: number }[];
  expect(cols.find((c) => c.name === "is_collection")?.notnull).toBe(0);
  expect(cols.some((c) => c.name === "treat_as_collection")).toBe(false);
});

test("0023 copies the old yes answers before dropping the column", () => {
  const sql = readFileSync("drizzle/0023_collection_answer.sql", "utf8");
  const backfill = sql.indexOf("UPDATE work SET is_collection = 1 WHERE treat_as_collection = 1");
  expect(backfill).toBeGreaterThan(-1);
  expect(sql.indexOf("DROP COLUMN")).toBeGreaterThan(backfill);
});
