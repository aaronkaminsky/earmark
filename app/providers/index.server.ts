import type { Db } from "../db/client.server";
import { hardcoverApiToken, tmdbToken } from "../lib/config.server";
import { fixtureProvider, fixtureScreenSource, fixtureSeriesSource } from "./fixture.server";
import { googleBooksProvider } from "./googlebooks.server";
import { hardcoverSeriesSource } from "./hardcover.server";
import { openLibraryProvider } from "./openlibrary.server";
import { tmdbSource } from "./tmdb.server";
import type { MetadataProvider, ScreenSource, SeriesSource } from "./types";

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

/** Where films and shows are looked up, or null when no TMDB token is set (then they are added by hand). */
export function getScreenSource(db: Db): ScreenSource | null {
  if (process.env.FIXTURE_PROVIDERS === "1") return fixtureScreenSource();
  const token = tmdbToken();
  return token ? tmdbSource(db, token) : null;
}
