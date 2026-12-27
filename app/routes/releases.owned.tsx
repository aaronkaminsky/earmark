import type { Route } from "./+types/releases.owned";
import { getDb } from "../db/client.server";
import { throwAsResponse } from "../lib/action-error";
import { ownedMatches } from "../lib/already-have.server";
import { requireAuth } from "../lib/auth.server";

/** The books a new find could already be, for "Already have it…". A loader-only resource route. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const params = new URL(request.url).searchParams;
  const releaseId = Number(params.get("release"));
  if (!Number.isInteger(releaseId) || releaseId <= 0) throw new Response("bad release", { status: 400 });
  const q = params.get("q")?.trim() ?? "";
  try {
    return { q, books: ownedMatches(getDb(), releaseId, q) };
  } catch (e) {
    throwAsResponse(e);
  }
}
