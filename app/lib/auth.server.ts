import bcrypt from "bcryptjs";
import { createCookieSessionStorage, redirect } from "react-router";
import { passwordHash, sessionSecret } from "./config.server";

const storage = createCookieSessionStorage({
  cookie: {
    name: "__session",
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secrets: [sessionSecret()],
    maxAge: 60 * 60 * 24 * 30,
  },
});

export async function createSessionCookie(password: string): Promise<string | null> {
  if (!bcrypt.compareSync(password, passwordHash())) return null;
  const session = await storage.getSession();
  session.set("authed", true);
  return storage.commitSession(session);
}

export async function requireAuth(request: Request): Promise<void> {
  const session = await storage.getSession(request.headers.get("Cookie"));
  if (session.get("authed") !== true) throw redirect("/login");
}

export async function destroySessionCookie(request: Request): Promise<string> {
  const session = await storage.getSession(request.headers.get("Cookie"));
  return storage.destroySession(session);
}
