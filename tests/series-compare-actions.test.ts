import { and, eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { collectionContent, consumptionEvent, externalId, libraryEntry, release, series, seriesMemberShown, seriesWork, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";
import { matchKey } from "../app/lib/normalize";
import {
  addSeriesMember, applyMemberPosition, CompareError, dismissSeriesMember, linkWorkToMember, loadComparison,
  keepOnlyInCollection, saveCollectionContents, showSeriesMember, undismissSeriesMember, unshowSeriesMember,
} from "../app/lib/series-compare.server";
import { visibleMembers, groupSeries } from "../app/lib/series-groups";
import { allRows } from "../app/lib/series-standing";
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

test("addSeriesMember as in_progress records a dated read event", async () => {
  const db = createTestDb();
  const id = seed(db);
  const workId = await addSeriesMember(db, source, id, "HB2", "in_progress");
  const events = db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).all();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ source: "manual" });
  expect(events[0].occurredAt).not.toBeNull();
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
  // adding a dismissed member is the restore: its release flips to added
  await addSeriesMember(db, source, id, "HB2", "want_to_read");
  expect(db.select().from(release).all().map((r) => r.state)).toEqual(["added"]);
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

function ownedElsewhere(db: Db, title: string, status: "read" | "abandoned") {
  const { workId } = ingestCandidate(db, { provider: "t", externalId: `o-${title}`, title, authors: ["Act Author"], isbns: [],
    seriesName: "Other Saga", seriesPosition: 4 });
  upsertLibraryEntry(db, workId, { status });
  return workId;
}
const eventsOf = (db: Db, wid: number) => db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, wid)).all();
const statusOf = (db: Db, wid: number) => db.select().from(libraryEntry).where(eq(libraryEntry.workId, wid)).get()!.status;

test("addSeriesMember never overwrites an existing entry's status or adds a read event", async () => {
  const db = createTestDb();
  const id = seed(db);
  const existing = ownedElsewhere(db, "Act Two", "read");
  const before = eventsOf(db, existing).length;
  const got = await addSeriesMember(db, source, id, "HB2", "want_to_read");
  expect(got).toBe(existing);
  expect(statusOf(db, existing)).toBe("read");
  expect(db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, id), eq(seriesWork.workId, existing))).get()!.position).toBe(2);
  expect(eventsOf(db, existing)).toHaveLength(before);
  // positive control: a fresh member added as read does get its event
  const fresh = await addSeriesMember(db, source, id, "HB3", "read");
  expect(eventsOf(db, fresh)).toHaveLength(1);
});

test("addSeriesMember keeps an abandoned work abandoned when added as read", async () => {
  const db = createTestDb();
  const id = seed(db);
  const existing = ownedElsewhere(db, "Act Two", "abandoned");
  await addSeriesMember(db, source, id, "HB2", "read");
  expect(statusOf(db, existing)).toBe("abandoned");
  expect(eventsOf(db, existing)).toHaveLength(0);
});

test("adding the same member as read twice records exactly one event", async () => {
  const db = createTestDb();
  const id = seed(db);
  const a = await addSeriesMember(db, source, id, "HB2", "read");
  const b = await addSeriesMember(db, source, id, "HB2", "read");
  expect(b).toBe(a);
  expect(eventsOf(db, a)).toHaveLength(1);
});

test("dismissing a member with a pending release flips that release to dismissed", async () => {
  const db = createTestDb();
  const id = seed(db);
  setSeriesFollowStatus(db, id, "active");
  const f = getSeriesFollow(db, id)!;
  db.insert(release).values({ followId: f.id, title: "Act Two", provider: "hardcover", providerRef: "HB2",
    matchKey: matchKey("Act Two", "Act Author"), state: "new" }).run();
  await dismissSeriesMember(db, source, id, "HB2");
  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].state).toBe("dismissed");
});

