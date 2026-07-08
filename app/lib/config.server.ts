export function databasePath(): string {
  return process.env.DATABASE_PATH ?? "data/app.db";
}

export function sessionSecret(): string {
  return process.env.SESSION_SECRET ?? "dev-secret-change-me";
}

export function passwordHash(): string {
  const h = process.env.APP_PASSWORD_HASH;
  if (!h) throw new Error("APP_PASSWORD_HASH is not set");
  return h;
}
