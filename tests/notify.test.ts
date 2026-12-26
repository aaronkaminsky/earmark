import { desc, eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, externalId, follow, jobRun, libraryEntry, release, series, work, workCreator } from "../app/db/schema";
import { dueAlerts, lastWeeklyMark, runNotify, weeklyDue, weeklySummary } from "../app/lib/notify.server";
import type { Push } from "../app/lib/ntfy.server";
import { checkUnpublished } from "../app/lib/unpublished.server";
import type { MetadataProvider, SeriesSource } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;
/** Sunday January 3, 2027, 09:00 local. */
const SUNDAY = new Date(2027, 0, 3, 9);
const at = (day: number, hour = 9) => new Date(2027, 0, day, hour);
const mark = (d: Date, lastReleaseId = 0) => ({ at: d.toISOString(), lastReleaseId });
const localDay = (d: Date) => d.toLocaleDateString("en-CA");
const daysBefore = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - n, 12);

test("a summary is due once per week, from Sunday, and catches up after a missed one", () => {
  expect(weeklyDue(null, SUNDAY)).toBe(true);
  expect(weeklyDue(mark(SUNDAY), at(9))).toBe(false);
  expect(weeklyDue(mark(SUNDAY), at(10))).toBe(true);
  expect(weeklyDue(mark(SUNDAY), at(11))).toBe(true);
  expect(weeklyDue(mark(at(11)), at(12))).toBe(false);
});

let n = 0;
function followed(db: Db, name = `Saga ${++n}`): number {
  const s = db.insert(series).values({ name }).returning().get();
  return db.insert(follow).values({ targetType: "series", targetId: s.id, lastCheckedAt: new Date().toISOString() }).returning().get().id;
}
function find(db: Db, followId: number, title: string, o: Partial<typeof release.$inferInsert> = {}): number {
  return db.insert(release).values({
    followId, title, provider: "p", providerRef: title, matchKey: title, language: "en", publicationDate: "2027", ...o,
  }).returning().get().id;
}

test("the summary lists only new, English, routine finds since the last one", () => {
  const db = createTestDb();
  const f = followed(db, "Canon Saga");
  const old = find(db, f, "Told Already");
  find(db, f, "En Français", { language: "fr" });
  find(db, f, "Backlist Book", { origin: "backlist" });
  find(db, f, "Dismissed Book", { state: "dismissed" });
  find(db, f, "Added Book", { state: "added" });
  find(db, f, "Fresh Book");
  expect(weeklySummary(db, mark(at(1), old), SUNDAY)).toEqual({
    title: "1 new book in what you follow", message: "Fresh Book · Canon Saga (2027)",
  });
});

test("a full date is spelled out, a missing one leaves no brackets, and an unknown language counts", () => {
  const db = createTestDb();
  const c = db.insert(creator).values({ name: "Ann Author" }).returning().get();
  const f = db.insert(follow).values({ targetType: "creator", targetId: c.id }).returning().get().id;
  find(db, f, "Dated", { publicationDate: "2027-05-04" });
  find(db, f, "Undated", { publicationDate: null, language: null });
  expect(weeklySummary(db, mark(at(1)), SUNDAY)).toEqual({
    title: "2 new books in what you follow", message: "Dated · Ann Author (May 4, 2027)\nUndated · Ann Author",
  });
});

test("a book found through two follows is one book", () => {
  const db = createTestDb();
  const [a, b] = [followed(db, "First"), followed(db, "Second")];
  find(db, a, "Shared", { matchKey: "shared|x" });
  find(db, b, "Shared", { matchKey: "shared|x" });
  expect(weeklySummary(db, mark(at(1)), SUNDAY)).toEqual({ title: "1 new book in what you follow", message: "Shared · First (2027)" });
});

test("a book already announced or dismissed is not new again when another follow finds it later", () => {
  const db = createTestDb();
  const [a, b] = [followed(db, "First"), followed(db, "Second")];
  find(db, a, "Announced", { matchKey: "announced|x" });
  find(db, a, "Only In French", { matchKey: "translated|x", language: "fr" });
  const last = find(db, a, "Backlist Row", { matchKey: "backlist|x", origin: "backlist" });
  find(db, a, "Turned Down", { matchKey: "down|x", state: "dismissed" });
  for (const [title, matchKey] of [["Announced", "announced|x"], ["Turned Down", "down|x"], ["In English", "translated|x"], ["Backlist Row", "backlist|x"]]) {
    find(db, b, title, { matchKey });
  }
  // The French and backlist rows were never announced, so their books still count.
  expect(weeklySummary(db, mark(at(1), last), SUNDAY)).toEqual({
    title: "2 new books in what you follow", message: "In English · Second (2027)\nBacklist Row · Second (2027)",
  });
});

