import { afterEach, expect, test } from "vitest";

afterEach(() => {
  delete process.env.DATABASE_PATH;
  delete process.env.SESSION_SECRET;
  delete process.env.NODE_ENV;
  delete process.env.GOOGLE_BOOKS_API_KEY;
  delete process.env.APP_PASSWORD_HASH;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.VISION_MODEL;
  delete process.env.FIXTURE_VISION;
  delete process.env.SCANS_DIR;
  delete process.env.BACKUP_DIR;
  delete process.env.BACKUP_KEEP_DAILY;
  delete process.env.BACKUP_KEEP_MONTHLY;
  delete process.env.HARDCOVER_API_TOKEN;
  delete process.env.BORROW_SEARCH_URL;
  delete process.env.NTFY_TOPIC;
  delete process.env.NTFY_SERVER;
  delete process.env.NTFY_TOKEN;
});

test("borrowSearchUrl defaults to WorldCat and honours an override, treating empty as unset", async () => {
  const { borrowSearchUrl } = await import("../app/lib/config.server");
  expect(borrowSearchUrl()).toBe("https://search.worldcat.org/search?q={query}");
  process.env.BORROW_SEARCH_URL = "";
  expect(borrowSearchUrl()).toBe("https://search.worldcat.org/search?q={query}");
  process.env.BORROW_SEARCH_URL = "https://sjpl.bibliocommons.com/v2/search?query={query}&searchType=keyword";
  expect(borrowSearchUrl()).toBe("https://sjpl.bibliocommons.com/v2/search?query={query}&searchType=keyword");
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

test("passwordHash throws an actionable error pointing at the fix when unset", async () => {
  const { passwordHash } = await import("../app/lib/config.server");
  expect(() => passwordHash()).toThrow(/APP_PASSWORD_HASH/);
  expect(() => passwordHash()).toThrow(/\.env/);
});

test("passwordHash returns env value when set", async () => {
  process.env.APP_PASSWORD_HASH = "abc123";
  const { passwordHash } = await import("../app/lib/config.server");
  expect(passwordHash()).toBe("abc123");
});

test("googleBooksApiKey reads env and defaults to undefined", async () => {
  delete process.env.GOOGLE_BOOKS_API_KEY;
  const { googleBooksApiKey } = await import("../app/lib/config.server");
  expect(googleBooksApiKey()).toBeUndefined();
  process.env.GOOGLE_BOOKS_API_KEY = "k123";
  expect(googleBooksApiKey()).toBe("k123");
});

test("anthropicApiKey reads env and defaults to undefined", async () => {
  const { anthropicApiKey } = await import("../app/lib/config.server");
  expect(anthropicApiKey()).toBeUndefined();
  process.env.ANTHROPIC_API_KEY = "sk-ant-test";
  expect(anthropicApiKey()).toBe("sk-ant-test");
});

test("anthropicApiKey treats an empty string as unset", async () => {
  process.env.ANTHROPIC_API_KEY = "";
  const { anthropicApiKey } = await import("../app/lib/config.server");
  expect(anthropicApiKey()).toBeUndefined();
});

test("defaultVisionModel defaults to Opus 5.6 and honours a valid override", async () => {
  const { defaultVisionModel } = await import("../app/lib/config.server");
  expect(defaultVisionModel()).toBe("claude-opus-5-6");
  process.env.VISION_MODEL = "claude-sonnet-5-6";
  expect(defaultVisionModel()).toBe("claude-sonnet-5-6");
});

test("VISION_MODEL takes a plain name, and an older id means the current model of that name", async () => {
  const { defaultVisionModel } = await import("../app/lib/config.server");
  for (const [value, model] of [
    ["sonnet", "claude-sonnet-5-6"], [" Haiku ", "claude-haiku-5-5"], ["opus", "claude-opus-5-6"],
    ["claude-sonnet-5-5", "claude-sonnet-5-6"], ["claude-haiku-4-5", "claude-haiku-5-5"],
  ]) {
    process.env.VISION_MODEL = value;
    expect(defaultVisionModel(), value).toBe(model);
  }
});

test("defaultVisionModel falls back rather than throwing on an unknown model", async () => {
  // Starting the whole app must not fail because of a typo in an optional env var.
  process.env.VISION_MODEL = "claude-3-opus-20240229";
  const { defaultVisionModel } = await import("../app/lib/config.server");
  expect(defaultVisionModel()).toBe("claude-opus-5-6");
});

test("fixtureVision is true only for exactly \"1\"", async () => {
  const { fixtureVision } = await import("../app/lib/config.server");
  expect(fixtureVision()).toBe(false);
  process.env.FIXTURE_VISION = "true";
  expect(fixtureVision()).toBe(false);
  process.env.FIXTURE_VISION = "1";
  expect(fixtureVision()).toBe(true);
});

test("scansDir defaults beside the database and honours env", async () => {
  const { scansDir } = await import("../app/lib/config.server");
  expect(scansDir()).toBe("data/scans");
  process.env.SCANS_DIR = "/tmp/scans";
  expect(scansDir()).toBe("/tmp/scans");
});

test("backupDir defaults to data/backups and honors env", async () => {
  const { backupDir } = await import("../app/lib/config.server");
  expect(backupDir()).toBe("data/backups");
  process.env.BACKUP_DIR = "/Volumes/x/backups";
  expect(backupDir()).toBe("/Volumes/x/backups");
});

test("backupRetention defaults to 14 daily and 12 monthly", async () => {
  const { backupRetention } = await import("../app/lib/config.server");
  expect(backupRetention()).toEqual({ daily: 14, monthly: 12 });
});

test("backupRetention honors env, including 0 to turn a tier off", async () => {
  process.env.BACKUP_KEEP_DAILY = "7";
  process.env.BACKUP_KEEP_MONTHLY = "0";
  const { backupRetention } = await import("../app/lib/config.server");
  expect(backupRetention()).toEqual({ daily: 7, monthly: 0 });
});

test("backupRetention falls back per tier on a value that is not a non-negative integer", async () => {
  const { backupRetention } = await import("../app/lib/config.server");
  process.env.BACKUP_KEEP_DAILY = "abc";
  process.env.BACKUP_KEEP_MONTHLY = "-3";
  expect(backupRetention()).toEqual({ daily: 14, monthly: 12 });
  process.env.BACKUP_KEEP_DAILY = "2.5";
  process.env.BACKUP_KEEP_MONTHLY = "";
  expect(backupRetention()).toEqual({ daily: 14, monthly: 12 });
});

test("hardcoverApiToken reads env and treats empty as unset", async () => {
  const { hardcoverApiToken } = await import("../app/lib/config.server");
  expect(hardcoverApiToken()).toBeUndefined();
  process.env.HARDCOVER_API_TOKEN = "";
  expect(hardcoverApiToken()).toBeUndefined();
  process.env.HARDCOVER_API_TOKEN = "tok";
  expect(hardcoverApiToken()).toBe("tok");
  process.env.HARDCOVER_API_TOKEN = "   ";
  expect(hardcoverApiToken()).toBeUndefined();
  process.env.HARDCOVER_API_TOKEN = " tok\n";
  expect(hardcoverApiToken()).toBe("tok");
});

test("ntfyConfig is off without a topic, defaults to ntfy.sh, and tidies its values", async () => {
  const { ntfyConfig } = await import("../app/lib/config.server");
  expect(ntfyConfig()).toBeNull();
  process.env.NTFY_TOPIC = "  ";
  expect(ntfyConfig()).toBeNull();
  process.env.NTFY_TOPIC = " abc ";
  expect(ntfyConfig()).toEqual({ server: "https://ntfy.sh", topic: "abc", token: undefined });
  process.env.NTFY_SERVER = " https://push.example/ ";
  process.env.NTFY_TOKEN = " tk ";
  expect(ntfyConfig()).toEqual({ server: "https://push.example", topic: "abc", token: "tk" });
});
