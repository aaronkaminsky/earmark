import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { follow, followSuppression, release, series } from "../app/db/schema";

/** The INSERT/DELETE/UPDATE statements shipped in a migration, in file order. */
function dataStatements(tag: string): string[] {
  const file = readdirSync("drizzle").find((f) => f.startsWith(tag) && f.endsWith(".sql"));
  if (!file) throw new Error(`no migration file for ${tag}`);
  return readFileSync(`drizzle/${file}`, "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => /^(INSERT|DELETE|UPDATE)/i.test(s));
}

function runDataStatements(db: ReturnType<typeof createTestDb>) {
  // 0008 also updates this table, which 0031 has dropped since.
  db.$client.exec("CREATE TABLE IF NOT EXISTS series_merge_undo (deleted_follow_status text)");
  for (const stmt of dataStatements("0008")) db.$client.exec(stmt);
}

test("0008 turns a never-checked dropped follow into a suppression", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Dismissed", mediaType: "book" }).returning().all();
  // Deliberately pre-migration data: "dropped" predates the narrowed status union.
  db.insert(follow).values({ targetType: "series", targetId: s.id, status: "dropped" as unknown as "archived" }).run();

  runDataStatements(db);

  expect(db.select().from(follow).all()).toHaveLength(0);
  const rows = db.select().from(followSuppression).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ targetType: "series", targetId: s.id });
});

test("0008 archives a dropped follow that was checked or has releases", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Real Follow", mediaType: "book" }).returning().all();
  // Deliberately pre-migration data: "dropped" predates the narrowed status union.
  const [f] = db.insert(follow).values({
    targetType: "series", targetId: s.id, status: "dropped" as unknown as "archived",
    lastCheckedAt: "2026-08-23T22:26:19.339Z",
  }).returning().all();
  db.insert(release).values({
    followId: f.id, title: "A candidate", provider: "t", providerRef: "r1",
  }).run();

  runDataStatements(db);

  expect(db.select().from(followSuppression).all()).toHaveLength(0);
  const after = db.select().from(follow).all();
  expect(after).toHaveLength(1);
  expect(after[0].status).toBe("archived");
  expect(after[0].lastCheckedAt).toBe("2026-08-23T22:26:19.339Z");
  expect(db.select().from(release).all()).toHaveLength(1);
});

test("0008 leaves active follows alone and is idempotent", () => {
  const db = createTestDb();
  const [s] = db.insert(series).values({ name: "Watched", mediaType: "book" }).returning().all();
  db.insert(follow).values({ targetType: "series", targetId: s.id, status: "active" }).run();

  runDataStatements(db);
  const first = db.select().from(follow).all();
  runDataStatements(db);
  const second = db.select().from(follow).all();

  expect(first).toEqual(second);
  expect(second[0].status).toBe("active");
  expect(db.select().from(followSuppression).all()).toHaveLength(0);
});

test("0011 adds nullable Hardcover columns to series", () => {
  const db = createTestDb();
  const cols = (db.$client.prepare("PRAGMA table_info(series)").all() as { name: string; notnull: number }[]);
  const byName = new Map(cols.map((c) => [c.name, c]));
  for (const name of ["hardcover_series_id", "hardcover_name", "hardcover_slug", "hardcover_status", "hardcover_checked_at"]) {
    expect(byName.get(name), name).toBeDefined();
    expect(byName.get(name)!.notnull, name).toBe(0);
  }
  const [s] = db.insert(series).values({ name: "Fresh", mediaType: "book" }).returning().all();
  expect(s.hardcoverStatus).toBeNull();
});