test("a long summary names ten books and counts the rest", () => {
  const db = createTestDb();
  const f = followed(db, "Saga");
  for (let i = 1; i <= 12; i++) find(db, f, `Book ${i}`);
  const p = weeklySummary(db, mark(at(1)), SUNDAY)!;
  const lines = p.message.split("\n");
  expect(p.title).toBe("12 new books in what you follow");
  expect(lines).toHaveLength(11);
  expect(lines[9]).toBe("Book 10 · Saga (2027)");
  expect(lines[10]).toBe("and 2 more in Releases");
});

function owned(db: Db, title: string, o: Partial<typeof work.$inferInsert> = {}, status: "want_to_read" | "read" | null = "want_to_read"): number {
  const id = db.insert(work).values({ title, ...o }).returning().get().id;
  const c = db.insert(creator).values({ name: `${title} Author` }).returning().get();
  db.insert(workCreator).values({ workId: id, creatorId: c.id }).run();
  if (status) db.insert(libraryEntry).values({ workId: id, status }).run();
  return id;
}

test("the year's first summary asks about books expected this year with no date", () => {
  const db = createTestDb();
  owned(db, "Undated", { unpublished: true, firstPublicationYear: 2027 });
  owned(db, "Dated", { unpublished: true, firstPublicationYear: 2027, releaseDate: "2027-05-04" });
  owned(db, "Later", { unpublished: true, firstPublicationYear: 2028 });
  owned(db, "Read Early", { unpublished: true, firstPublicationYear: 2027 }, "read");
  const expected = { title: "Books expected this year", message: "Expected in 2027, no release date yet: Undated" };
  expect(weeklySummary(db, null, SUNDAY)).toEqual(expected);
  expect(weeklySummary(db, mark(new Date(2026, 11, 27, 9)), SUNDAY)).toEqual(expected);
  expect(weeklySummary(db, mark(at(1)), SUNDAY)).toBeNull();

  find(db, followed(db, "Saga"), "Fresh");
  expect(weeklySummary(db, null, SUNDAY)).toEqual({
    title: "1 new book in what you follow", message: `Fresh · Saga (2027)\n${expected.message}`,
  });
});

const out = (d: Date) => ({ releaseDate: localDay(d), publishedNoticeAt: d.toISOString() });

test("a want-to-read book alerts on its day, and up to 14 days late", () => {
  const db = createTestDb();
  owned(db, "Today", out(SUNDAY));
  owned(db, "Yesterday", out(daysBefore(SUNDAY, 1)));
  owned(db, "Fortnight", out(daysBefore(SUNDAY, 14)));
  owned(db, "Too Old", out(daysBefore(SUNDAY, 15)));
  owned(db, "Tomorrow", out(daysBefore(SUNDAY, -1)));
  expect(dueAlerts(db, SUNDAY).map((a) => a.push)).toEqual([
    { title: "Out now", message: "Fortnight · Fortnight Author" },
    { title: "Out now", message: "Yesterday · Yesterday Author" },
    { title: "Out today", message: "Today · Today Author" },
  ]);
});

test("no alert for a book read, removed, still waiting, already seen or already announced", () => {
  const db = createTestDb();
  const good = owned(db, "Good", out(SUNDAY));
  owned(db, "Read", out(SUNDAY), "read");
  owned(db, "Removed", out(SUNDAY), null);
  owned(db, "Waiting", { ...out(SUNDAY), unpublished: true });
  owned(db, "Seen", { ...out(SUNDAY), publishedNoticeAt: null });
  owned(db, "Announced", { ...out(SUNDAY), releaseAlertedAt: "2027-01-03T00:00:00Z" });
  expect(dueAlerts(db, SUNDAY).map((a) => a.workId)).toEqual([good]);
});

// ---- The run. Real clock, since runReleaseCheck reads it; a mark made now means no summary is due.

const CONFIG = { server: "https://ntfy.example", topic: "secret-topic" };

