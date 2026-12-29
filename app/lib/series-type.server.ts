import { and, eq, ne } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { series } from "../db/schema";
import { isReading, isWatching, READING_SQL, WATCHING_SQL, type MediaType, type SeriesType } from "./media";

/** The type a series' works share, or Mixed; the stored one when it has no works. */
const automaticSql = (s: string) => `COALESCE((
  SELECT CASE count(DISTINCT tw.media_type) WHEN 0 THEN NULL WHEN 1 THEN min(tw.media_type) ELSE 'mixed' END
  FROM series_work tsw JOIN work tw ON tw.id = tsw.work_id WHERE tsw.series_id = ${s}.id), ${s}.media_type)`;

/** The type a series is shown with, for a `series` row aliased `s`: the user's own, else the automatic one. */
export const seriesTypeSql = (s: string) => `CASE WHEN ${s}.type_own THEN ${s}.media_type ELSE ${automaticSql(s)} END`;

export function seriesTypeOf(db: Db, seriesId: number): { type: SeriesType; own: boolean; automatic: SeriesType } {
  const r = db.$client.prepare(`SELECT ${seriesTypeSql("s")} type, s.type_own own, ${automaticSql("s")} automatic FROM series s WHERE s.id = ?`)
    .get(seriesId) as { type: SeriesType; own: number; automatic: SeriesType } | undefined;
  return r ? { ...r, own: !!r.own } : { type: "book", own: false, automatic: "book" };
}

/** Sets the type the series is shown with, whatever its works are; null goes back to working it out. */
export function setSeriesType(db: Db, seriesId: number, type: SeriesType | null): { ok: true } | { error: string } {
  if (type === null) {
    db.update(series).set({ typeOwn: false }).where(eq(series.id, seriesId)).run();
    return { ok: true };
  }
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  const taken = db.select().from(series).where(and(eq(series.name, s.name), eq(series.mediaType, type), ne(series.id, seriesId))).get();
  if (taken) return { error: `Another series called ${s.name} already has that type.` };
  db.update(series).set({ mediaType: type, typeOwn: true }).where(eq(series.id, seriesId)).run();
  return { ok: true };
}

/** Types whose series match each other by name on their own: everything you read together, films and shows together, podcasts apart. */
export const familyOf = (type: MediaType): string => (isReading(type) ? "reading" : isWatching(type) ? "watching" : type);

/** Every series with its family. A Mixed one is a reading series when it holds anything you read, and a watching one when it holds only films and shows. */
export function seriesFamilies(db: Db): { id: number; name: string; family: string }[] {
  return (db.$client.prepare(
    `SELECT s.id, s.name, ${seriesTypeSql("s")} type, count(sw.work_id) works, COALESCE(sum(w.media_type IN ${READING_SQL}), 0) reading,
       COALESCE(sum(w.media_type IN ${WATCHING_SQL}), 0) watching
     FROM series s LEFT JOIN series_work sw ON sw.series_id = s.id LEFT JOIN work w ON w.id = sw.work_id
     GROUP BY s.id ORDER BY s.id`,
  ).all() as { id: number; name: string; type: SeriesType; works: number; reading: number; watching: number }[])
    .map(({ id, name, type, works, reading, watching }) => ({
      id, name, family: type !== "mixed" ? familyOf(type) : reading > 0 || works === 0 ? "reading" : watching === works ? "watching" : "mixed",
    }));
}

/** Whether a series holds only what you watch: it is worded as a show, not as books. */
export const isWatchingSeries = (db: Db, seriesId: number): boolean => seriesFamilies(db).some((s) => s.id === seriesId && s.family === "watching");
