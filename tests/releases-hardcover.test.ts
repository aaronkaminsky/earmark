import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { collectionContent, externalId, release, series, seriesMemberShown, seriesWork, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";
import { unlinkSeries } from "../app/lib/hardcover-link.server";
import { addReleaseToLibrary, checkSeriesNow, runReleaseCheck } from "../app/lib/releases.server";
import { groupSeries, visibleMembers } from "../app/lib/series-groups";
import { parseSeriesEntries } from "../app/providers/hardcover.server";
import { ProviderAuthError, ProviderUnavailableError } from "../app/providers/http.server";
import type { MetadataProvider, SeriesMember, SeriesSource, WorkCandidate } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;
const SERIES = { externalId: "77", name: "Canon Saga", slug: "canon-saga" };
const member = (pos: number | null, title: string, year = 2001): SeriesMember =>
  ({ externalId: `HB${pos ?? title}`, title, authors: ["Canon Author"], position: pos, releaseDate: null, releaseYear: year });

function source(members: SeriesMember[], books: Record<string, string> = {}, opts: { throws?: Error } = {}) {
  const calls = { isbn: 0, members: 0 };
  const s: SeriesSource = {
    name: "stub",
    async booksByIsbn(isbns) {
      calls.isbn++;
      if (opts.throws) throw opts.throws;
      return new Map(isbns.filter((i) => books[i]).map((i) => [i, { bookId: books[i], series: [SERIES] }]));
    },
    async listMembers() { calls.members++; if (opts.throws) throw opts.throws; return members; },
    async findSeries() { return null; },
  };
  return { s, calls };
}

const authorSearch = (results: WorkCandidate[]): MetadataProvider =>
  ({ name: "stub", async searchWorks() { return results; }, async lookupByIsbn() { return null; } });

function seed(db: Db, books: { title: string; isbn: string; pos: number | null }[]) {
  for (const b of books) {
    const { workId } = ingestCandidate(db, { provider: "t", externalId: b.title, title: b.title, authors: ["Canon Author"],
      isbns: [b.isbn], seriesName: "Canon Saga", seriesPosition: b.pos ?? undefined });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const id = db.select().from(series).all().find((x) => x.name === "Canon Saga")!.id;
  setSeriesFollowStatus(db, id, "active");
  return id;
}
const titles = (db: Db) => db.select().from(release).all().map((r) => r.title).sort();

test("a matched series inserts exactly the missing canonical books, with no recency floor", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One"), member(2, "Canon Two", 1999), member(3, "Canon Three")], { "9780000000011": "HB1" });
  const stats = await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(stats.found).toBe(2);
  expect(titles(db)).toEqual(["Canon Three", "Canon Two"]);
  const r = db.select().from(release).all().find((x) => x.title === "Canon Two")!;
  expect(r).toMatchObject({ provider: "hardcover", providerRef: "HB2", origin: "sweep", state: "new", publicationDate: "1999" });
  expect(JSON.parse(r.rawData!)).toMatchObject({ provider: "hardcover", externalId: "HB2", seriesPosition: 2 });
});

test("a book ticked in a library collection is not inserted as a release; an unticked sibling is", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const box = ingestCandidate(db, { provider: "t", externalId: "Box", title: "Canon Omnibus", authors: ["Other Person"], isbns: [] }).workId;
  db.insert(collectionContent).values({ collectionWorkId: box, hardcoverBookId: "HB-A", createdAt: "2026-01-01" }).run();
  db.update(work).set({ isCollection: true }).where(eq(work.id, box)).run();
  const { s } = source([member(1, "Canon One"), { ...member(null, "Canon A"), externalId: "HB-A" },
    { ...member(null, "Canon B"), externalId: "HB-B" }], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual(["Canon B"]);
});

test("a book ticked only in a work no longer flagged as a collection is inserted as a release again", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const box = ingestCandidate(db, { provider: "t", externalId: "Box", title: "Canon Omnibus", authors: ["Other Person"], isbns: [] }).workId;
  db.insert(collectionContent).values({ collectionWorkId: box, hardcoverBookId: "HB-A", createdAt: "2026-01-01" }).run();
  const { s } = source([member(1, "Canon One"), { ...member(null, "Canon A"), externalId: "HB-A" },
    { ...member(null, "Canon B"), externalId: "HB-B" }], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual(["Canon A", "Canon B"]);
});

test("author search is not consulted for a matched series", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One"), member(9, "Canon Nine")], { "9780000000011": "HB1" });
  const noise: WorkCandidate = { provider: "stub", externalId: "N", title: "Unrelated Novel", authors: ["Canon Author"],
    isbns: [], firstPublicationYear: new Date().getFullYear() };
  await runReleaseCheck(db, [authorSearch([noise])], { seriesSource: s });
  expect(titles(db)).toEqual(["Canon Nine"]);
});

