import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { externalId, series, work } from "../app/db/schema";
import { fillDetails } from "../app/lib/book-details.server";
import { ingestCandidate } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { runHistoryMatch } from "../app/lib/history-match.server";
import { stageHistory } from "../app/lib/history.server";
import { createBatchFromJsonl, processBatch } from "../app/lib/import.server";
import { fillReleasePlots } from "../app/lib/release-plots.server";
import { checkSeriesNow, runReleaseCheck } from "../app/lib/releases.server";
import { refreshScreen } from "../app/lib/screen.server";
import { cachedFetchJson, pacing } from "../app/providers/http.server";
import type { MetadataProvider, ScreenSource, SeriesSource } from "../app/providers/types";

const NOW = new Date("2026-06-01T12:00:00Z");
const PATIENT = [2000, 8000, 30000];
const BRIEF = [2000];
const realWait = pacing.wait;
let waits: number[] = [];
let n = 0;

// Every source is busy, and the waits are noted instead of sat through.
beforeEach(() => {
  waits = [];
  pacing.wait = async (ms) => { waits.push(ms); };
  vi.stubGlobal("fetch", vi.fn(async () => new Response("slow down", { status: 429 })));
});
afterEach(() => { pacing.wait = realWait; vi.unstubAllGlobals(); });

/** One lookup at a source nobody has asked before, so no cooldown is in the way. */
const ask = async (db: ReturnType<typeof createTestDb>): Promise<never> => {
  const name = `busy-${++n}`;
  await cachedFetchJson(db, name, `https://x/${name}`, { minIntervalMs: 0 });
  throw new Error("a busy source answered");
};
const provider = (db: ReturnType<typeof createTestDb>): MetadataProvider => ({ name: "busy", searchWorks: () => ask(db), lookupByIsbn: () => ask(db) });

test("a lookup someone is waiting for tries once more, then says the source is busy", async () => {
  await expect(ask(createTestDb())).rejects.toThrow("429");
  expect(waits).toEqual(BRIEF);
});

function followedSeries(db: ReturnType<typeof createTestDb>) {
  ingestCandidate(db, { provider: "t", externalId: "1", title: "Fog", authors: ["Ada Quill"], isbns: [], seriesName: "Salt Roads", seriesPosition: 1 });
  const id = db.select().from(series).get()!.id;
  setSeriesFollowStatus(db, id, "active");
  return id;
}

test("Find missing books is brief, and the weekly check of the same series is patient", async () => {
  const db = createTestDb();
  const id = followedSeries(db);
  await checkSeriesNow(db, id, [provider(db)]).catch(() => {});
  expect(new Set(waits)).toEqual(new Set(BRIEF));
  waits = [];
  await runReleaseCheck(db, [provider(db)]);
  expect(waits.slice(0, 3)).toEqual(PATIENT);
});

test("a check running in the background doesn't make a button press patient", async () => {
  const db = createTestDb();
  followedSeries(db);
  const background = runReleaseCheck(db, [{ ...provider(db), searchWorks: async () => { await new Promise((r) => setTimeout(r, 30)); return []; } }]);
  await expect(ask(db)).rejects.toThrow("429");
  expect(waits).toEqual(BRIEF);
  await background;
});

test("every other job that runs on its own, or looks up a whole batch, is patient", async () => {
  const db = createTestDb();
  const books = { name: "busy", detailsById: () => ask(db), detailsByIsbn: () => ask(db) } as unknown as SeriesSource;
  const screen = { name: "tmdb", search: () => ask(db), movie: () => ask(db), show: () => ask(db) } as unknown as ScreenSource;
  const { id } = db.insert(work).values({ title: "Night Ferry", mediaType: "movie" }).returning({ id: work.id }).get();
  db.insert(externalId).values({ entityType: "work", entityId: id, provider: "tmdb_movie", value: "5" }).run();
  stageHistory(db, "netflix", [{ key: "movie|fog", name: "Fog", kind: "movie", also: false, sittings: [{ day: "2019-01-01", seconds: 6000 }], seasons: [] }]);
  const { batchId } = createBatchFromJsonl(db, '{"title":"Fog / Ada Quill.","authors":["Quill, Ada."],"isbns":[],"series":[]}');
  const sources = { providers: [], seriesSource: books };
  const jobs: Record<string, () => Promise<unknown>> = {
    fillDetails: () => fillDetails(db, sources, [{ id, title: "Fog", isbn: "9780000000001", hardcoverId: null, openLibraryId: null }], { now: NOW }),
    fillReleasePlots: () => fillReleasePlots(db, sources, [{ id: 1, candidate: { provider: "t", externalId: "1", title: "Fog", authors: [], isbns: ["9780000000001"] } }], NOW),
    refreshScreen: () => refreshScreen(db, screen, { now: NOW }),
    runHistoryMatch: () => runHistoryMatch(db, screen, () => NOW),
    processBatch: () => processBatch(db, batchId, [provider(db)]),
  };
  for (const [name, run] of Object.entries(jobs)) {
    waits = [];
    await run();
    expect(waits.slice(0, 3), name).toEqual(PATIENT);
  }
});