test("linking keeps a link into another series' list, and re-pointing within this list leaves one link to it", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Act One", pos: 1 }, { title: "Act Two Deluxe", pos: 9 }]);
  const deluxe = workIdOf(db, "Act Two Deluxe");
  db.insert(externalId).values({ entityType: "work", entityId: deluxe, provider: "hardcover", value: "HB-OTHER" }).run();
  await linkWorkToMember(db, source, id, deluxe, "HB3");
  await linkWorkToMember(db, source, id, deluxe, "HB2"); // re-point within the list
  expect(links(db).sort()).toEqual([[deluxe, "HB-OTHER"], [deluxe, "HB2"]]);
  const c = await loadComparison(db, source, id, { cacheOnly: false });
  expect(allRows(c!).find((r) => r.member.externalId === "HB2")!.kind).toBe("owned");
  await applyMemberPosition(db, source, id, deluxe);
  expect(db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, id), eq(seriesWork.workId, deluxe))).get()!.position).toBe(2);
});

test("add, dismiss, link and Use X list the members in the series' track mode", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Act One", pos: 1 }, { title: "Act Stray", pos: 9 }]);
  db.update(series).set({ trackMode: "issues" }).where(eq(series.id, id)).run();
  setSeriesFollowStatus(db, id, "active");
  const modes: (string | undefined)[] = [];
  const recording: SeriesSource = { ...source, async listMembers(_id, opts = {}) { modes.push(opts.mode); return MEMBERS; } };
  await addSeriesMember(db, recording, id, "HB2", "want_to_read");
  await dismissSeriesMember(db, recording, id, "HB3");
  const stray = workIdOf(db, "Act Stray");
  await linkWorkToMember(db, recording, id, stray, "HB1");
  await applyMemberPosition(db, recording, id, stray);
  expect(modes).toEqual(["issues", "issues", "issues", "issues"]);
});

test("a work with two links into this list: the page row and Use X pick the same member", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Act One", pos: 1 }, { title: "Act Merged", pos: 9 }]);
  const merged = workIdOf(db, "Act Merged");
  // e.g. after mergeWorks of two works linked to different members: the older link is HB3
  db.insert(externalId).values({ entityType: "work", entityId: merged, provider: "hardcover", value: "HB3" }).run();
  db.insert(externalId).values({ entityType: "work", entityId: merged, provider: "hardcover", value: "HB2" }).run();
  const c = (await loadComparison(db, source, id, { cacheOnly: false }))!;
  const shown = allRows(c).find((r) => r.kind === "owned" && r.work.workId === merged)!;
  expect(shown.member.externalId).toBe("HB3");
  await applyMemberPosition(db, source, id, merged);
  expect(db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, id), eq(seriesWork.workId, merged))).get()!.position)
    .toBe(shown.member.position);
});

const stored = (db: Db) => db.select().from(collectionContent).all().map((r) => r.hardcoverBookId).sort();

test("saveCollectionContents stores the ticks and loadComparison shows them contained", async () => {
  const db = createTestDb();
  const id = seed(db);
  const one = workIdOf(db, "Act One");
  await saveCollectionContents(db, source, id, one, ["HB2"]);
  const rows = allRows((await loadComparison(db, source, id, { cacheOnly: false }))!);
  const hb2 = rows.find((r) => r.member.externalId === "HB2")!;
  expect(hb2.kind).toBe("contained");
  expect(hb2.kind === "contained" && hb2.collection.workId).toBe(one);
  expect(rows.find((r) => r.member.externalId === "HB3")!.kind).toBe("missing");
});

test("saving replaces this series' ticks but keeps ticks for books outside its list", async () => {
  const db = createTestDb();
  const id = seed(db);
  const one = workIdOf(db, "Act One");
  db.insert(collectionContent).values({ collectionWorkId: one, hardcoverBookId: "HB-OTHER", createdAt: "2026-01-01" }).run();
  await saveCollectionContents(db, source, id, one, ["HB2"]);
  expect(stored(db)).toEqual(["HB-OTHER", "HB2"]);
  await saveCollectionContents(db, source, id, one, ["HB3"]);
  expect(stored(db)).toEqual(["HB-OTHER", "HB3"]);
  await saveCollectionContents(db, source, id, one, []);
  expect(stored(db)).toEqual(["HB-OTHER"]);
});