function harness(db: Db, o: { fail?: (p: Push) => boolean; online?: boolean; source?: SeriesSource | null; config?: typeof CONFIG | null } = {}) {
  const sent: Push[] = [];
  const searches: string[] = [];
  const ctl = { fail: o.fail ?? (() => false) };
  const provider: MetadataProvider = {
    name: "stub", async searchWorks({ author }) { searches.push(author ?? ""); return []; }, async lookupByIsbn() { return null; },
  };
  const run = () => runNotify({
    db, providers: [provider], seriesSource: o.source ?? null, config: o.config === undefined ? CONFIG : o.config, now: new Date(),
    send: async (_c, p) => { if (ctl.fail(p)) throw new Error("ntfy answered 500"); sent.push(p); },
    wait: async () => o.online ?? true,
  });
  return { sent, searches, run, ctl };
}
const lastRow = (db: Db) => {
  const r = db.select().from(jobRun).where(eq(jobRun.type, "notify")).orderBy(desc(jobRun.id)).limit(1).get()!;
  return { status: r.status, finished: r.finishedAt != null, ...JSON.parse(r.summary!) };
};
const marked = (db: Db) => db.insert(jobRun).values({ type: "notify", status: "done", finishedAt: new Date().toISOString(),
  summary: JSON.stringify({ weekly: mark(new Date()) }) }).run();
const checks = (db: Db) => db.select().from(jobRun).where(eq(jobRun.type, "release_check")).all();
const alertedAt = (db: Db, id: number) => db.select().from(work).where(eq(work.id, id)).get()!.releaseAlertedAt;

test("a failed alert is sent by the next run, and only once", async () => {
  const db = createTestDb();
  marked(db);
  const id = owned(db, "Good", out(new Date()));
  const h = harness(db, { fail: () => true });
  expect((await h.run()).ok).toBe(false);
  expect(alertedAt(db, id)).toBeNull();
  expect(lastRow(db)).toMatchObject({ status: "failed", finished: true, alerts: 0, error: "ntfy answered 500" });
  h.ctl.fail = () => false;
  expect((await h.run()).ok).toBe(true);
  expect(h.sent.map((p) => p.message)).toEqual(["Good · Good Author"]);
  expect(lastRow(db)).toMatchObject({ status: "done", alerts: 1 });
  await h.run();
  expect(h.sent).toHaveLength(1);
});

test("a failed summary is retried, and a sent one is not repeated", async () => {
  const db = createTestDb();
  const id = find(db, followed(db, "Saga"), "Fresh");
  const h = harness(db, { fail: () => true });
  await h.run();
  expect(lastRow(db)).toMatchObject({ status: "failed", weekly: null });
  h.ctl.fail = () => false;
  expect((await h.run()).line).toContain("weekly=sent");
  expect(lastRow(db).weekly.lastReleaseId).toBe(id);
  expect((await h.run()).line).toContain("weekly=no");
  expect(h.sent.map((p) => p.message)).toEqual(["Fresh · Saga (2027)"]);
});

test("one failed alert stops neither the next alert nor the summary, whose mark survives the failed run", async () => {
  const db = createTestDb();
  owned(db, "Bad", out(new Date()));
  owned(db, "Good", out(new Date()));
  find(db, followed(db, "Saga"), "Fresh");
  const h = harness(db, { fail: (p) => p.message.startsWith("Bad") });
  expect((await h.run()).ok).toBe(false);
  expect(h.sent.map((p) => p.message)).toEqual(["Good · Good Author", "Fresh · Saga (2027)"]);
  expect(lastWeeklyMark(db)).not.toBeNull();
});

test("with nothing to say on a summary day nothing is sent, and the week is done", async () => {
  const db = createTestDb();
  const h = harness(db);
  expect((await h.run()).line).toContain("weekly=empty");
  expect(h.sent).toEqual([]);
  expect(lastWeeklyMark(db)).toMatchObject({ lastReleaseId: 0 });
});

test("a book the app itself published first still alerts", async () => {
  const db = createTestDb();
  marked(db);
  owned(db, "Good", { unpublished: true, releaseDate: new Date().toISOString().slice(0, 10) });
  await checkUnpublished(db, null);
  const h = harness(db);
  await h.run();
  // UTC and local days can differ, so the wording may be either.
  expect(h.sent.map((p) => p.message)).toEqual(localDay(new Date()) >= new Date().toISOString().slice(0, 10) ? ["Good · Good Author"] : []);
});

function staleFollow(db: Db, days: number) {
  const s = db.insert(series).values({ name: "Stale Saga" }).returning().get();
  const w = owned(db, "Stale One", {}, "read");
  db.$client.prepare("INSERT INTO series_work (series_id, work_id, position) VALUES (?, ?, 1)").run(s.id, w);
  db.insert(follow).values({ targetType: "series", targetId: s.id, lastCheckedAt: new Date(Date.now() - days * 86_400_000).toISOString() }).run();
}

test("without a network nothing is checked, sent or marked, and the run says so", async () => {
  const db = createTestDb();
  staleFollow(db, 30);
  const id = owned(db, "Good", out(new Date()));
  const h = harness(db, { online: false });
  expect((await h.run()).line).toContain("notify FAILED No network");
  expect([h.sent, h.searches, alertedAt(db, id), lastWeeklyMark(db)]).toEqual([[], [], null, null]);
  expect(lastRow(db)).toMatchObject({ status: "failed", error: "No network" });
});

