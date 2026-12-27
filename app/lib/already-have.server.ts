import { and, eq, inArray, ne, or } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { externalId, follow, release, work } from "../db/schema";
import type { WorkCandidate } from "../providers/types";
import { ActionError, notFound } from "./action-error";
import { isReading, isWatching } from "./media";
import { normalizeSeriesName } from "./normalize";
import { searchLibrary } from "./search.server";
import { alreadyHaveLabel } from "./settled";
import { recordUndo } from "./undo.server";

/** A new find that is a book already in the library, under another title or another record of it. */

export type OwnedMatch = { workId: number; title: string; authors: string[]; seriesName: string | null };

const LIKELY = 8;
const SEARCHED = 10;
const SMALL_WORDS = new Set(["the", "a", "an", "of", "and", "in", "to"]);
const words = (title: string) => new Set(normalizeSeriesName(title).split(" ").filter((w) => w && !SMALL_WORDS.has(w)));

/** The share of the shorter title's words that the other one has too. */
function likeness(a: Set<string>, b: Set<string>): number {
  const shorter = Math.min(a.size, b.size);
  return shorter ? [...a].filter((w) => b.has(w)).length / shorter : 0;
}

function bookFind(db: Db, releaseId: number) {
  const r = db.select().from(release).where(eq(release.id, releaseId)).get();
  if (!r) throw notFound("release");
  const candidate = r.rawData ? JSON.parse(r.rawData) as WorkCandidate : null;
  if (isWatching(candidate?.mediaType ?? "book")) throw new ActionError("not a book");
  return { r, candidate };
}

/** The books a find could be: with no search, those by its authors or in its series, likeliest first. */
export function ownedMatches(db: Db, releaseId: number, q = ""): OwnedMatch[] {
  const { r, candidate } = bookFind(db, releaseId);
  const books = (opts: Parameters<typeof searchLibrary>[1]) => searchLibrary(db, opts).filter((b) => isReading(b.mediaType));
  const shown = ({ workId, title, authors, seriesName }: OwnedMatch): OwnedMatch => ({ workId, title, authors, seriesName });
  if (q.trim()) return books({ q }).slice(0, SEARCHED).map(shown);

  const f = db.select().from(follow).where(eq(follow.id, r.followId)).get();
  const positions = new Map(f?.targetType !== "series" ? [] : (db.$client.prepare(
    "SELECT work_id id, position FROM series_work WHERE series_id = ?",
  ).all(f.targetId) as { id: number; position: number | null }[]).map((s) => [s.id, s.position]));
  const authors = new Set((candidate?.authors ?? []).map(normalizeSeriesName));
  const title = words(r.title);
  const score = (b: OwnedMatch) => likeness(title, words(b.title))
    + (candidate?.seriesPosition != null && positions.get(b.workId) === candidate.seriesPosition ? 1 : 0);
  return books({ sort: "title" })
    .filter((b) => positions.has(b.workId) || b.authors.some((a) => authors.has(normalizeSeriesName(a))))
    .map((b) => ({ b, score: score(b) }))
    .sort((x, y) => y.score - x.score)
    .slice(0, LIKELY)
    .map(({ b }) => shown(b));
}

/**
 * Saves the find's id on the book, so no later check offers it again, and clears the find, along with the same one
 * waiting under any other follow. Nothing else about the book changes.
 */
export function settleAsOwned(db: Db, releaseId: number, workId: number): void {
  const { r } = bookFind(db, releaseId);
  const owned = db.select().from(work).where(eq(work.id, workId)).get();
  if (!owned) throw notFound("work");
  if (!isReading(owned.mediaType)) throw new ActionError("not a book");
  // A key ending in "|" has no author, and a title alone could be somebody else's book.
  const sameFind = or(
    and(eq(release.provider, r.provider), eq(release.providerRef, r.providerRef)),
    r.matchKey && !r.matchKey.endsWith("|") ? eq(release.matchKey, r.matchKey) : undefined,
  );
  recordUndo(db, { label: alreadyHaveLabel(r.title, owned.title), path: "/releases" }, () => {
    const others = db.select().from(release).where(and(ne(release.id, r.id), inArray(release.state, ["new", "seen"]), sameFind)).all();
    for (const row of [r, ...others]) {
      db.insert(externalId).values({ entityType: "work", entityId: workId, provider: row.provider, value: row.providerRef }).onConflictDoNothing().run();
      db.update(release).set({ state: "dismissed", updatedAt: new Date().toISOString() }).where(eq(release.id, row.id)).run();
    }
  });
}
