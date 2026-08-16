import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import type { Route } from "./+types/scans.$batchId";
import { getDb } from "../db/client.server";
import { importBatch } from "../db/schema";
import { requireAuth } from "../lib/auth.server";

/**
 * The scan image lives under SCANS_DIR, outside public/, so this is the only way
 * to see it — and it needs the same session every other page does. Outside the
 * _app layout on purpose: it returns bytes, not a page.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const batchId = Number(params.batchId);
  if (!Number.isInteger(batchId)) throw new Response("not found", { status: 404 });

  const db = getDb();
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  if (!batch || batch.source !== "photo" || !batch.imagePath) {
    throw new Response("not found", { status: 404 });
  }

  let bytes: Buffer;
  try {
    bytes = readFileSync(batch.imagePath);
  } catch {
    // The row can outlive its file — a restored database, a cleared volume.
    throw new Response("not found", { status: 404 });
  }

  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(bytes.byteLength),
      // Private: it is one user's photograph, and it never changes once written.
      "Cache-Control": "private, max-age=3600",
    },
  });
}
