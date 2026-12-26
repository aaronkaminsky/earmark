import type { NtfyConfig } from "./ntfy.server";
import { DEFAULT_VISION_MODEL, visionModelNamed, type VisionModel } from "./vision-pricing";

export function databasePath(): string {
  return process.env.DATABASE_PATH ?? "data/app.db";
}

export function sessionSecret(): string {
  const s = process.env.SESSION_SECRET;
  if (s) return s;
  if (process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET must be set in production");
  }
  return "dev-secret-change-me";
}

export function passwordHash(): string {
  const h = process.env.APP_PASSWORD_HASH;
  if (!h) throw new Error("APP_PASSWORD_HASH is not set — copy .env.example to .env and set it (see README.md)");
  return h;
}

export function googleBooksApiKey(): string | undefined {
  return process.env.GOOGLE_BOOKS_API_KEY || undefined;
}

export function anthropicApiKey(): string | undefined {
  return process.env.ANTHROPIC_API_KEY || undefined;
}

/** TMDB's API Read Access Token. Works as a password: never log or show it. */
export function tmdbToken(): string | undefined {
  return process.env.TMDB_TOKEN?.trim() || undefined;
}

/** The "Borrow" link's catalogue search; `{query}` is replaced by the encoded title and author. */
export function borrowSearchUrl(): string {
  return process.env.BORROW_SEARCH_URL || "https://search.worldcat.org/search?q={query}";
}

/**
 * Falls back rather than throwing on an unrecognised value: a typo in an optional
 * env var must not stop the whole app from starting.
 */
export function defaultVisionModel(): VisionModel {
  return visionModelNamed(process.env.VISION_MODEL ?? "") ?? DEFAULT_VISION_MODEL;
}

export function fixtureVision(): boolean {
  return process.env.FIXTURE_VISION === "1";
}

export function scansDir(): string {
  return process.env.SCANS_DIR || "data/scans";
}

export function backupDir(): string {
  return process.env.BACKUP_DIR || "data/backups";
}

/** Like defaultVisionModel(), a typo here falls back rather than stopping the backup. */
function retentionCount(name: string, fallback: number): number {
  const v = process.env[name]?.trim();
  return v && /^\d+$/.test(v) ? Number(v) : fallback;
}

export function backupRetention(): { daily: number; monthly: number } {
  return { daily: retentionCount("BACKUP_KEEP_DAILY", 14), monthly: retentionCount("BACKUP_KEEP_MONTHLY", 12) };
}

export function hardcoverApiToken(): string | undefined {
  return process.env.HARDCOVER_API_TOKEN?.trim() || undefined;
}

/** Phone notifications, or null when no topic is set. The topic works as a password: never log it. */
export function ntfyConfig(): NtfyConfig | null {
  const topic = process.env.NTFY_TOPIC?.trim();
  if (!topic) return null;
  return {
    server: (process.env.NTFY_SERVER?.trim() || "https://ntfy.sh").replace(/\/+$/, ""),
    topic,
    token: process.env.NTFY_TOKEN?.trim() || undefined,
  };
}