test("owned by identity even when the library title differs", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon Vol. 2 Deluxe", isbn: "9780000000022", pos: null }]);
  const { s } = source([member(2, "Canon Two"), member(9, "Canon Nine")], { "9780000000022": "HB2" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual(["Canon Nine"]);
});

test("owned by position only through a work with no Hardcover link", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon Volume Three", isbn: "9780000000033", pos: 3 }]); // ISBN unknown to the source
  const { s } = source([member(3, "Canon Three: The Fall"), member(9, "Canon Nine")], {});
  // Unknown ISBN means no votes: force the match as if set manually.
  const id = db.select().from(series).all()[0].id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 77, hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga" })
    .where(eq(series.id, id)).run();
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual(["Canon Nine"]);
});

test("owned by matchKey, plain and parenthetical-stripped, with no identity or position claim", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: null }, { title: "Canon Two", isbn: "9780000000022", pos: null }]);
  const { s } = source([member(1, "Canon One"), member(2, "Canon Two (Deluxe)"), member(3, "Canon Three")], {});
  const id = db.select().from(series).all()[0].id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 77, hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga" })
    .where(eq(series.id, id)).run();
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual(["Canon Three"]);
});

test("a mis-positioned book linked to #4 does not hide a missing #5", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon Four", isbn: "9780000000044", pos: 5 }]);
  const { s } = source([member(4, "Canon Four"), member(5, "Canon Five")], { "9780000000044": "HB4" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual(["Canon Five"]);
});

test("a story's in-between number held by an unlinked owned work counts as owned; one not held gets a release", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }, { title: "Some Novella", isbn: "9780000000012", pos: 2.5 }]);
  const story = (no: number, title: string) => ({ ...member(null, title), group: "stories", groupPosition: no });
  const { s } = source([member(1, "Canon One"), story(2.5, "Canon Interlude"), story(3.5, "Canon Coda")], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual(["Canon Coda"]);
});

test("a dismissed release stays dismissed across checks", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One"), member(2, "Canon Two")], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  db.update(release).set({ state: "dismissed" }).run();
  s.listMembers = async () => [member(1, "Canon One"), member(2, "Canon Two"), member(9, "Canon Nine")];
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(db.select().from(release).all().map((r) => r.state).sort()).toEqual(["dismissed", "new"]);
});

test("resolves once, then reuses the stored match", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s, calls } = source([member(1, "Canon One")], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(calls.isbn).toBe(1); // second check: every work already linked, so no lookups
  expect(calls.members).toBe(2);
});

test("unmatched retries only after 30 days; unlinked never calls the source", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s, calls } = source([], {});
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(db.select().from(series).get()!.hardcoverStatus).toBe("unmatched");
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(calls.isbn).toBe(1);
  db.update(series).set({ hardcoverCheckedAt: new Date(Date.now() - 31 * 864e5).toISOString() }).run();
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(calls.isbn).toBe(2);
  unlinkSeries(db, id);
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(calls.isbn).toBe(2);
});

test("a failing source falls back to author search and reports the outage", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([], {}, { throws: new ProviderUnavailableError("hardcover", 30_000, "down") });
  const recent: WorkCandidate = { provider: "stub", externalId: "R", title: "Canon Two", authors: ["Canon Author"],
    isbns: [], firstPublicationYear: new Date().getFullYear() };
  const result = await checkSeriesNow(db, id, [authorSearch([recent])], s);
  expect(result.unavailable).toEqual([{ provider: "hardcover", retryAfterMs: 30_000 }]);
  expect(titles(db)).toEqual(["Canon Two"]);
});

