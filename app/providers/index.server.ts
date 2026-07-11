import type { Db } from "../db/client.server";
import { fixtureProvider } from "./fixture.server";
import { googleBooksProvider } from "./googlebooks.server";
import { openLibraryProvider } from "./openlibrary.server";
import type { MetadataProvider } from "./types";

export function getProviders(db: Db): MetadataProvider[] {
  if (process.env.FIXTURE_PROVIDERS === "1") return [fixtureProvider()];
  return [openLibraryProvider(db), googleBooksProvider(db)];
}
