import { afterEach, beforeEach, expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { getProviders } from "../app/providers/index.server";

let originalFixtureProviders: string | undefined;

beforeEach(() => {
  originalFixtureProviders = process.env.FIXTURE_PROVIDERS;
});

afterEach(() => {
  if (originalFixtureProviders === undefined) delete process.env.FIXTURE_PROVIDERS;
  else process.env.FIXTURE_PROVIDERS = originalFixtureProviders;
});

test("getProviders returns real providers when FIXTURE_PROVIDERS is unset", () => {
  delete process.env.FIXTURE_PROVIDERS;
  const providers = getProviders(createTestDb());
  expect(providers.map((p) => p.name)).toEqual(["openlibrary", "googlebooks"]);
});

test("getProviders returns the fixture provider when FIXTURE_PROVIDERS=1", () => {
  process.env.FIXTURE_PROVIDERS = "1";
  const providers = getProviders(createTestDb());
  expect(providers.map((p) => p.name)).toEqual(["fixture"]);
});
