import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { seriesMemberShown } from "../db/schema";

export function shownBookIds(db: Db, seriesId: number): Set<string> {
  return new Set(db.select({ id: seriesMemberShown.hardcoverBookId }).from(seriesMemberShown)
    .where(eq(seriesMemberShown.seriesId, seriesId)).all().map((r) => r.id));
}
