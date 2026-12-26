import { eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { work, workCoverImage } from "../db/schema";

/** A cover the user tried to set that can't be used; the message is shown to them. */
export class CoverError extends Error {}

export const MAX_COVER_BYTES = 2 * 1024 * 1024;
const COVER_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const USER_SOURCES = new Set(["upload", "link"]);

export const uploadPath = (workId: number, version: number) => `/covers/${workId}?v=${version}`;

export function setLinkCover(db: Db, workId: number, url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new CoverError("That isn't an image link.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new CoverError("That isn't an image link.");
  db.transaction(() => {
    db.delete(workCoverImage).where(eq(workCoverImage.workId, workId)).run();
    db.update(work).set({ coverUrl: parsed.href, coverSource: "link" }).where(eq(work.id, workId)).run();
  });
}

export function setUploadCover(db: Db, workId: number, bytes: Buffer, mime: string, now = Date.now()): void {
  if (!bytes.length) throw new CoverError("That file is empty.");
  if (!COVER_TYPES.has(mime)) throw new CoverError("Covers must be JPEG, PNG or WebP images.");
  if (bytes.length > MAX_COVER_BYTES) throw new CoverError("That image is too large (2 MB at most).");
  db.transaction(() => {
    db.insert(workCoverImage).values({ workId, mime, bytes })
      .onConflictDoUpdate({ target: workCoverImage.workId, set: { mime, bytes } }).run();
    db.update(work).set({ coverUrl: uploadPath(workId, now), coverSource: "upload" }).where(eq(work.id, workId)).run();
  });
}

/** Drops the user's own cover (never a Hardcover one), so the found cover shows again. */
export function clearUserCover(db: Db, workId: number): void {
  const w = db.select({ source: work.coverSource }).from(work).where(eq(work.id, workId)).get();
  if (!w?.source || !USER_SOURCES.has(w.source)) return;
  db.transaction(() => {
    db.delete(workCoverImage).where(eq(workCoverImage.workId, workId)).run();
    db.update(work).set({ coverUrl: null, coverSource: null }).where(eq(work.id, workId)).run();
  });
}

/**
 * On merge, before the dropped work is deleted: the kept work's own user cover wins, then the
 * dropped work's (its upload moves over). Each Hardcover cover slot is kept, or filled from the
 * dropped work when empty.
 */
export function mergeCovers(db: Db, keptId: number, droppedId: number, now = Date.now()): void {
  const [kept] = db.select().from(work).where(eq(work.id, keptId)).all();
  const [dropped] = db.select().from(work).where(eq(work.id, droppedId)).all();
  const isUser = (s: string | null) => !!s && USER_SOURCES.has(s);
  if (!isUser(kept.coverSource) && isUser(dropped.coverSource)) {
    db.delete(workCoverImage).where(eq(workCoverImage.workId, keptId)).run();
    if (dropped.coverSource === "upload") {
      db.update(workCoverImage).set({ workId: keptId }).where(eq(workCoverImage.workId, droppedId)).run();
      db.update(work).set({ coverUrl: uploadPath(keptId, now), coverSource: "upload" }).where(eq(work.id, keptId)).run();
    } else {
      db.update(work).set({ coverUrl: dropped.coverUrl, coverSource: "link" }).where(eq(work.id, keptId)).run();
    }
  }
  if (kept.hardcoverCoverUrl == null && dropped.hardcoverCoverUrl != null) {
    db.update(work).set({ hardcoverCoverUrl: dropped.hardcoverCoverUrl }).where(eq(work.id, keptId)).run();
  }
  if (kept.posterUrl == null && dropped.posterUrl != null) {
    db.update(work).set({ posterUrl: dropped.posterUrl }).where(eq(work.id, keptId)).run();
  }
  db.delete(workCoverImage).where(eq(workCoverImage.workId, droppedId)).run();
}

/**
 * The cover a work shows, as a SQL expression over the `work` row aliased `w`: the user's own
 * cover (upload or link) first, then the first found edition cover, then Hardcover's cover, then a film's or season's poster.
 * Automatic sources never beat a user cover; Hardcover never beats an edition cover.
 */
export function coverSql(w: string): string {
  return `CASE WHEN ${w}.cover_source IN ('upload','link') THEN ${w}.cover_url
    ELSE COALESCE((SELECT e.cover_url FROM edition e WHERE e.work_id = ${w}.id AND e.cover_url IS NOT NULL
                   ORDER BY e.id LIMIT 1), ${w}.hardcover_cover_url, ${w}.poster_url) END`;
}

export function displayCover(db: Db, workId: number): string | null {
  const row = db.$client.prepare(`SELECT ${coverSql("w")} cover FROM work w WHERE w.id = ?`).get(workId) as
    { cover: string | null } | undefined;
  return row?.cover ?? null;
}
