import { eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { edition, externalId, pairingRejection, work } from "../app/db/schema";
import { dueForDetails, fillDailyDetails, fillDetails, isDetailsFillRunning, maybeStartDetailsFill } from "../app/lib/book-details.server";
import { ingestCandidate, mergeWorks } from "../app/lib/catalog.server";
import type { MetadataProvider, SeriesSource, SourceDetails } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;
const NOW = new Date("2026-12-22T12:00:00Z");
const plot = (who: string) => `${who} sets out to find the truth of the matter, and is not ready for what it costs.`;
const hc = (bookId: string, over: Partial<SourceDetails> = {}): SourceDetails =>
  ({ bookId, description: null, headline: null, pages: null, tags: [], rating: null, ratingsCount: 0, ...over });

function sources(o: {
  byId?: Record<string, SourceDetails>; byIsbn?: Record<string, SourceDetails>; hcFails?: boolean;
  ol?: Record<string, { description: string | null; subjects: string[] }>; olFails?: boolean; during?: () => void;
}) {
  const asked = { ids: [] as string[], isbns: [] as string[], ol: [] as string[] };
  const pick = (from: Record<string, SourceDetails> = {}, keys: string[]) => {
    if (o.hcFails) throw new Error("hardcover down");
    o.during?.();
    return new Map(keys.filter((k) => from[k]).map((k) => [k, from[k]]));
  };
  const seriesSource: SeriesSource = {
    name: "hardcover", async booksByIsbn() { return new Map(); }, async listMembers() { return []; }, async findSeries() { return null; },
    async detailsById(ids) { asked.ids.push(...ids); return pick(o.byId, ids); },
    async detailsByIsbn(isbns) { asked.isbns.push(...isbns); return pick(o.byIsbn, isbns); },
  };
  const ol: MetadataProvider = {
    name: "openlibrary", async searchWorks() { throw new Error("no title search"); }, async lookupByIsbn() { return null; },
    async detailsById(id) { asked.ol.push(id); if (o.olFails) throw new Error("open library down"); return o.ol?.[id] ?? null; },
  };
  return { asked, sources: { providers: [ol], seriesSource } };
}
let n = 0;
function book(db: Db, o: { isbn?: string; hardcover?: string } = {}) {
  const key = `/works/OL${++n}W`;
  const id = ingestCandidate(db, { provider: "openlibrary", externalId: key, title: `Book ${n}`, authors: ["A"], isbns: o.isbn ? [o.isbn] : [] }).workId;
  if (o.hardcover) db.insert(externalId).values({ entityType: "work", entityId: id, provider: "hardcover", value: o.hardcover }).run();
  return { id, key };
}
const row = (db: Db, id: number) => db.select().from(work).where(eq(work.id, id)).get()!;
const set = (db: Db, id: number, v: Partial<typeof work.$inferInsert>) => Object.keys(v).length && db.update(work).set(v).where(eq(work.id, id)).run();
const run = (db: Db, s: ReturnType<typeof sources>, over: { dryRun?: boolean } = {}) =>
  fillDetails(db, s.sources, dueForDetails(db, { now: NOW }), { now: NOW, ...over });

test("Hardcover answers by linked id, else by ISBN, and Open Library is left alone when nothing is missing", async () => {
  const db = createTestDb();
  const a = book(db, { hardcover: "11", isbn: "9780451457813" });
  const b = book(db, { isbn: "9780451458124" });
  const s = sources({
    byId: { 11: hc("11", { description: plot("Ann"), headline: " One  line. ", pages: 320, tags: ["Fantasy", "Fiction"], rating: 4.1, ratingsCount: 50 }) },
    byIsbn: { "9780451458124": hc("12", { description: plot("Bo"), tags: ["War"] }) },
  });
  const r = await run(db, s);
  expect(row(db, a.id)).toMatchObject({ description: plot("Ann"), descriptionSource: "hardcover", headline: "One line.", pageCount: 320,
    subjects: '["Fantasy"]', averageRating: 4.1, ratingsCount: 50, detailsCheckedAt: NOW.toISOString() });
  expect(row(db, b.id)).toMatchObject({ description: plot("Bo"), subjects: '["War"]' });
  expect(s.asked).toEqual({ ids: ["11"], isbns: ["9780451458124"], ol: [] });
  expect(r).toMatchObject({ looked: 2, plots: { hardcover: 2, openlibrary: 0 }, tags: 2, pages: 1, ratings: 1, failed: [] });
  // The lookup by ISBN makes no link.
  expect(db.select().from(externalId).where(eq(externalId.provider, "hardcover")).all()).toHaveLength(1);
});

test("Open Library fills only what Hardcover lacks, and unusable text leaves a gap", async () => {
  const db = createTestDb();
  const a = book(db, { hardcover: "11" });
  const b = book(db);
  const r = await run(db, sources({
    byId: { 11: hc("11", { description: "141 p. : 26 cm", tags: ["Fantasy"] }) },
    ol: { [a.key]: { description: plot("Ann"), subjects: ["Dragons"] }, [b.key]: { description: "1 volume", subjects: ["Dragons"] } },
  }));
  expect(row(db, a.id)).toMatchObject({ description: plot("Ann"), descriptionSource: "openlibrary", subjects: '["Fantasy"]' });
  expect(row(db, b.id)).toMatchObject({ description: null, descriptionSource: null, subjects: '["Dragons"]', detailsCheckedAt: NOW.toISOString() });
  expect(r.plots).toEqual({ hardcover: 0, openlibrary: 1 });
});

test("a rejected pairing is not used", async () => {
  const db = createTestDb();
  const a = book(db, { isbn: "9780451457813" });
  db.insert(pairingRejection).values({ workId: a.id, hardcoverBookId: "11" }).run();
  await run(db, sources({ byIsbn: { "9780451457813": hc("11", { description: plot("Wrong"), pages: 9 }) } }));
  expect(row(db, a.id)).toMatchObject({ description: null, pageCount: null });
});

test("the user's own plot stays, even one saved while the lookup runs", async () => {
  const db = createTestDb();
  const [a, b] = [book(db, { hardcover: "11" }), book(db, { hardcover: "12" })];
  set(db, a.id, { description: "Mine.", descriptionSource: "user" });
  await run(db, sources({
    byId: { 11: hc("11", { description: plot("Ann"), pages: 100 }), 12: hc("12", { description: plot("Bo"), pages: 200 }) },
    during: () => set(db, b.id, { description: "Typed just now.", descriptionSource: "user" }),
  }));
  expect(row(db, a.id)).toMatchObject({ description: "Mine.", descriptionSource: "user", pageCount: 100 });
  expect(row(db, b.id)).toMatchObject({ description: "Typed just now.", descriptionSource: "user", pageCount: 200 });
});

test("a source that is down leaves the book to be tried again, keeping what the other gave", async () => {
  const db = createTestDb();
  const a = book(db, { hardcover: "11" });
  const down = await run(db, sources({ hcFails: true, ol: { [a.key]: { description: plot("Ann"), subjects: [] } } }));
  expect(down).toMatchObject({ looked: 0, failed: ["hardcover down"] });
  expect(row(db, a.id)).toMatchObject({ description: null, detailsCheckedAt: null });

  const half = await run(db, sources({ byId: { 11: hc("11", { pages: 320 }) }, olFails: true }));
  expect(half).toMatchObject({ looked: 0, failed: ["open library down"] });
  expect(row(db, a.id)).toMatchObject({ pageCount: 320, detailsCheckedAt: null });
  expect(dueForDetails(db, { now: NOW }).map((d) => d.id)).toEqual([a.id]);
});

test("Open Library being down stops at the first book instead of failing on each", async () => {
  const db = createTestDb();
  for (let i = 0; i < 3; i++) book(db);
  const s = sources({ olFails: true });
  expect((await run(db, s)).failed).toEqual(["open library down"]);
  expect(s.asked.ol).toHaveLength(1);
});

test("a dry run reports the same and changes no book", async () => {
  const db = createTestDb();
  const a = book(db, { hardcover: "11" });
  const before = row(db, a.id);
  const r = await run(db, sources({ byId: { 11: hc("11", { description: plot("Ann") }) } }), { dryRun: true });
  expect(r).toMatchObject({ looked: 1, plots: { hardcover: 1, openlibrary: 0 }, samples: [{ title: before.title, plot: plot("Ann"), source: "hardcover" }] });
  expect(row(db, a.id)).toEqual(before);
});

test("due: never looked up first, then a missing plot after 30 days; never a film, or a book with nothing to look it up by", () => {
  const db = createTestDb();
  const [old, recent, done, fresh, film] = [book(db), book(db), book(db), book(db), book(db)];
  set(db, old.id, { detailsCheckedAt: "2026-11-20T00:00:00.000Z" });
  set(db, recent.id, { detailsCheckedAt: "2026-12-01T00:00:00.000Z" });
  set(db, done.id, { detailsCheckedAt: "2026-01-01T00:00:00.000Z", description: "x" });
  set(db, film.id, { mediaType: "movie" });
  db.insert(work).values({ title: "By hand" }).run();
  const ids = (o: object) => dueForDetails(db, { now: NOW, ...o }).map((d) => d.id);
  expect(ids({})).toEqual([fresh.id, old.id]);
  expect(ids({ limit: 1 })).toEqual([fresh.id]);
  expect(ids({ retryAll: true })).toEqual([fresh.id, old.id, recent.id]);
});

test("merging keeps a plot the user wrote on either book, then the kept book's, and fills gaps", () => {
  const db = createTestDb();
  const merged = (kept: object, dropped: object) => {
    const [k, d] = [book(db), book(db)];
    set(db, k.id, kept);
    set(db, d.id, dropped);
    mergeWorks(db, k.id, d.id);
    return row(db, k.id);
  };
  const auto = { description: "Auto", descriptionSource: "hardcover" as const };
  const mine = { description: "Mine", descriptionSource: "user" as const };
  expect(merged(auto, mine)).toMatchObject(mine);
  expect(merged(mine, { ...mine, description: "Other" })).toMatchObject(mine);
  expect(merged({ ...auto, pageCount: 1 }, { ...auto, description: "Other", pageCount: 2, headline: "H", subjects: '["War"]', averageRating: 4, ratingsCount: 30 }))
    .toMatchObject({ ...auto, pageCount: 1, headline: "H", subjects: '["War"]', averageRating: 4, ratingsCount: 30 });
  expect(merged({}, auto)).toMatchObject(auto);
});

test("the background run looks up new books once, and rests ten minutes after a failure", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    vi.setSystemTime(NOW);
    const db = createTestDb();
    expect(maybeStartDetailsFill(db, sources({}).sources)).toBe(false);
    const a = book(db, { hardcover: "11" });
    const good = sources({ byId: { 11: hc("11", { description: plot("Ann") }) } });
    expect(maybeStartDetailsFill(db, good.sources)).toBe(true);
    expect(isDetailsFillRunning()).toBe(true);
    expect(maybeStartDetailsFill(db, good.sources)).toBe(false);
    await vi.waitFor(() => expect(isDetailsFillRunning()).toBe(false));
    expect(row(db, a.id).description).toBe(plot("Ann"));
    expect(maybeStartDetailsFill(db, good.sources)).toBe(false);

    book(db, { hardcover: "12" });
    expect(maybeStartDetailsFill(db, sources({ hcFails: true }).sources)).toBe(true);
    await vi.waitFor(() => expect(isDetailsFillRunning()).toBe(false));
    vi.setSystemTime(NOW.getTime() + 9 * 60_000);
    expect(maybeStartDetailsFill(db, good.sources)).toBe(false);
    vi.setSystemTime(NOW.getTime() + 11 * 60_000);
    expect(maybeStartDetailsFill(db, good.sources)).toBe(true);
    await vi.waitFor(() => expect(isDetailsFillRunning()).toBe(false));
  } finally {
    vi.useRealTimers();
    quiet.mockRestore();
  }
});

