import { afterEach, expect, test } from "vitest";

afterEach(() => { delete process.env.DATABASE_PATH; });

test("databasePath defaults to data/app.db", async () => {
  const { databasePath } = await import("../app/lib/config.server");
  expect(databasePath()).toBe("data/app.db");
});

test("databasePath honors env", async () => {
  process.env.DATABASE_PATH = "/data/x.db";
  const { databasePath } = await import("../app/lib/config.server");
  expect(databasePath()).toBe("/data/x.db");
});
