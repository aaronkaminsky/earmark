import { createCookie } from "react-router";
import type { Db } from "../db/client.server";
import { READING_SQL, WATCHING_SQL } from "./media";
import { isSide, type Elsewhere, type Side } from "./side";

const cookie = createCookie("side", { path: "/", httpOnly: true, sameSite: "lax", maxAge: 365 * 24 * 60 * 60 });

export const rememberSide = (side: Side): Promise<string> => cookie.serialize(side);

/** The side chosen on this device. */
export async function sideOf(request: Request): Promise<Side> {
  const side = await cookie.parse(request.headers.get("Cookie"));
  return isSide(side) ? side : "both";
}

type Kind = "work" | "series" | "creator";
type Has = (kind: Kind, id: number) => boolean;

/** Every id on one side. A series or creator with works of both kinds is on both; one with none is where its type puts it, or on both. */
function idsOn(db: Db, side: "books" | "screen"): Record<Kind, Set<number>> {
  const types = side === "books" ? READING_SQL : WATCHING_SQL;
  const ids = (sql: string) => new Set(db.$client.prepare(sql).pluck().all() as number[]);
  return {
    work: ids(`SELECT id FROM work WHERE media_type IN ${types}`),
    series: ids(`SELECT sw.series_id FROM series_work sw JOIN work w ON w.id = sw.work_id WHERE w.media_type IN ${types}
      UNION SELECT s.id FROM series s WHERE (s.media_type IN ${types} OR s.media_type = 'mixed') AND NOT EXISTS (SELECT 1 FROM series_work sw WHERE sw.series_id = s.id)`),
    creator: ids(`SELECT wc.creator_id FROM work_creator wc JOIN work w ON w.id = wc.work_id WHERE w.media_type IN ${types}
      UNION SELECT c.id FROM creator c WHERE NOT EXISTS (SELECT 1 FROM work_creator wc WHERE wc.creator_id = c.id)`),
  };
}

export type SideView = {
  side: Side;
  has: Has;
  /** The rows on this side and, when that leaves none, where they are. */
  pick<T>(rows: T[], isOn: (row: T, has: Has) => boolean): { rows: T[]; elsewhere: Elsewhere | null };
};

const EVERYTHING: Has = () => true;

export function sideView(db: Db, side: Side): SideView {
  if (side === "both") return { side, has: EVERYTHING, pick: (rows) => ({ rows, elsewhere: null }) };
  const hasOn = (s: "books" | "screen"): Has => {
    const ids = idsOn(db, s);
    return (kind, id) => ids[kind].has(id);
  };
  const has = hasOn(side);
  return {
    side, has,
    pick(rows, isOn) {
      const kept = rows.filter((r) => isOn(r, has));
      if (kept.length || !rows.length) return { rows: kept, elsewhere: null };
      const other = side === "books" ? "screen" : "books";
      const otherHas = hasOn(other);
      const count = rows.filter((r) => isOn(r, otherHas)).length;
      return { rows: kept, elsewhere: count ? { side: other, count } : { side: "both", count: rows.length } };
    },
  };
}

export const viewOf = async (db: Db, request: Request): Promise<SideView> => sideView(db, await sideOf(request));
