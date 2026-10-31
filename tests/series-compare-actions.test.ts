import { and, eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, externalId, libraryEntry, release, series, seriesWork, work } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";
import { matchKey } from "../app/lib/normalize";
import {
  addSeriesMember, applyMemberPosition, CompareError, dismissSeriesMember, linkWorkToMember,
} from "../app/lib/series-compare.server";
import type { SeriesMember, SeriesSource } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;
const member = (pos: number, title: string): SeriesMember =>
  ({ externalId: `HB${pos}`, title, authors: ["Act Author"], position: pos, releaseDate: null, releaseYear: 2002 });
const MEMBERS = [member(1, "Act One"), member(2, "Act Two"), member(3, "Act Three")];
const source: SeriesSource = {
  name: "stub",
  async booksByIsbn() { return new Map(); },
  async listMembers() { return MEMBERS; },
  async findSeries() { return null; },
};

function seed(db: Db, books: { title: string; pos: number | null }[] = [{ title: "Act One", pos: 1 }]) {
  for (const b of books) {
    ingestCandidate(db, { provider: "t", externalId: b.title, title: b.title, authors: ["Act Author"], isbns: [],
      seriesName: "Act Saga", seriesPosition: b.pos ?? undefined });
  }
  const id = db.select().from(series).all().find((s) => s.name === "Act Saga")!.id;
  db.update(series).set({ hardcoverStatus: "matched", hardcoverSeriesId: 88, hardcoverName: "Act Saga", hardcoverSlug: "act-saga" })
    .where(eq(series.id, id)).run();
  return id;
}
const workIdOf = (db: Db, title: string) => db.select().from(work).where(eq(work.title, title)).get()!.id;
const links = (db: Db) => db.select().from(externalId).where(eq(externalId.provider, "hardcover")).all()
  .map((x) => [x.entityId, x.value]);

test("addSeriesMember as read: new work, identity link, position, entry and a dated read event", async () => {
  const db = createTestDb();
  const id = seed(db);
  const workId = await addSeriesMember(db, source, id, "HB2", "read");
  expect(db.select().from(work).where(eq(work.id, workId)).get()!.title).toBe("Act Two");
  expect(links(db)).toEqual([[workId, "HB2"]]);
  expect(db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, id), eq(seriesWork.workId, workId))).get()!.position).toBe(2);
  expect(db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get()!.status).toBe("read");
  const events = db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).all();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ source: "manual" });
  expect(events[0].occurredAt).not.toBeNull();
});

test("addSeriesMember as want_to_read records no read event, and marks a pending release added", async () => {
  const db = createTestDb();
  const id = seed(db);
  setSeriesFollowStatus(db, id, "active");
  const f = getSeriesFollow(db, id)!;
  db.insert(release).values({ followId: f.id, title: "Act Three", provider: "hardcover", providerRef: "HB3",
    matchKey: matchKey("Act Three", "Act Author"), state: "new" }).run();
  const workId = await addSeriesMember(db, source, id, "HB3", "want_to_read");
  expect(db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).all()).toEqual([]);
  expect(db.select().from(release).get()!.state).toBe("added");
});

test("addSeriesMember refuses a book that is not in the list, without writing", async () => {
  const db = createTestDb();
  const id = seed(db);
  const before = db.select().from(work).all().length;
  await expect(addSeriesMember(db, source, id, "HB99", "read")).rejects.toMatchObject({ userFacing: false });
  expect(db.select().from(work).all()).toHaveLength(before);
});

test("dismissSeriesMember stores a dismissal on a followed series and refuses an unfollowed one", async () => {
  const db = createTestDb();
  const id = seed(db);
  await expect(dismissSeriesMember(db, source, id, "HB2")).rejects.toBeInstanceOf(CompareError);
  setSeriesFollowStatus(db, id, "active");
  await dismissSeriesMember(db, source, id, "HB2");
  expect(db.select().from(release).all().map((r) => [r.title, r.state, r.provider])).toEqual([["Act Two", "dismissed", "hardcover"]]);
  await dismissSeriesMember(db, source, id, "HB2"); // idempotent: still one row
  expect(db.select().from(release).all()).toHaveLength(1);
});

test("linkWorkToMember links, re-points a wrong link, and refuses a book already linked elsewhere", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Act One", pos: 1 }, { title: "Act Two Deluxe", pos: 9 }, { title: "Act Stray", pos: null }]);
  const deluxe = workIdOf(db, "Act Two Deluxe");
  const stray = workIdOf(db, "Act Stray");
  await linkWorkToMember(db, source, id, deluxe, "HB3");
  await linkWorkToMember(db, source, id, deluxe, "HB2"); // re-point: one link, to HB2
  expect(links(db)).toEqual([[deluxe, "HB2"]]);
  await expect(linkWorkToMember(db, source, id, stray, "HB2")).rejects.toMatchObject({ userFacing: true });
  expect(links(db)).toEqual([[deluxe, "HB2"]]);
});

test("linkWorkToMember refuses a work outside the series", async () => {
  const db = createTestDb();
  const id = seed(db);
  const { workId: outsider } = ingestCandidate(db, { provider: "t", externalId: "out", title: "Outsider", authors: ["X"], isbns: [] });
  await expect(linkWorkToMember(db, source, id, outsider, "HB2")).rejects.toMatchObject({ userFacing: false });
  expect(links(db)).toEqual([]);
});

test("applyMemberPosition moves only a linked work, to its member's position", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Act Two Deluxe", pos: 9 }, { title: "Act Stray", pos: 5 }]);
  const deluxe = workIdOf(db, "Act Two Deluxe");
  await linkWorkToMember(db, source, id, deluxe, "HB2");
  await applyMemberPosition(db, source, id, deluxe);
  const pos = (wid: number) => db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, id), eq(seriesWork.workId, wid))).get()!.position;
  expect(pos(deluxe)).toBe(2);
  await expect(applyMemberPosition(db, source, id, workIdOf(db, "Act Stray"))).rejects.toBeInstanceOf(CompareError);
  expect(pos(workIdOf(db, "Act Stray"))).toBe(5);
});
