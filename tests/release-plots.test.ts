import { eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, follow, release, series, work } from "../app/db/schema";
import { dueReleases, fillReleasePlots, isReleasePlotsRunning, maybeStartReleasePlots } from "../app/lib/release-plots.server";
import { addReleaseToLibrary, creatorCandidates, listInboxCandidates } from "../app/lib/releases.server";
import type { MetadataProvider, SeriesSource, SourceDetails, WorkCandidate } from "../app/providers/types";

type Db = ReturnType<typeof createTestDb>;
const NOW = new Date("2026-12-23T12:00:00Z");
const plot = (who: string) => `${who} sets out to find the truth of the matter, and is not ready for what it costs.`;
const hc = (over: Partial<SourceDetails>): SourceDetails =>
  ({ bookId: "1", description: null, headline: null, pages: null, tags: [], rating: null, ratingsCount: 0, ...over });

function sources(o: {
  byId?: Record<string, SourceDetails>; byIsbn?: Record<string, SourceDetails>; hcFails?: boolean;
  ol?: Record<string, { description: string | null; subjects: string[] }>; olFails?: boolean;
} = {}) {
  const asked = { ids: [] as string[], isbns: [] as string[], ol: [] as string[] };
  const pick = (from: Record<string, SourceDetails> = {}, keys: string[]) => {
    if (o.hcFails) throw new Error("hardcover down");
    return new Map(keys.filter((k) => from[k]).map((k) => [k, from[k]]));
  };
  const seriesSource: SeriesSource = {
    name: "hardcover", async booksByIsbn() { return new Map(); }, async listMembers() { return []; }, async findSeries() { return null; },
    async detailsById(ids) { asked.ids.push(...ids); return pick(o.byId, ids); },
    async detailsByIsbn(isbns) { asked.isbns.push(...isbns); return pick(o.byIsbn, isbns); },
  };
  const ol: MetadataProvider = {
    name: "openlibrary", async searchWorks() { return []; }, async lookupByIsbn() { return null; },
    async detailsById(id) { asked.ol.push(id); if (o.olFails) throw new Error("open library down"); return o.ol?.[id] ?? null; },
  };
  return { asked, sources: { providers: [ol], seriesSource } };
}

let n = 0;
function creatorFollow(db: Db) {
  const c = db.insert(creator).values({ name: `Author ${++n}` }).returning().get();
  return { creatorId: c.id, followId: db.insert(follow).values({ targetType: "creator", targetId: c.id }).returning().get().id };
}
function add(db: Db, followId: number, c: Partial<WorkCandidate> = {}, over: Partial<typeof release.$inferInsert> = {}) {
  const cand: WorkCandidate = { provider: "openlibrary", externalId: `/works/OL${++n}W`, title: `Book ${n}`, authors: ["A"], isbns: [], ...c };
  const id = db.insert(release).values({ followId, title: cand.title, provider: cand.provider, providerRef: cand.externalId, matchKey: `k${n}`,
    origin: "backlist", state: "seen", rawData: JSON.stringify(cand), ...over }).returning().get().id;
  return { id, ref: cand.externalId };
}
const row = (db: Db, id: number) => db.select().from(release).where(eq(release.id, id)).get()!;
const run = (db: Db, s: ReturnType<typeof sources>) => fillReleasePlots(db, s.sources, dueReleases(db, NOW), NOW);

test("Hardcover answers by its book id or any of the row's ISBNs, and then Open Library is not asked", async () => {
  const db = createTestDb();
  const { followId } = creatorFollow(db);
  const a = add(db, followId, { provider: "hardcover", externalId: "11" });
  const b = add(db, followId, { isbns: ["0451458125", "9780451457813", "9780451458124"] });
  const s = sources({
    byId: { 11: hc({ description: plot("Ann"), tags: ["War"] }) },
    // The first edition found has no plot; another one's is used.
    byIsbn: { "9780451457813": hc({ tags: ["Space"] }), "9780451458124": hc({ description: plot("Bo"), tags: ["Fantasy"] }) },
  });
  expect(await run(db, s)).toEqual({ looked: 2, plots: 2, failed: null });
  expect(row(db, a.id)).toMatchObject({ plot: plot("Ann"), plotSource: "hardcover", plotTags: '["War"]', plotCheckedAt: NOW.toISOString() });
  expect(row(db, b.id)).toMatchObject({ plot: plot("Bo"), plotSource: "hardcover", plotTags: '["Fantasy"]' });
  expect(s.asked.ol).toEqual([]);
});

test("Open Library comes next, then the description Google Books sent; junk leaves the row without a plot", async () => {
  const db = createTestDb();
  const { followId } = creatorFollow(db);
  const [a, g, junk] = [add(db, followId), add(db, followId, { provider: "googlebooks", externalId: "gb1", description: plot("Cy") }), add(db, followId)];
  const s = sources({ ol: { [a.ref]: { description: plot("Ann"), subjects: ["Dragons"] }, [junk.ref]: { description: "141 p. : 26 cm", subjects: [] } } });
  await run(db, s);
  expect(row(db, a.id)).toMatchObject({ plot: plot("Ann"), plotSource: "openlibrary", plotTags: '["Dragons"]' });
  expect(row(db, g.id)).toMatchObject({ plot: plot("Cy"), plotSource: "googlebooks" });
  expect(row(db, junk.id)).toMatchObject({ plot: null, plotSource: null, plotCheckedAt: NOW.toISOString() });
  expect(s.asked.ol.sort()).toEqual([a.ref, junk.ref].sort());
});

