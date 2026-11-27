import { eq } from "drizzle-orm";
import type { Route } from "./+types/covers.$workId";
import { getDb } from "../db/client.server";
import { workCoverImage } from "../db/schema";
import { requireAuth } from "../lib/auth.server";

/**
 * An uploaded cover, stored in the database so the nightly backup carries it. Outside the _app
 * layout on purpose (it returns bytes), and behind the same session as every page. The URL carries
 * a version that changes with every upload, so the bytes behind a given URL never change.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const workId = Number(params.workId);
  if (!Number.isInteger(workId)) throw new Response("not found", { status: 404 });
  const [image] = getDb().select().from(workCoverImage).where(eq(workCoverImage.workId, workId)).all();
  if (!image) throw new Response("not found", { status: 404 });
  return new Response(new Uint8Array(image.bytes), {
    headers: {
      "Content-Type": image.mime,
      "Content-Length": String(image.bytes.byteLength),
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
