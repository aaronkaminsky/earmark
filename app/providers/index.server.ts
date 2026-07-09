import type { Db } from "../db/client.server";
import { fixtureProvider } from "./fixture.server";
import type { MetadataProvider } from "./types";

const registry: ((db: Db) => MetadataProvider)[] = [];
export function registerProvider(f: (db: Db) => MetadataProvider) { registry.push(f); }

export function getProviders(db: Db): MetadataProvider[] {
  if (process.env.FIXTURE_PROVIDERS === "1") return [fixtureProvider()];
  return registry.map((f) => f(db));
}
