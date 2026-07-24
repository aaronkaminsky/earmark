import { redirect } from "react-router";
import type { Route } from "./+types/logout";
import { destroySessionCookie, requireAuth } from "../lib/auth.server";

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const cookie = await destroySessionCookie(request);
  return redirect("/login", { headers: { "Set-Cookie": cookie } });
}
