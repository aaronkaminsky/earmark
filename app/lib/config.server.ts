import { isVisionModel, type VisionModel } from "./vision-pricing";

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

/**
 * Falls back rather than throwing on an unrecognised value: a typo in an optional
 * env var must not stop the whole app from starting.
 */
export function defaultVisionModel(): VisionModel {
  const v = process.env.VISION_MODEL;
  return v && isVisionModel(v) ? v : "claude-opus-5";
}

export function fixtureVision(): boolean {
  return process.env.FIXTURE_VISION === "1";
}

export function scansDir(): string {
  return process.env.SCANS_DIR || "data/scans";
}