test("with every follow fresh no release check is recorded, but unpublished books are still checked", async () => {
  const db = createTestDb();
  marked(db);
  followed(db);
  const id = owned(db, "Due", { unpublished: true, firstPublicationYear: 2020 });
  await harness(db).run();
  expect(checks(db)).toEqual([]);
  expect(db.select().from(work).where(eq(work.id, id)).get()!.unpublished).toBe(false);
});

test("a follow checked two days ago is checked again on a summary day only", async () => {
  const quiet = createTestDb();
  marked(quiet);
  staleFollow(quiet, 2);
  const h1 = harness(quiet);
  await h1.run();
  expect(h1.searches).toEqual([]);

  const weekly = createTestDb();
  staleFollow(weekly, 2);
  const h2 = harness(weekly);
  await h2.run();
  expect(h2.searches).toEqual(["Stale One Author"]);
});

test("a check already running is left alone and messages still go out", async () => {
  const db = createTestDb();
  staleFollow(db, 30);
  db.insert(jobRun).values({ type: "release_check" }).run();
  owned(db, "Good", out(new Date()));
  const h = harness(db);
  expect((await h.run()).ok).toBe(true);
  expect(checks(db)).toHaveLength(1);
  expect(h.searches).toEqual([]);
  expect(h.sent.map((p) => p.message)).toContain("Good · Good Author");
});

test("a check that breaks fails the run but not the messages", async () => {
  const db = createTestDb();
  staleFollow(db, 30);
  owned(db, "Good", out(new Date()));
  // The check records its progress in job_run; refusing that update makes the whole check throw.
  db.$client.exec("CREATE TRIGGER broken BEFORE UPDATE ON job_run BEGIN SELECT RAISE(ABORT, 'disk trouble'); END");
  const h = harness(db);
  const r = await h.run();
  expect(r.ok).toBe(false);
  expect(r.line).toContain("disk trouble");
  expect(h.sent.map((p) => p.message)).toContain("Good · Good Author");
});

test("without a topic the checks run and nothing is sent or marked", async () => {
  const db = createTestDb();
  staleFollow(db, 30);
  const id = owned(db, "Good", out(new Date()));
  const h = harness(db, { config: null });
  expect((await h.run()).ok).toBe(true);
  expect(h.searches).toEqual(["Stale One Author"]);
  expect([h.sent, alertedAt(db, id), lastWeeklyMark(db)]).toEqual([[], null, null]);
});

test("the real sender's failure leaves the topic out of the log line and the record", async () => {
  const db = createTestDb();
  owned(db, "Good", out(new Date()));
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("secret-topic", { status: 403 }));
  try {
    const r = await runNotify({ db, providers: [], seriesSource: null, config: CONFIG, now: new Date(), wait: async () => true });
    expect(r.ok).toBe(false);
    expect(r.line).toContain("ntfy answered 403");
    expect(r.line + JSON.stringify(lastRow(db))).not.toContain("secret-topic");
  } finally {
    spy.mockRestore();
  }
});

test("the daily run looks up book details last, and a failure there is not a failed run", async () => {
  const db = createTestDb();
  const w = db.insert(work).values({ title: "Plain" }).returning().get();
  db.insert(externalId).values({ entityType: "work", entityId: w.id, provider: "hardcover", value: "11" }).run();
  const source: SeriesSource = {
    name: "hardcover", async booksByIsbn() { return new Map(); }, async listMembers() { return []; }, async findSeries() { return null; },
    async detailsById() { throw new Error("details down"); }, async detailsByIsbn() { return new Map(); },
  };
  const r = await harness(db, { source }).run();
  expect(r.ok).toBe(true);
  expect(r.line).toContain("details=failed (details down)");
  const good = await harness(db, { source: { ...source, async detailsById() { return new Map(); } } }).run();
  expect(good.line).toContain("details=1");
});

test("with a film among them, what is expected this year isn't called books", () => {
  const db = createTestDb();
  const add = (title: string, mediaType: "book" | "movie") => {
    const id = db.insert(work).values({ title, mediaType, unpublished: true, firstPublicationYear: 2027 }).returning().get().id;
    db.insert(libraryEntry).values({ workId: id, status: "want_to_read" }).run();
  };
  add("Salt Roads", "book");
  add("Night Ferry", "movie");
  expect(weeklySummary(db, null, new Date(2027, 0, 5))).toEqual({ title: "Expected this year", message: "Expected in 2027, no release date yet: Night Ferry, Salt Roads" });
});