test("an auth-rejected source falls back and reports hardcover as unavailable", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([], {}, { throws: new ProviderAuthError("hardcover", 6 * 3600_000, "x") });
  const recent: WorkCandidate = { provider: "stub", externalId: "R", title: "Canon Two", authors: ["Canon Author"],
    isbns: [], firstPublicationYear: new Date().getFullYear() };
  const result = await checkSeriesNow(db, id, [authorSearch([recent])], s);
  expect(result.unavailable).toEqual([{ provider: "hardcover", retryAfterMs: 6 * 3600_000 }]);
  expect(titles(db)).toEqual(["Canon Two"]);
});

test("an unexpected source error falls back, is not an outage, and is logged", async () => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const db = createTestDb();
    const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
    const { s } = source([], {}, { throws: new Error("boom") });
    const recent: WorkCandidate = { provider: "stub", externalId: "R", title: "Canon Two", authors: ["Canon Author"],
      isbns: [], firstPublicationYear: new Date().getFullYear() };
    const result = await checkSeriesNow(db, id, [authorSearch([recent])], s);
    expect(result.unavailable).toEqual([]);
    expect(titles(db)).toEqual(["Canon Two"]);
    expect(spy).toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});

test("adding a Hardcover release links the new work by identity", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One"), member(2, "Canon Two")], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  const r = db.select().from(release).get()!;
  const workId = addReleaseToLibrary(db, r.id, { status: "want_to_read", linkSeries: true });
  expect(db.select().from(externalId).all().some((x) => x.provider === "hardcover" && x.value === "HB2" && x.entityId === workId)).toBe(true);
  const sw = db.select().from(seriesWork).all().find((x) => x.workId === workId)!;
  expect(sw.position).toBe(2);
});

test("checkSeriesNow uses the Hardcover path as a backlist pass", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One"), member(2, "Canon Two")], { "9780000000011": "HB1" });
  await checkSeriesNow(db, id, [authorSearch([])], s);
  expect(db.select().from(release).get()).toMatchObject({ title: "Canon Two", origin: "backlist", state: "seen" });
  expect(getSeriesFollow(db, id)?.lastCheckedAt).not.toBeNull();
});

test("a matched series Hardcover no longer has becomes unmatched and uses author search on the same run", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s } = source([member(1, "Canon One")], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(db.select().from(series).get()!.hardcoverStatus).toBe("matched");
  s.listMembers = async () => null;
  const recent: WorkCandidate = { provider: "stub", externalId: "R", title: "Canon Two", authors: ["Canon Author"],
    isbns: [], firstPublicationYear: new Date().getFullYear() };
  await runReleaseCheck(db, [authorSearch([recent])], { seriesSource: s });
  expect(db.select().from(series).where(eq(series.id, id)).get()).toMatchObject({
    hardcoverStatus: "unmatched", hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null });
  expect(db.select().from(series).get()!.hardcoverCheckedAt).not.toBeNull();
  expect(titles(db)).toEqual(["Canon Two"]);
});

