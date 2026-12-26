import { redirect } from "react-router";
import type { Route } from "./+types/side";
import { requireAuth } from "../lib/auth.server";
import { isSide } from "../lib/side";
import { rememberSide } from "../lib/side.server";

/** Remembers which side of the library this device shows, then goes back to the page it was asked from. */
export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const side = form.get("side");
  if (!isSide(side)) throw new Response("bad side", { status: 400 });
  const returnTo = String(form.get("returnTo") ?? "");
  // Only a path of this app: "//host" and "/\host" lead away from it.
  return redirect(/^\/(?![/\\])/.test(returnTo) ? returnTo : "/", { headers: { "Set-Cookie": await rememberSide(side) } });
}
