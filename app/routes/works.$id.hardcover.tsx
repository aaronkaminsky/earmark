import type { Route } from "./+types/works.$id.hardcover";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { hardcoverErrorMessage } from "../lib/hardcover-link.server";
import { resolveMatch } from "../lib/hardcover-match.server";
import { getSeriesSource } from "../providers/index.server";

/**
 * The book's page on Hardcover. Its address needs a lookup the first time, so the book page links here instead of
 * waiting for it. With `?title=1` it answers with the match's title. Outside the _app layout: it has no page.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const wantsTitle = new URL(request.url).searchParams.has("title");
  const db = getDb();
  const source = getSeriesSource(db);
  try {
    const book = source && await resolveMatch(db, source, Number(params.id));
    if (wantsTitle) return Response.json({ title: book?.title ?? null });
    if (book?.slug) return new Response(null, { status: 302, headers: { Location: `https://hardcover.app/books/${encodeURIComponent(book.slug)}` } });
    return new Response("This book's page on Hardcover wasn't found.", { status: 404 });
  } catch (e) {
    console.error("looking up the Hardcover match failed:", e);
    return wantsTitle ? Response.json({ title: null }) : new Response(hardcoverErrorMessage(e), { status: 502 });
  }
}