test("after unlink, the series is checked by author search again", async () => {
  const db = createTestDb();
  const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s, calls } = source([member(1, "Canon One"), member(2, "Canon Two")], { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  unlinkSeries(db, id);
  const recent: WorkCandidate = { provider: "stub", externalId: "R", title: "Canon Three", authors: ["Canon Author"],
    isbns: [], firstPublicationYear: new Date().getFullYear() };
  await runReleaseCheck(db, [authorSearch([recent])], { seriesSource: s });
  expect(titles(db)).toEqual(["Canon Three", "Canon Two"]);
  expect(calls.members).toBe(1);
});

test("a work added after the match is linked on the next check and owns its book by identity", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const { s, calls } = source([member(1, "Canon One")], { "9780000000011": "HB1", "9780000000022": "HB2" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  ingestCandidate(db, { provider: "t", externalId: "late", title: "Canon Vol. 2 Deluxe", authors: ["Canon Author"],
    isbns: ["9780000000022"], seriesName: "Canon Saga" });
  s.listMembers = async () => [member(1, "Canon One"), member(2, "Canon Two")];
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(titles(db)).toEqual([]);
  expect(calls.isbn).toBe(2);
});

function load(seriesId: string) {
  return parseSeriesEntries(seriesId, JSON.parse(readFileSync(`tests/fixtures/hardcover/series-${seriesId}.json`, "utf8")))!;
}

test("the check covers every visible group (stories included) and skips hidden entries", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Storm Front", isbn: "9780000000011", pos: 1 }]);
  // 203347 is Storm Front's Hardcover id in the Dresden fixture.
  const { s } = source(visibleMembers(groupSeries("990", load("990"), "volumes")), { "9780000000011": "203347" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  const got = titles(db);
  expect(got).toContain("Fool Moon"); // positive control: main
  expect(got).toContain("The Warrior"); // stories
  expect(got).toContain("Restoration of Faith"); // stories
  expect(got).not.toContain("Tormenta"); // hidden: other edition at #1
  expect(got).not.toContain("Storm Front"); // owned
});

test("the check asks the source for the series' track mode; Issues on Locke & Key inserts nothing and does not throw", async () => {
  const entries = load("3404");
  const modes: (string | undefined)[] = [];
  const run = async (mode: "volumes" | "issues") => {
    const db = createTestDb();
    const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: null }]);
    db.update(series).set({ trackMode: mode }).where(eq(series.id, id)).run();
    const { s } = source([], { "9780000000011": "HB-unrelated" });
    s.listMembers = async (_id, opts) => {
      modes.push(opts?.mode);
      return visibleMembers(groupSeries("3404", entries, opts?.mode ?? "volumes"));
    };
    await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
    return titles(db);
  };
  // A source error would be caught, logged and fall back to author search: none may be logged.
  const spy = vi.spyOn(console, "error");
  try {
    expect(await run("issues")).toEqual([]);
    // Positive control: the same series in Volumes mode does surface its volumes.
    expect((await run("volumes")).length).toBeGreaterThan(0);
    expect(modes).toEqual(["issues", "volumes"]);
    expect(spy).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});

test("a put-back few-readers member is offered by the release check", async () => {
  const entry = (id: number, title: string, position: number, readers: number) => ({
    position, book: { id, title, releaseYear: 2001, releaseDate: null, compilation: false, usersCount: readers,
      authors: ["Canon Author"], memberships: [] },
  });
  const entries = [entry(1, "Canon One", 1, 50), entry(2, "Canon Two", 2, 50), entry(5, "Canon Early Story", 1.5, 3)];
  const run = async (putBack: boolean) => {
    const db = createTestDb();
    const id = seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
    db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 77, hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga" })
      .where(eq(series.id, id)).run();
    if (putBack) db.insert(seriesMemberShown).values({ seriesId: id, hardcoverBookId: "5", createdAt: "2026-01-01" }).run();
    const { s } = source([]);
    const src: SeriesSource = { ...s, async listMembers(sid, o = {}) { return visibleMembers(groupSeries(sid, entries, o.mode ?? "volumes", o.shown)); } };
    await runReleaseCheck(db, [authorSearch([])], { seriesSource: src });
    return titles(db);
  };
  expect(await run(true)).toEqual(["Canon Early Story", "Canon Two"]);
  expect(await run(false)).toEqual(["Canon Two"]);
});

test("a release check run publishes an Unpublished book whose Hardcover date has passed", async () => {
  const db = createTestDb();
  const [w] = db.insert(work).values({ title: "Out Now", unpublished: true }).returning().all();
  db.insert(externalId).values({ entityType: "work", entityId: w.id, provider: "hardcover", value: "555" }).run();
  const { s } = source([]);
  s.booksById = async () => new Map([["555", { releaseDate: "2020-01-02", releaseYear: 2020 }]]);
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  const [after] = db.select().from(work).where(eq(work.id, w.id)).all();
  expect(after).toMatchObject({ unpublished: false, firstPublicationYear: 2020 });
  expect(after.publishedNoticeAt).not.toBeNull();
  const runs = db.$client.prepare("SELECT status FROM job_run WHERE type = 'release_check'").all();
  expect(runs).toEqual([{ status: "done" }]);
});

test("a release check run still finishes when the Unpublished check throws", async () => {
  const db = createTestDb();
  const [w] = db.insert(work).values({ title: "Still Waiting", unpublished: true }).returning().all();
  db.insert(externalId).values({ entityType: "work", entityId: w.id, provider: "hardcover", value: "556" }).run();
  const { s } = source([]);
  s.booksById = async () => { throw new Error("Hardcover down"); };
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(db.select().from(work).where(eq(work.id, w.id)).all()[0].unpublished).toBe(true);
  expect(db.$client.prepare("SELECT status FROM job_run WHERE type = 'release_check'").all()).toEqual([{ status: "done" }]);
});

test("a release check run logs an error from the Unpublished check and still finishes", async () => {
  const db = createTestDb();
  const [w] = db.insert(work).values({ title: "Boom", unpublished: true }).returning().all();
  db.insert(externalId).values({ entityType: "work", entityId: w.id, provider: "hardcover", value: "557" }).run();
  const { s } = source([]);
  Object.defineProperty(s, "booksById", { get() { throw new Error("db boom"); } });
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
    expect(spy).toHaveBeenCalledWith("unpublished check failed:", expect.objectContaining({ message: "db boom" }));
    expect(spy.mock.calls[0][1]).toBeInstanceOf(Error);
    expect(db.$client.prepare("SELECT status FROM job_run WHERE type = 'release_check'").all()).toEqual([{ status: "done" }]);
  } finally {
    spy.mockRestore();
  }
});

