import { afterEach, expect, test } from "vitest";

afterEach(() => {
  delete process.env.DATABASE_PATH;
  delete process.env.SESSION_SECRET;
  delete process.env.NODE_ENV;
  delete process.env.GOOGLE_BOOKS_API_KEY;
});

test("databasePath defaults to data/app.db", async () => {
  const { databasePath } = await import("../app/lib/config.server");
  expect(databasePath()).toBe("data/app.db");
});

test("databasePath honors env", async () => {
  process.env.DATABASE_PATH = "/data/x.db";
  const { databasePath } = await import("../app/lib/config.server");
  expect(databasePath()).toBe("/data/x.db");
});

test("sessionSecret throws in production when unset", async () => {
  process.env.NODE_ENV = "production";
  const { sessionSecret } = await import("../app/lib/config.server");
  expect(() => sessionSecret()).toThrow(/SESSION_SECRET/);
});

test("sessionSecret returns env value when set", async () => {
  process.env.SESSION_SECRET = "s3cret";
  const { sessionSecret } = await import("../app/lib/config.server");
  expect(sessionSecret()).toBe("s3cret");
});

test("googleBooksApiKey reads env and defaults to undefined", async () => {
  delete process.env.GOOGLE_BOOKS_API_KEY;
  const { googleBooksApiKey } = await import("../app/lib/config.server");
  expect(googleBooksApiKey()).toBeUndefined();
  process.env.GOOGLE_BOOKS_API_KEY = "k123";
  expect(googleBooksApiKey()).toBe("k123");
});