test("saving marks the newly ticked members' pending releases added and leaves others", async () => {
  const db = createTestDb();
  const id = seed(db);
  setSeriesFollowStatus(db, id, "active");
  const f = getSeriesFollow(db, id)!;
  const rel = (title: string, state: "new" | "seen" | "dismissed") =>
    db.insert(release).values({ followId: f.id, title, provider: "hardcover", providerRef: title,
      matchKey: matchKey(title, "Act Author"), state }).run();
  rel("Act Two", "new");
  rel("Act Three", "new");
  const states = () => Object.fromEntries(db.select().from(release).all().map((r) => [r.title, r.state]));
  const one = workIdOf(db, "Act One");
  await saveCollectionContents(db, source, id, one, ["HB2"]);
  expect(states()).toEqual({ "Act Two": "added", "Act Three": "new" });
  db.update(release).set({ state: "dismissed" }).where(eq(release.title, "Act Three")).run();
  await saveCollectionContents(db, source, id, one, ["HB2", "HB3"]);
  expect(states()).toEqual({ "Act Two": "added", "Act Three": "dismissed" });
  // positive control: a seen release of a newly ticked member does flip
  db.update(release).set({ state: "seen" }).where(eq(release.title, "Act Three")).run();
  await saveCollectionContents(db, source, id, one, ["HB2"]);
  await saveCollectionContents(db, source, id, one, ["HB2", "HB3"]);
  expect(states()["Act Three"]).toBe("added");
});

test("an unfollowed series stores ticks and skips the inbox", async () => {
  const db = createTestDb();
  const id = seed(db);
  await saveCollectionContents(db, source, id, workIdOf(db, "Act One"), ["HB2", "HB3"]);
  expect(stored(db)).toEqual(["HB2", "HB3"]);
  expect(db.select().from(release).all()).toEqual([]);
});

test("forged saves are rejected and store nothing", async () => {
  const db = createTestDb();
  const id = seed(db);
  const one = workIdOf(db, "Act One");
  const { workId: outsider } = ingestCandidate(db, { provider: "t", externalId: "out", title: "Outsider", authors: ["X"], isbns: [] });
  db.insert(externalId).values({ entityType: "work", entityId: one, provider: "hardcover", value: "HB1" }).run();
  const rejected = async (p: Promise<void>) => {
    await expect(p).rejects.toBeInstanceOf(CompareError);
    await expect(p).rejects.toMatchObject({ userFacing: false });
  };
  await rejected(saveCollectionContents(db, source, id, one, ["HB99"]));
  await rejected(saveCollectionContents(db, source, id, outsider, ["HB2"]));
  await rejected(saveCollectionContents(db, source, id, one, ["HB1"]));
  expect(stored(db)).toEqual([]);
  // positive control: the same save without HB1 succeeds
  await saveCollectionContents(db, source, id, one, ["HB2"]);
  expect(stored(db)).toEqual(["HB2"]);
});

test("saving one collection's ticks leaves another collection's ticks of the same book", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Act One", pos: 1 }, { title: "Act Omnibus", pos: 9 }]);
  const one = workIdOf(db, "Act One");
  const two = workIdOf(db, "Act Omnibus");
  const pairs = () => db.select().from(collectionContent).all().map((r) => [r.collectionWorkId, r.hardcoverBookId]).sort();
  await saveCollectionContents(db, source, id, one, ["HB2"]);
  await saveCollectionContents(db, source, id, two, ["HB2"]);
  expect(pairs()).toEqual([[one, "HB2"], [two, "HB2"]].sort());
  await saveCollectionContents(db, source, id, two, []);
  expect(pairs()).toEqual([[one, "HB2"]]);
});

test("re-saving unchanged ticks does not re-add a reset release", async () => {
  const db = createTestDb();
  const id = seed(db);
  setSeriesFollowStatus(db, id, "active");
  const f = getSeriesFollow(db, id)!;
  for (const t of ["Act Two", "Act Three"]) {
    db.insert(release).values({ followId: f.id, title: t, provider: "hardcover", providerRef: t,
      matchKey: matchKey(t, "Act Author"), state: "new" }).run();
  }
  const states = () => Object.fromEntries(db.select().from(release).all().map((r) => [r.title, r.state]));
  const one = workIdOf(db, "Act One");
  await saveCollectionContents(db, source, id, one, ["HB2"]);
  expect(states()["Act Two"]).toBe("added");
  db.update(release).set({ state: "new" }).where(eq(release.title, "Act Two")).run();
  await saveCollectionContents(db, source, id, one, ["HB2"]);
  expect(states()["Act Two"]).toBe("new");
  // positive control: a newly ticked member does flip, and the reset one still does not
  await saveCollectionContents(db, source, id, one, ["HB2", "HB3"]);
  expect(states()).toEqual({ "Act Two": "new", "Act Three": "added" });
});