/** A date about a month ahead of the real clock, never January 1 (a placeholder). */
function soonDate(): string {
  const d = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  return d.endsWith("-01-01") ? new Date(Date.now() + 31 * 86_400_000).toISOString().slice(0, 10) : d;
}

test("adding a release dated ahead as want to read keeps its date and marks it Unpublished; as read it does not", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }]);
  const releaseDate = soonDate();
  const dueYear = Number(releaseDate.slice(0, 4));
  const { s } = source(
    [member(1, "Canon One"), { ...member(2, "Canon Two", dueYear), releaseDate }, { ...member(3, "Canon Three", dueYear), releaseDate }],
    { "9780000000011": "HB1" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  const rel = (title: string) => db.select().from(release).where(eq(release.title, title)).get()!.id;
  const wanted = addReleaseToLibrary(db, rel("Canon Two"), { status: "want_to_read", linkSeries: true });
  const read = addReleaseToLibrary(db, rel("Canon Three"), { status: "read", linkSeries: true });
  const get = (id: number) => db.select().from(work).where(eq(work.id, id)).get()!;
  expect(get(wanted)).toMatchObject({ releaseDate, unpublished: true });
  expect(get(read)).toMatchObject({ releaseDate: null, unpublished: false });
});

test("a routine check copies a date still to come onto a want-to-read book it owns, not onto a read one", async () => {
  const db = createTestDb();
  seed(db, [{ title: "Canon One", isbn: "9780000000011", pos: 1 }, { title: "Canon Two", isbn: "9780000000028", pos: 2 }]);
  const get = (title: string) => db.select().from(work).where(eq(work.title, title)).get()!;
  upsertLibraryEntry(db, get("Canon Two").id, { status: "want_to_read" });
  const releaseDate = soonDate();
  const { s } = source([{ ...member(1, "Canon One"), releaseDate }, { ...member(2, "Canon Two"), releaseDate }],
    { "9780000000011": "HB1", "9780000000028": "HB2" });
  await runReleaseCheck(db, [authorSearch([])], { seriesSource: s });
  expect(get("Canon Two")).toMatchObject({ releaseDate, unpublished: true });
  expect(get("Canon One")).toMatchObject({ releaseDate: null, unpublished: false });
});