test("automatic runs wait while a whole library still needs its first run", async () => {
  const db = createTestDb();
  for (let i = 0; i < 101; i++) book(db);
  const s = sources({});
  expect(maybeStartDetailsFill(db, s.sources)).toBe(false);
  expect(await fillDailyDetails(db, s.sources, NOW)).toBe("waiting for npm run fill-details");
  set(db, dueForDetails(db, { now: NOW })[0].id, { detailsCheckedAt: NOW.toISOString() });
  expect(await fillDailyDetails(db, s.sources, NOW)).toBe("50");
  expect(s.asked.ol).toHaveLength(50);
  expect(await fillDailyDetails(db, sources({ olFails: true }).sources, NOW)).toBe("failed (open library down)");
});

test("a lookup leaves the user's own tagline, tags and pages alone, even ones saved while it runs", async () => {
  const db = createTestDb();
  const a = book(db, { hardcover: "11" });
  const b = book(db, { hardcover: "12" });
  set(db, a.id, { headline: "Mine", headlineOwn: true, subjects: '["Mine"]', subjectsOwn: true });
  const found = { headline: "Theirs", pages: 300, tags: ["Horror"], rating: 4, ratingsCount: 12 };
  await run(db, sources({
    byId: { 11: hc("11", found), 12: hc("12", found) },
    during: () => set(db, b.id, { pageCount: 7, pageCountOwn: true }),
  }));
  expect(row(db, a.id)).toMatchObject({ headline: "Mine", subjects: '["Mine"]', pageCount: 300, averageRating: 4 });
  expect(row(db, b.id)).toMatchObject({ headline: "Theirs", subjects: '["Horror"]', pageCount: 7 });
});