test("saving a repeated id succeeds and stores one row", async () => {
  const db = createTestDb();
  const id = seed(db);
  await saveCollectionContents(db, source, id, workIdOf(db, "Act One"), ["HB2", "HB2"]);
  expect(stored(db)).toEqual(["HB2"]);
});

test("saving a hidden member's id is rejected and stores nothing", async () => {
  const db = createTestDb();
  const id = seed(db);
  const one = workIdOf(db, "Act One");
  const gm = (m: SeriesMember) => ({ ...m, group: "main" as const, groupName: null, groupPosition: m.position, tags: [],
    compilation: false, anthology: false });
  const withHidden: SeriesSource = {
    ...source,
    async listGrouping() {
      return {
        groups: [{ kind: "main" as const, name: null, members: MEMBERS.map(gm) }],
        hidden: [{ member: gm(member(9, "Act Hidden")), reason: "box set" as const }], tagged: [],
      };
    },
  };
  const p = saveCollectionContents(db, withHidden, id, one, ["HB9"]);
  await expect(p).rejects.toBeInstanceOf(CompareError);
  await expect(p).rejects.toMatchObject({ userFacing: false });
  expect(stored(db)).toEqual([]);
  // positive control: a visible id saves
  await saveCollectionContents(db, withHidden, id, one, ["HB2"]);
  expect(stored(db)).toEqual(["HB2"]);
});

const rawEntry = (id: number, title: string, position: number | null, readers: number) => ({
  position,
  book: { id, title, releaseYear: null, releaseDate: null, compilation: false, usersCount: readers, authors: ["Act Author"], memberships: [] },
});
const ENTRIES = [rawEntry(1, "Act One", 1, 50), rawEntry(2, "Act Two", 2, 50), rawEntry(5, "Act Early Story", 1.5, 3)];
const groupingSource: SeriesSource = {
  ...source,
  async listGrouping(id, opts = {}) { return groupSeries(id, ENTRIES, opts.mode ?? "volumes", opts.shown); },
  async listMembers(id, opts = {}) { return visibleMembers(groupSeries(id, ENTRIES, opts.mode ?? "volumes", opts.shown)); },
};

test("a put-back hidden member can be added", async () => {
  const db = createTestDb();
  const id = seed(db);
  await expect(addSeriesMember(db, groupingSource, id, "5", "want_to_read")).rejects.toBeInstanceOf(CompareError);
  await showSeriesMember(db, groupingSource, id, "5");
  const workId = await addSeriesMember(db, groupingSource, id, "5", "want_to_read");
  expect(db.select().from(work).where(eq(work.id, workId)).get()!.title).toBe("Act Early Story");
});

test("showSeriesMember refuses a visible member", async () => {
  const db = createTestDb();
  const id = seed(db);
  const p = showSeriesMember(db, groupingSource, id, "1");
  await expect(p).rejects.toBeInstanceOf(CompareError);
  await expect(p).rejects.toMatchObject({ userFacing: false });
  await showSeriesMember(db, groupingSource, id, "5");
  expect(db.select().from(seriesMemberShown).all().map((r) => r.hardcoverBookId)).toEqual(["5"]);
});

test("unshowSeriesMember hides it again", async () => {
  const db = createTestDb();
  const id = seed(db);
  await showSeriesMember(db, groupingSource, id, "5");
  expect((await loadComparison(db, groupingSource, id, { cacheOnly: false }))!.hidden).toEqual([]);
  unshowSeriesMember(db, id, "5");
  const c = (await loadComparison(db, groupingSource, id, { cacheOnly: false }))!;
  expect(c.hidden.map((h) => h.bookId)).toEqual(["5"]);
  expect(() => unshowSeriesMember(db, id, "5")).toThrow(CompareError);
});

