import type { Db } from "../db/client.server";
import { hardcoverApiToken } from "../lib/config.server";
import { fixtureProvider, fixtureSeriesSource } from "./fixture.server";
import { googleBooksProvider } from "./googlebooks.server";
import { hardcoverSeriesSource } from "./hardcover.server";
import { openLibraryProvider } from "./openlibrary.server";
import type { MetadataProvider, SeriesSource } from "./types";

export function getProviders(db: Db): MetadataProvider[] {
  if (process.env.FIXTURE_PROVIDERS === "1") return [fixtureProvider()];
  return [openLibraryProvider(db), googleBooksProvider(db)];
}

/** The series-membership source, or null when none is configured (then series follows use author search). */
export function getSeriesSource(db: Db): SeriesSource | null {
  if (process.env.FIXTURE_PROVIDERS === "1") return fixtureSeriesSource();
  if (!hardcoverApiToken()) return null;
  return hardcoverSeriesSource(db);
}
