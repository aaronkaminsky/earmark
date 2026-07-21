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