test("a match dropped, or an ISBN changed, while the lookup runs saves nothing and leaves the book due", async () => {
  const db = createTestDb();
  const dropped = book(db, { hardcover: "11" });
  const refused = book(db, { isbn: "9780451457813" });
  const changed = book(db, { isbn: "9780451458124" });
  const found = { headline: "Theirs", description: plot("Someone") };
  const s = sources({
    byId: { 11: hc("11", found) }, byIsbn: { "9780451457813": hc("12", found), "9780451458124": hc("13", found) },
    during: () => {
      db.delete(externalId).where(eq(externalId.value, "11")).run();
      db.insert(pairingRejection).values({ workId: refused.id, hardcoverBookId: "12" }).onConflictDoNothing().run();
      db.update(edition).set({ isbn13: "9780451458445" }).where(eq(edition.workId, changed.id)).run();
    },
  });
  await run(db, s);
  for (const { id } of [dropped, refused, changed]) expect(row(db, id)).toMatchObject({ headline: null, description: null });
  for (const { id } of [dropped, changed]) expect(row(db, id).detailsCheckedAt).toBeNull();
});

test("a looked-up cover fills only an empty Hardcover cover", async () => {
  const db = createTestDb();
  const a = book(db, { hardcover: "11" });
  const b = book(db, { hardcover: "12" });
  set(db, b.id, { hardcoverCoverUrl: "https://x/old.jpg" });
  await run(db, sources({ byId: { 11: hc("11", { coverUrl: "https://x/11.jpg" }), 12: hc("12", { coverUrl: "https://x/12.jpg" }) } }));
  expect([row(db, a.id).hardcoverCoverUrl, row(db, b.id).hardcoverCoverUrl]).toEqual(["https://x/11.jpg", "https://x/old.jpg"]);
});

test("a merge keeps either book's own tagline, tags and pages over found ones", () => {
  const db = createTestDb();
  const [kept, dropped] = [book(db).id, book(db).id];
  set(db, kept, { headline: "Found", subjects: '["Found"]', pageCount: 5, pageCountOwn: true });
  set(db, dropped, { headline: "Mine", headlineOwn: true, subjects: '["Mine"]', subjectsOwn: true, pageCount: 6, pageCountOwn: true });
  mergeWorks(db, kept, dropped);
  expect(row(db, kept)).toMatchObject({ headline: "Mine", headlineOwn: true, subjects: '["Mine"]', subjectsOwn: true, pageCount: 5, pageCountOwn: true });
});
