import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";

beforeEach(() => vi.resetModules());

test("health is ok once the library has opened", async () => {
  process.env.DATABASE_PATH = ":memory:";
  const { loader } = await import("../app/routes/health");
  const res = loader();
  expect([res.status, await res.text()]).toEqual([200, "ok"]);
});

test("health fails, saying nothing about why, when the library can't be opened", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "health-")), "app.db");
  writeFileSync(path, "not a database, but long enough to be read as one ".repeat(40));
  process.env.DATABASE_PATH = path;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { loader } = await import("../app/routes/health");
  const res = loader();
  expect([res.status, await res.text()]).toEqual([500, "the library could not be opened"]);
  expect(log).toHaveBeenCalled();
  log.mockRestore();
});