test("undismiss returns a dismissed member to missing with release state seen", async () => {
  const db = createTestDb();
  const id = seed(db);
  setSeriesFollowStatus(db, id, "active");
  await dismissSeriesMember(db, source, id, "HB2");
  const kind = async () => allRows((await loadComparison(db, source, id, { cacheOnly: false }))!).find((r) => r.member.externalId === "HB2")!.kind;
  expect(await kind()).toBe("dismissed");
  await undismissSeriesMember(db, source, id, "HB2");
  expect(db.select().from(release).all().map((r) => r.state)).toEqual(["seen"]);
  expect(await kind()).toBe("missing");
});

test("undismiss refuses a member that is not dismissed", async () => {
  const db = createTestDb();
  const id = seed(db);
  setSeriesFollowStatus(db, id, "active");
  const f = getSeriesFollow(db, id)!;
  db.insert(release).values({ followId: f.id, title: "Act Two", provider: "hardcover", providerRef: "HB2",
    matchKey: matchKey("Act Two", "Act Author"), state: "new" }).run();
  const p = undismissSeriesMember(db, source, id, "HB2");
  await expect(p).rejects.toBeInstanceOf(CompareError);
  await expect(p).rejects.toMatchObject({ userFacing: false });
  expect(db.select().from(release).all().map((r) => r.state)).toEqual(["new"]);
  await dismissSeriesMember(db, source, id, "HB2");
  await undismissSeriesMember(db, source, id, "HB2");
});

async function keepOnlySetup(db: Db, status: "want_to_read" | "read" = "want_to_read") {
  const id = seed(db, [{ title: "Act One", pos: 1 }, { title: "Act Two", pos: 2 }]);
  const coll = workIdOf(db, "Act One");
  const story = workIdOf(db, "Act Two");
  await linkWorkToMember(db, source, id, story, "HB2");
  upsertLibraryEntry(db, coll, { status: "read" });
  upsertLibraryEntry(db, story, { status });
  return { id, coll, story };
}
const rowFor = async (db: Db, id: number, bookId: string) =>
  allRows((await loadComparison(db, source, id, { cacheOnly: false }))!).find((r) => r.member.externalId === bookId)!;

test("keep only deletes the separate work and the story becomes contained", async () => {
  const db = createTestDb();
  const { id, coll, story } = await keepOnlySetup(db);
  await saveCollectionContents(db, source, id, coll, ["HB2"]);
  expect((await rowFor(db, id, "HB2")).kind).toBe("owned");
  await keepOnlyInCollection(db, source, id, story, false);
  expect(db.select().from(work).where(eq(work.id, story)).get()).toBeUndefined();
  const row = await rowFor(db, id, "HB2");
  expect(row.kind).toBe("contained");
  expect(row.kind === "contained" && row.collection.workId).toBe(coll);
  expect(db.select().from(work).where(eq(work.id, coll)).get()).toBeDefined();
});

test("keep only refuses without confirmation when the work has read events", async () => {
  const db = createTestDb();
  const { id, coll, story } = await keepOnlySetup(db, "read");
  await saveCollectionContents(db, source, id, coll, ["HB2"]);
  db.insert(consumptionEvent).values({ workId: story, source: "manual", occurredAt: "2026-01-01" }).run();
  const p = keepOnlyInCollection(db, source, id, story, false);
  await expect(p).rejects.toBeInstanceOf(CompareError);
  await expect(p).rejects.toMatchObject({ message: "Tick the confirmation to delete read history", userFacing: true });
  expect(db.select().from(work).where(eq(work.id, story)).get()).toBeDefined();
  await keepOnlyInCollection(db, source, id, story, true);
  expect(db.select().from(work).where(eq(work.id, story)).get()).toBeUndefined();
});

test("keep only refuses when no other collection holds it", async () => {
  const db = createTestDb();
  const { id, coll, story } = await keepOnlySetup(db);
  const p = keepOnlyInCollection(db, source, id, story, false);
  await expect(p).rejects.toMatchObject({ message: "That book is not in a collection here.", userFacing: false });
  expect(db.select().from(work).where(eq(work.id, story)).get()).toBeDefined();
  await saveCollectionContents(db, source, id, coll, ["HB2"]);
  await keepOnlyInCollection(db, source, id, story, false);
  expect(db.select().from(work).where(eq(work.id, story)).get()).toBeUndefined();
});