test("due: rows the lists can show, never looked up or without a plot for 30 days", () => {
  const db = createTestDb();
  const { followId } = creatorFollow(db);
  const s = db.insert(series).values({ name: "Saga" }).returning().get();
  const sf = db.insert(follow).values({ targetType: "series", targetId: s.id }).returning().get().id;
  const fresh = add(db, followId);
  const swept = add(db, sf, {}, { origin: "sweep", state: "new" });
  const old = add(db, followId, {}, { plotCheckedAt: "2026-11-01T00:00:00.000Z" });
  add(db, sf);
  add(db, followId, {}, { state: "dismissed" });
  add(db, followId, {}, { state: "added" });
  add(db, followId, {}, { plotCheckedAt: "2026-12-20T00:00:00.000Z" });
  add(db, followId, {}, { plot: plot("Ann"), plotCheckedAt: "2026-01-01T00:00:00.000Z" });
  expect(dueReleases(db, NOW).map((r) => r.id)).toEqual([fresh.id, swept.id, old.id]);
});

test("a source being down leaves the rows it failed for due, and keeps what was found", async () => {
  const db = createTestDb();
  const { followId } = creatorFollow(db);
  const [a, b] = [add(db, followId, { isbns: ["9780451457813"] }), add(db, followId)];
  const s = sources({ byIsbn: { "9780451457813": hc({ description: plot("Ann"), tags: ["War"] }) }, olFails: true });
  expect(await run(db, s)).toEqual({ looked: 1, plots: 1, failed: "open library down" });
  expect(row(db, a.id).plot).toBe(plot("Ann"));
  expect(dueReleases(db, NOW).map((r) => r.id)).toEqual([b.id]);
  expect(await run(db, sources({ hcFails: true }))).toEqual({ looked: 0, plots: 0, failed: "hardcover down" });
});

test("the lists carry the plot, its tags and whether it was looked up", async () => {
  const db = createTestDb();
  const { creatorId, followId } = creatorFollow(db);
  const a = add(db, followId, {}, { origin: "sweep", state: "new" });
  const before = { plot: null, plotTags: [], plotChecked: false };
  expect(creatorCandidates(db, creatorId)[0]).toMatchObject(before);
  expect(listInboxCandidates(db)[0]).toMatchObject(before);
  await run(db, sources({ ol: { [a.ref]: { description: plot("Ann"), subjects: ["Dragons"] } } }));
  const after = { plot: plot("Ann"), plotTags: ["Dragons"], plotChecked: true };
  expect(creatorCandidates(db, creatorId)[0]).toMatchObject(after);
  expect(listInboxCandidates(db)[0]).toMatchObject(after);
});

test("adding a book carries its plot over, but never over one the book already has", () => {
  const db = createTestDb();
  const { followId } = creatorFollow(db);
  const found = { plot: plot("Ann"), plotSource: "googlebooks" as const, plotTags: '["War"]' };
  const a = add(db, followId, {}, found);
  const id = addReleaseToLibrary(db, a.id, { status: "want_to_read", linkSeries: false });
  const book = () => db.select().from(work).where(eq(work.id, id)).get()!;
  expect(book()).toMatchObject({ description: plot("Ann"), descriptionSource: "googlebooks", subjects: '["War"]', detailsCheckedAt: null });
  db.update(work).set({ description: "Mine.", descriptionSource: "user", subjects: '["Mine"]' }).where(eq(work.id, id)).run();
  addReleaseToLibrary(db, a.id, { status: "want_to_read", linkSeries: false });
  expect(book()).toMatchObject({ description: "Mine.", descriptionSource: "user", subjects: '["Mine"]' });
  // A book with tags but no plot gets the plot and keeps its tags.
  db.update(work).set({ description: null, descriptionSource: null }).where(eq(work.id, id)).run();
  addReleaseToLibrary(db, a.id, { status: "want_to_read", linkSeries: false });
  expect(book()).toMatchObject({ description: plot("Ann"), subjects: '["Mine"]' });
});

test("one background run at a time, and a rest after a failure", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const db = createTestDb();
  const { followId } = creatorFollow(db);
  expect(maybeStartReleasePlots(db, sources().sources)).toBe(false);
  add(db, followId);
  expect(maybeStartReleasePlots(db, sources().sources)).toBe(true);
  expect(isReleasePlotsRunning()).toBe(true);
  expect(maybeStartReleasePlots(db, sources().sources)).toBe(false);
  await vi.waitFor(() => expect(isReleasePlotsRunning()).toBe(false));
  add(db, followId);
  expect(maybeStartReleasePlots(db, sources({ olFails: true }).sources)).toBe(true);
  await vi.waitFor(() => expect(isReleasePlotsRunning()).toBe(false));
  expect(maybeStartReleasePlots(db, sources().sources)).toBe(false);
  expect(log).toHaveBeenCalledTimes(1);
  log.mockRestore();
});
