import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import { creator, follow, jobRun, libraryEntry, release, series, seriesWork, workCreator } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { getSeriesFollow, setCreatorFollowStatus, setSeriesFollowStatus } from "../app/lib/follows.server";
import { matchKey } from "../app/lib/normalize";
import {
  addReleaseToLibrary, addReleasesToSeries, AllProvidersFailedError, checkCreatorNow, checkSeriesNow,
  creatorCandidates, dismissReleases, isReleaseCheckStale, lastReleaseCheckAt, listInboxCandidates,
  maybeStartBackgroundReleaseCheck, newReleaseCount, releaseIdsForCreator, releaseIdsForSeries, runReleaseCheck,
  seriesCandidates,
} from "../app/lib/releases.server";
import { fixtureProvider } from "../app/providers/fixture.server";
import { ProviderUnavailableError } from "../app/providers/http.server";
import type { MetadataProvider, WorkCandidate } from "../app/providers/types";

function stub(results: WorkCandidate[]): MetadataProvider {
  return { name: "stub", async searchWorks() { return results; }, async lookupByIsbn() { return null; } };
}

function throwingProvider(): MetadataProvider {
  return {
    name: "throwing",
    async searchWorks() { throw new Error("boom"); },
    async lookupByIsbn() { return null; },
  };
}

function unavailableProvider(name: string, retryAfterMs = 30_000): MetadataProvider {
  return {
    name,
    async searchWorks() { throw new ProviderUnavailableError(name, retryAfterMs, `${name} cooling down`); },
    async lookupByIsbn() { return null; },
  };
}

function seedDresden(db: ReturnType<typeof createTestDb>) {
  for (const [i, title] of ["Storm Front", "Fool Moon"].entries()) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `D${i}`, title, authors: ["Jim Butcher"],
      isbns: [], seriesName: "The Dresden Files", seriesPosition: i + 1,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const s = db.select().from(series).all().find((x) => x.name === "The Dresden Files")!;
  setSeriesFollowStatus(db, s.id, "active");
  return s.id;
}

const twelveMonths: WorkCandidate = {
  provider: "stub", externalId: "N1", title: "Twelve Months", authors: ["Jim Butcher"],
  isbns: [], seriesName: "The Dresden Files", firstPublicationYear: new Date().getFullYear(),
};

test("runReleaseCheck inserts a release for an unknown series entry", async () => {
  const db = createTestDb();
  seedDresden(db);
  const stats = await runReleaseCheck(db, [stub([twelveMonths])]);
  expect(stats).toEqual({ checked: 1, found: 1, failures: 0, degraded: 0 });
  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].title).toBe("Twelve Months");
  expect(rows[0].state).toBe("new");
  expect(rows[0].providerRef).toBe("N1");
  expect(rows[0].publicationDate).toBe(String(new Date().getFullYear()));
  expect(JSON.parse(rows[0].rawData!).title).toBe("Twelve Months");
  const [f] = db.select().from(follow).all();
  expect(f.lastCheckedAt).not.toBeNull();
  expect(lastReleaseCheckAt(db)).not.toBeNull();
  expect(isReleaseCheckStale(db)).toBe(false);
});

test("runReleaseCheck filters wrong authors and wrong mediaType, but admits same-author titles unrelated to the series name", async () => {
  const db = createTestDb();
  seedDresden(db);
  const noise: WorkCandidate[] = [
    { provider: "stub", externalId: "K1", title: "Storm Front", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
    { provider: "stub", externalId: "K2", title: "Dresden Files Encyclopedia", authors: ["Somebody Else"], isbns: [] },
    { provider: "stub", externalId: "K3", title: "The Dresden Files Movie", authors: ["Jim Butcher"], isbns: [], mediaType: "movie" },
  ];
  const admitted: WorkCandidate = {
    provider: "stub", externalId: "K4", title: "Completely Unrelated", authors: ["Jim Butcher"], isbns: [],
  };
  const stats = await runReleaseCheck(db, [stub([...noise, admitted])]);
  expect(stats.found).toBe(1);
  const rows = db.select().from(release).all();
  expect(rows.map((r) => r.title)).toEqual(["Completely Unrelated"]);
});

test("a second run and dismissed rows never duplicate or re-alert", async () => {
  const db = createTestDb();
  seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  db.update(release).set({ state: "dismissed" }).where(eq(release.title, "Twelve Months")).run();
  const stats = await runReleaseCheck(db, [stub([twelveMonths])]);
  expect(stats.found).toBe(0);
  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].state).toBe("dismissed");
});

test("archived follows are skipped", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  setSeriesFollowStatus(db, sid, "archived");
  const stats = await runReleaseCheck(db, [stub([twelveMonths])]);
  expect(stats).toEqual({ checked: 0, found: 0, failures: 0, degraded: 0 });
});

test("a provider failure on one follow doesn't fail the run", async () => {
  const db = createTestDb();
  seedDresden(db);
  for (let i = 1; i <= 2; i++) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `V${i}`, title: `Vlad ${i}`, authors: ["Steven Brust"],
      isbns: [], seriesName: "Vlad Taltos", seriesPosition: i,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const vlad = db.select().from(series).all().find((x) => x.name === "Vlad Taltos")!;
  setSeriesFollowStatus(db, vlad.id, "active");
  const flaky: MetadataProvider = {
    name: "flaky",
    async searchWorks({ author }) {
      if (author === "Steven Brust") throw new Error("boom");
      return [twelveMonths];
    },
    async lookupByIsbn() { return null; },
  };
  const stats = await runReleaseCheck(db, [flaky]);
  expect(stats.checked).toBe(1);
  expect(stats.found).toBe(1);
  expect(stats.failures).toBe(1);
  const [run] = db.select().from(jobRun).all();
  expect(run.status).toBe("done");
  expect(JSON.parse(run.summary!)).toEqual({
    checked: 1, found: 1, failures: 1, degraded: 0, total: 2,
    failed: [{ follow: "Vlad Taltos", error: "all provider searches failed", unavailable: [] }],
  });
});

test("runReleaseCheck searches every tracked series author, not just the most frequent one", async () => {
  const db = createTestDb();
  for (const [i, pair] of [
    ["Prophecy of Frost", "Terry Pratchett"],
    ["Prophecy of Ash", "Neil Gaiman"],
  ].entries()) {
    const [title, author] = pair;
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `G${i}`, title, authors: [author],
      isbns: [], seriesName: "Ineffable Chronicles", seriesPosition: i + 1,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const s = db.select().from(series).all().find((x) => x.name === "Ineffable Chronicles")!;
  setSeriesFollowStatus(db, s.id, "active");
  const newBook: WorkCandidate = {
    provider: "stub", externalId: "N9", title: "Sequel", authors: ["Neil Gaiman"], isbns: [],
  };
  const seenAuthors: string[] = [];
  const provider: MetadataProvider = {
    name: "capture",
    async searchWorks({ author }) {
      if (author) seenAuthors.push(author);
      return author === "Neil Gaiman" ? [newBook] : [];
    },
    async lookupByIsbn() { return null; },
  };
  const stats = await runReleaseCheck(db, [provider]);
  expect(stats.found).toBe(1);
  expect(seenAuthors.sort()).toEqual(["Neil Gaiman", "Terry Pratchett"]);
});

test("a never-checked follow is stale even right after a completed run", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([])]);
  expect(isReleaseCheckStale(db)).toBe(false);

  // A series followed after that run — the Dragaera bug: last_checked_at IS NULL.
  const [s2] = db.insert(series).values({ name: "Newly Followed", mediaType: "book" }).returning().all();
  setSeriesFollowStatus(db, s2.id, "active");

  expect(isReleaseCheckStale(db)).toBe(true);
  expect(sid).toBeGreaterThan(0);
});

test("staleness is per follow, not global", async () => {
  const db = createTestDb();
  seedDresden(db);
  const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
  const [f] = db.select().from(follow).all();

  db.update(follow).set({ lastCheckedAt: iso(3) }).where(eq(follow.id, f.id)).run();
  expect(isReleaseCheckStale(db)).toBe(false);

  db.update(follow).set({ lastCheckedAt: iso(8) }).where(eq(follow.id, f.id)).run();
  expect(isReleaseCheckStale(db)).toBe(true);
});

test("onlyStale skips fresh follows; the default checks everything", async () => {
  const db = createTestDb();
  seedDresden(db);
  await runReleaseCheck(db, [stub([])]);

  const skipped = await runReleaseCheck(db, [stub([])], { onlyStale: true });
  expect(skipped.checked).toBe(0);

  // The manual "Check now" button must still work on a freshly-checked follow.
  const forced = await runReleaseCheck(db, [stub([])]);
  expect(forced.checked).toBe(1);
});

test("maybeStartBackgroundReleaseCheck starts only when stale and not running", async () => {
  const db = createTestDb();
  seedDresden(db);
  expect(isReleaseCheckStale(db)).toBe(true);
  expect(maybeStartBackgroundReleaseCheck(db, [stub([])])).toBe(true);
  expect(maybeStartBackgroundReleaseCheck(db, [stub([])])).toBe(false);
  await new Promise((r) => setTimeout(r, 10));
  expect(isReleaseCheckStale(db)).toBe(false);
  expect(maybeStartBackgroundReleaseCheck(db, [stub([])])).toBe(false);
});

test("addReleaseToLibrary creates work, series link, and the chosen status", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const [r] = db.select().from(release).all();

  const workId = addReleaseToLibrary(db, r.id, { status: "want_to_read", linkSeries: true });

  expect(db.select().from(seriesWork).all().some((l) => l.seriesId === sid && l.workId === workId)).toBe(true);
  expect(db.select().from(libraryEntry).all().find((e) => e.workId === workId)?.status).toBe("want_to_read");
  expect(db.select().from(release).all().find((x) => x.id === r.id)?.state).toBe("added");
});

test("addReleaseToLibrary applies an explicitly chosen status over an existing entry", async () => {
  const db = createTestDb();
  seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const [r] = db.select().from(release).all();

  const workId = addReleaseToLibrary(db, r.id, { status: "want_to_read", linkSeries: true });
  const firstEntry = db.select().from(libraryEntry).all().find((e) => e.workId === workId);
  expect(firstEntry?.status).toBe("want_to_read");

  const workIdAgain = addReleaseToLibrary(db, r.id, { status: "read", linkSeries: true });

  expect(workIdAgain).toBe(workId);
  const entries = db.select().from(libraryEntry).all().filter((e) => e.workId === workId);
  expect(entries).toHaveLength(1);
  expect(entries[0].id).toBe(firstEntry!.id);
  expect(entries[0].status).toBe("read");
});

test("addReleaseToLibrary can add to the library without linking a series", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const [r] = db.select().from(release).all();

  const workId = addReleaseToLibrary(db, r.id, { status: "in_progress", linkSeries: false });

  expect(db.select().from(seriesWork).all().some((l) => l.seriesId === sid && l.workId === workId)).toBe(false);
  expect(db.select().from(libraryEntry).all().find((e) => e.workId === workId)?.status).toBe("in_progress");
  expect(db.select().from(release).all().find((x) => x.id === r.id)?.state).toBe("added");
});

test("noise filters exclude reissues, collections, and junk records", async () => {
  const db = createTestDb();
  seedDresden(db);
  const noise: WorkCandidate[] = [
    { provider: "stub", externalId: "Z1", title: "Storm Front (The Dresden Files, Book 1)", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
    { provider: "stub", externalId: "Z2", title: "The Dresden Files Omnibus Vol. 2", authors: ["Jim Butcher"], isbns: [] },
    { provider: "stub", externalId: "Z3", title: "The Dresden Files: War Cry Collection", authors: ["Jim Butcher"], isbns: [] },
    { provider: "stub", externalId: "Z4", title: "The Complete Dresden Files", authors: ["Jim Butcher"], isbns: [] },
    { provider: "stub", externalId: "Z5", title: "The Dresden Files 5", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
    { provider: "stub", externalId: "Z6", title: "The Dresden Files", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
    { provider: "stub", externalId: "Z7", title: "[DRESDEN FILES] STORM FRONT and FOOL MOON", authors: ["Jim Butcher"], isbns: [], seriesName: "The Dresden Files" },
  ];
  const stats = await runReleaseCheck(db, [stub([...noise, twelveMonths])]);
  expect(stats.found).toBe(1);
  const rows = db.select().from(release).all();
  expect(rows.map((r) => r.title)).toEqual(["Twelve Months"]);
});

test("runReleaseCheck filters multi-contributor anthologies/magazines and promotional excerpts", async () => {
  const db = createTestDb();
  seedDresden(db);
  const noise: WorkCandidate[] = [
    { provider: "stub", externalId: "A1", title: "Fantasy Anthology 2020", authors: ["Someone Else", "Another Author", "Jim Butcher", "A Fourth Writer"], isbns: [] },
    { provider: "stub", externalId: "A2", title: "Twelve Months Sneak Peek", authors: ["Jim Butcher"], isbns: [] },
  ];
  const stats = await runReleaseCheck(db, [stub([...noise, twelveMonths])]);
  expect(stats.found).toBe(1);
  const rows = db.select().from(release).all();
  expect(rows.map((r) => r.title)).toEqual(["Twelve Months"]);
});

test("a foreign-language candidate is recorded with its language, never dropped", async () => {
  const db = createTestDb();
  seedDresden(db);
  const germanEdition: WorkCandidate = {
    provider: "stub", externalId: "G1", title: "Codex Alera 02. Im Schatten des Fürsten",
    authors: ["Jim Butcher"], isbns: ["9783442265848", "3442265843"],
  };
  const stats = await runReleaseCheck(db, [stub([germanEdition, twelveMonths])]);
  // both are inserted: language flags, it never filters
  expect(stats.found).toBe(2);
  const rows = db.select().from(release).all();
  expect(rows.find((r) => r.providerRef === "G1")!.language).toBe("de");
  expect(rows.find((r) => r.providerRef === "N1")!.language).toBeNull();
});

test("a declared language on the candidate wins over its ISBN group", async () => {
  const db = createTestDb();
  seedDresden(db);
  const englishFromGermanPublisher: WorkCandidate = {
    provider: "stub", externalId: "G2", title: "An English Edition",
    authors: ["Jim Butcher"], isbns: ["9783442265848"], language: "en",
  };
  await runReleaseCheck(db, [stub([englishFromGermanPublisher])]);
  expect(db.select().from(release).all()[0].language).toBe("en");
});

test("candidates that differ only by parenthetical or case collapse to one release", async () => {
  const db = createTestDb();
  seedDresden(db);
  const year = new Date().getFullYear();
  const variants: WorkCandidate[] = [
    { provider: "stub", externalId: "V1", title: "Dragon", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: year },
    { provider: "stub", externalId: "V2", title: "Dragon (Vlad)", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: year },
    { provider: "stub", externalId: "V3", title: "DRAGON", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: year },
    { provider: "stub", externalId: "V4", title: "Issola", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: year },
  ];
  const stats = await runReleaseCheck(db, [stub(variants)]);
  expect(stats.found).toBe(2);
  expect(db.select().from(release).all().map((r) => r.title).sort()).toEqual(["Dragon", "Issola"]);
});

// Guards the filters that were tested against the real library and rejected. Both of these
// are real books in the library (Locke & Key vol 4; The book of hidden things). Reintroducing
// an omnibus regex on "book of" or " & " would drop 14 real books to save one row of review.
test("titles containing ' & ' or starting 'The book of' are not filtered out", async () => {
  const db = createTestDb();
  seedDresden(db);
  const survivors: WorkCandidate[] = [
    { provider: "stub", externalId: "S1", title: "Locke & Key, Vol. 4", authors: ["Jim Butcher"], isbns: [] },
    { provider: "stub", externalId: "S2", title: "The book of hidden things", authors: ["Jim Butcher"], isbns: [] },
  ];
  const stats = await runReleaseCheck(db, [stub(survivors)]);
  expect(stats.found).toBe(2);
  expect(db.select().from(release).all().map((r) => r.title).sort())
    .toEqual(["Locke & Key, Vol. 4", "The book of hidden things"]);
});

test("checkSeriesNow follows an unfollowed series and returns what it found", async () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "B1", title: "Jhereg", authors: ["Steven Brust"],
    isbns: [], seriesName: "Dragaera", seriesPosition: 1,
  });
  upsertLibraryEntry(db, workId, { status: "read" });
  const s = db.select().from(series).all().find((x) => x.name === "Dragaera")!;
  expect(getSeriesFollow(db, s.id)).toBeNull();

  const { found } = await checkSeriesNow(db, s.id, [stub([
    { provider: "stub", externalId: "B2", title: "Issola", authors: ["Steven Brust"], isbns: [], firstPublicationYear: 2001 },
  ])]);

  expect(found).toBe(1);
  const f = getSeriesFollow(db, s.id);
  expect(f?.status).toBe("active");
  expect(seriesCandidates(db, s.id).map((c) => c.title)).toEqual(["Issola"]);
});

test("checkSeriesNow keeps a surviving provider's candidates when another provider throws", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const { found } = await checkSeriesNow(db, sid, [throwingProvider(), stub([twelveMonths])]);
  expect(found).toBe(1);
  expect(db.select().from(release).all().map((r) => r.title)).toEqual(["Twelve Months"]);
});

test("checkSeriesNow throws and writes nothing when every provider search fails", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await expect(checkSeriesNow(db, sid, [throwingProvider(), throwingProvider()])).rejects.toThrow();
  expect(db.select().from(release).all()).toHaveLength(0);
});

test("checkSeriesNow inserts candidates as 'seen' so they don't inflate the new-releases badge", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  expect(db.select().from(release).all()[0].state).toBe("seen");
  expect(newReleaseCount(db)).toBe(0);
  expect(seriesCandidates(db, sid)).toHaveLength(1);

  const stats = await runReleaseCheck(db, [stub([{ ...twelveMonths, externalId: "N2", title: "A Truly New Book" }])]);
  expect(stats.found).toBe(1);
  expect(newReleaseCount(db)).toBe(1);
});

test("checkSeriesNow requests backlist depth; runReleaseCheck does not", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const seenBacklist: (boolean | undefined)[] = [];
  const capture: MetadataProvider = {
    name: "capture",
    async searchWorks({ backlist }) { seenBacklist.push(backlist); return []; },
    async lookupByIsbn() { return null; },
  };
  await checkSeriesNow(db, sid, [capture]);
  expect(seenBacklist.every((b) => b === true)).toBe(true);

  seenBacklist.length = 0;
  await runReleaseCheck(db, [capture]);
  expect(seenBacklist.every((b) => !b)).toBe(true);
});

test("checkSeriesNow reuses an existing follow rather than creating a second", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  expect(db.select().from(follow).all()).toHaveLength(1);
});

test("checkSeriesNow searches an archived follow without reactivating it", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  setSeriesFollowStatus(db, sid, "archived");
  const { found } = await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  expect(found).toBe(1);
  expect(getSeriesFollow(db, sid)?.status).toBe("archived");
  expect(db.select().from(follow).all()).toHaveLength(1);
});

test("checkSeriesNow rejects an unknown series and creates no follow", async () => {
  const db = createTestDb();
  await expect(checkSeriesNow(db, 999999, [stub([])])).rejects.toThrow("series not found");
  expect(db.select().from(follow).all()).toHaveLength(0);
});

test("seriesCandidates shows new and seen rows, ordered by year, and hides added and dismissed", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([
    { provider: "stub", externalId: "C1", title: "Later Book", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 2030 },
    { provider: "stub", externalId: "C2", title: "Earlier Book", authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 2020 },
  ])]);
  expect(seriesCandidates(db, sid).map((c) => c.title)).toEqual(["Earlier Book", "Later Book"]);

  const ids = seriesCandidates(db, sid).map((c) => c.id);
  dismissReleases(db, [ids[0]]);
  expect(seriesCandidates(db, sid).map((c) => c.title)).toEqual(["Later Book"]);
});

test("checkSeriesNow reports whether it created the follow", async () => {
  const db = createTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "FC1", title: "Storm Front", authors: ["Jim Butcher"],
    isbns: [], seriesName: "The Dresden Files", seriesPosition: 1,
  });
  upsertLibraryEntry(db, workId, { status: "read" });
  const sid = db.select().from(series).all().find((x) => x.name === "The Dresden Files")!.id;

  const first = await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  expect(first.followCreated).toBe(true);
  expect(getSeriesFollow(db, sid)?.status).toBe("active");

  const second = await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  expect(second.followCreated).toBe(false);
  expect(db.select().from(follow).all()).toHaveLength(1);
});

test("addReleasesToSeries links every selected candidate into the series", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([
    { provider: "stub", externalId: "A1", title: "Alpha Book", authors: ["Jim Butcher"], isbns: [] },
    { provider: "stub", externalId: "A2", title: "Beta Book", authors: ["Jim Butcher"], isbns: [] },
  ])]);
  const ids = seriesCandidates(db, sid).map((c) => c.id);

  addReleasesToSeries(db, ids);

  expect(seriesCandidates(db, sid)).toHaveLength(0);
  expect(db.select().from(release).all().every((r) => r.state === "added")).toBe(true);
  const linked = db.select().from(seriesWork).where(eq(seriesWork.seriesId, sid)).all();
  expect(linked).toHaveLength(4); // 2 seeded + 2 added
});

test("addReleasesToSeries writes nothing when one id is not a release", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  const [good] = seriesCandidates(db, sid).map((c) => c.id);

  expect(() => addReleasesToSeries(db, [good, 999999])).toThrow();

  expect(seriesCandidates(db, sid)).toHaveLength(1);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, sid)).all()).toHaveLength(2);
});

test("addReleasesToSeries does not downgrade a status already set through another path", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([
    { provider: "stub", externalId: "A1", title: "Alpha Book", authors: ["Jim Butcher"], isbns: [] },
  ])]);
  const [r] = db.select().from(release).all().filter((x) => x.title === "Alpha Book");

  // The book already reached the library through another path (e.g. an SJPL import) before this
  // stale candidate row was acted on. Same title/author, different provider ref, so ingestCandidate
  // resolves the bulk add to the same work via matchKey.
  const { workId } = ingestCandidate(db, {
    provider: "other", externalId: "OTHER1", title: "Alpha Book", authors: ["Jim Butcher"], isbns: [],
  });
  upsertLibraryEntry(db, workId, { status: "read" });

  addReleasesToSeries(db, [r.id]);

  expect(db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all()[0].status).toBe("read");
  expect(db.select().from(seriesWork).all().some((l) => l.seriesId === sid && l.workId === workId)).toBe(true);
  expect(db.select().from(release).all().find((x) => x.id === r.id)?.state).toBe("added");
});

test("dismissReleases writes nothing when one id is not a release", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  const [good] = seriesCandidates(db, sid).map((c) => c.id);

  expect(() => dismissReleases(db, [good, 999999])).toThrow();

  expect(seriesCandidates(db, sid)).toHaveLength(1);
});

test("releaseIdsForSeries scopes ids to that series' follow", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  const ids = seriesCandidates(db, sid).map((c) => c.id);
  expect(releaseIdsForSeries(db, sid)).toEqual(ids);
  expect(releaseIdsForSeries(db, 999999)).toEqual([]);
});

test("checkSeriesNow names the unavailable provider alongside a surviving provider's results", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const { found, unavailable } = await checkSeriesNow(db, sid, [
    unavailableProvider("googlebooks", 174_000),
    stub([twelveMonths]),
  ]);
  expect(found).toBe(1);
  expect(unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 174_000 }]);
});

test("checkSeriesNow reports no outage when every provider answered", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const { unavailable } = await checkSeriesNow(db, sid, [stub([twelveMonths])]);
  expect(unavailable).toEqual([]);
});

test("the all-failed error carries every unavailable provider", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const err = await checkSeriesNow(db, sid, [
    unavailableProvider("googlebooks", 30_000),
    unavailableProvider("openlibrary", 300_000),
  ]).catch((e) => e);
  expect(err).toBeInstanceOf(AllProvidersFailedError);
  expect(err.unavailable).toEqual([
    { provider: "googlebooks", retryAfterMs: 30_000 },
    { provider: "openlibrary", retryAfterMs: 300_000 },
  ]);
  expect(db.select().from(release).all()).toHaveLength(0);
});

test("runReleaseCheck counts a follow that came back short-handed as degraded", async () => {
  const db = createTestDb();
  seedDresden(db);
  const stats = await runReleaseCheck(db, [unavailableProvider("googlebooks"), stub([twelveMonths])]);
  expect(stats).toEqual({ checked: 1, found: 1, failures: 0, degraded: 1 });
});

test("runReleaseCheck counts a total outage as both a failure and degraded, not silently", async () => {
  const db = createTestDb();
  seedDresden(db);
  const stats = await runReleaseCheck(db, [
    unavailableProvider("googlebooks"),
    unavailableProvider("openlibrary"),
  ]);
  expect(stats).toEqual({ checked: 0, found: 0, failures: 1, degraded: 1 });
  const [run] = db.select().from(jobRun).all();
  expect(JSON.parse(run.summary!)).toEqual({
    checked: 0, found: 0, failures: 1, degraded: 1, total: 1,
    failed: [{ follow: "The Dresden Files", error: "all provider searches failed", unavailable: ["googlebooks", "openlibrary"] }],
  });
});

test("a dismissed candidate stays dismissed across a re-sweep", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const [r] = db.select().from(release).all();
  dismissReleases(db, [r.id]);

  await runReleaseCheck(db, [stub([twelveMonths])]);

  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].state).toBe("dismissed");
});

test("two follows each get their own row for the same book", async () => {
  const db = createTestDb();
  const a = seedDresden(db);
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "OTHER-1", title: "Other Anchor", authors: ["Jim Butcher"],
    isbns: [], seriesName: "Other Butcher Series", seriesPosition: 1,
  });
  upsertLibraryEntry(db, workId, { status: "read" });
  const b = db.select().from(series).all().find((s) => s.name === "Other Butcher Series")!.id;
  setSeriesFollowStatus(db, b, "active");

  await runReleaseCheck(db, [stub([twelveMonths])]);

  const rows = db.select().from(release).all();
  const followIds = new Set(rows.map((r) => r.followId));
  expect(rows.length).toBeGreaterThanOrEqual(2);
  expect(followIds.size).toBe(2);
  expect(a).not.toBe(b);
});

test("listInboxCandidates returns only actionable rows, with follow and author", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  await runReleaseCheck(db, [stub([twelveMonths])]);
  const all = db.select().from(release).all();
  expect(all.length).toBeGreaterThan(0);

  db.update(release).set({ state: "added" }).where(eq(release.id, all[0].id)).run();

  const rows = listInboxCandidates(db);
  expect(rows.map((r) => r.id)).not.toContain(all[0].id);
  expect(rows.every((r) => r.state === "new" || r.state === "seen")).toBe(true);
  for (const r of rows) {
    expect(r.followId).toBeGreaterThan(0);
    expect(r.targetId).toBe(sid);
    expect(r.author).toBe("Jim Butcher");
  }
});

// Pins the e2e/releases.spec.ts bulk-dismiss scenario at the lib level: a series that gets
// exhausted (its whole fixture catalog owned, so a later check finds nothing new for it) must
// not stop a subsequently-followed series from finding its own new candidates on the same
// runReleaseCheck pass. Uses the real fixtureProvider(), the reserved "Triage Testauthor"
// catalog (see app/providers/fixture.server.ts), and mirrors the exact e2e sequence: Children of
// Dune owned first (as core-loop.spec.ts's /add flow does), then Dune + Dune Messiah owned and
// Dune Chronicles followed and checked (finding only "God Emperor of Dune", which then gets
// added — leaving Dune Chronicles with zero live candidates), then the reserved Triage series
// owned/followed and checked.
test("runReleaseCheck finds new candidates for a later-followed series even after an earlier one is exhausted", async () => {
  const db = createTestDb();
  const providers = [fixtureProvider()];

  const { workId: childrenId } = ingestCandidate(db, {
    provider: "t", externalId: "CD0", title: "Children of Dune", authors: ["Frank Herbert"], isbns: [],
  });
  upsertLibraryEntry(db, childrenId, { status: "want_to_read" });

  for (const [i, title] of ["Dune", "Dune Messiah"].entries()) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `E${i}`, title, authors: ["Frank Herbert"],
      isbns: [], seriesName: "Dune Chronicles", seriesPosition: i + 1,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const duneSeriesId = db.select().from(series).all().find((s) => s.name === "Dune Chronicles")!.id;
  setSeriesFollowStatus(db, duneSeriesId, "active");

  const first = await runReleaseCheck(db, providers);
  expect(first.checked).toBe(1);
  expect(first.found).toBe(1);

  const [godEmperor] = db.select().from(release).all().filter((r) => r.title === "God Emperor of Dune");
  expect(godEmperor).toBeTruthy();
  addReleaseToLibrary(db, godEmperor.id, { status: "want_to_read", linkSeries: true });

  const duneFollow = getSeriesFollow(db, duneSeriesId)!;
  const duneLiveAfterAdd = db.select().from(release).all()
    .filter((r) => r.followId === duneFollow.id && (r.state === "new" || r.state === "seen"));
  expect(duneLiveAfterAdd).toHaveLength(0);

  const { workId: triageWorkId } = ingestCandidate(db, {
    provider: "t", externalId: "TR0", title: "Triage Awakening", authors: ["Triage Testauthor"],
    isbns: [], seriesName: "Triage Chronicles", seriesPosition: 1,
  });
  upsertLibraryEntry(db, triageWorkId, { status: "read" });
  const triageSeriesId = db.select().from(series).all().find((s) => s.name === "Triage Chronicles")!.id;
  setSeriesFollowStatus(db, triageSeriesId, "active");

  const second = await runReleaseCheck(db, providers);
  expect(second.checked).toBe(2);
  expect(second.found).toBe(2);

  const triageFollow = getSeriesFollow(db, triageSeriesId)!;
  const triageLive = db.select().from(release).all()
    .filter((r) => r.followId === triageFollow.id && (r.state === "new" || r.state === "seen"));
  expect(triageLive.map((r) => r.title).sort()).toEqual(["Triage Ascendant", "Triage Reckoning"]);
});

test("seriesAuthors ranks by distinct works, not by credit rows", async () => {
  const db = createTestDb();
  for (const [i, [ext, title]] of [["SA1", "Alpha One"], ["SA2", "Alpha Two"], ["SA3", "Alpha Three"]].entries()) {
    ingestCandidate(db, {
      provider: "t", externalId: ext, title, authors: ["Alpha Books"],
      isbns: [], seriesName: "Ranking Series", seriesPosition: i + 1,
    });
  }
  for (const [i, [ext, title]] of [["SB1", "Beta One"], ["SB2", "Beta Two"], ["SB3", "Beta Three"]].entries()) {
    ingestCandidate(db, {
      provider: "t", externalId: ext, title, authors: ["Beta Books"],
      isbns: [], seriesName: "Ranking Series", seriesPosition: i + 4,
    });
  }
  for (const [i, [ext, title]] of [["SG1", "Gamma One"], ["SG2", "Gamma Two"]].entries()) {
    ingestCandidate(db, {
      provider: "t", externalId: ext, title, authors: ["Gamma Books"],
      isbns: [], seriesName: "Ranking Series", seriesPosition: i + 7,
    });
  }
  const { workId: dw } = ingestCandidate(db, {
    provider: "t", externalId: "SD1", title: "Double Credit Solo", authors: ["Double Credit"],
    isbns: [], seriesName: "Ranking Series", seriesPosition: 9,
  });
  const sid = db.select().from(series).all().find((s) => s.name === "Ranking Series")!.id;

  // "Double Credit" holds three extra roles on the SAME work: four credit rows, one work --
  // more credit rows (4) than Alpha or Beta (3 each), but fewer distinct works (1) than
  // Alpha, Beta, or Gamma. With LIMIT 3, this is the case that decides which ranking wins:
  // by credit-row count, Double Credit displaces Gamma into 4th place; by distinct-work
  // count, Double Credit is 4th and never gets searched.
  const dc = db.select().from(creator).all().find((c) => c.name === "Double Credit")!;
  for (const role of ["illustrator", "colorist", "letterer"]) {
    db.insert(workCreator).values({ workId: dw, creatorId: dc.id, role }).run();
  }

  // Readability aid: same ranking, computed independently of the production query.
  const ranked = db.$client.prepare(
    `SELECT c.name, count(DISTINCT sw.work_id) n FROM series_work sw
     JOIN work_creator wc ON wc.work_id = sw.work_id
     JOIN creator c ON c.id = wc.creator_id
     WHERE sw.series_id = ? GROUP BY c.name ORDER BY n DESC, c.name`,
  ).all(sid) as { name: string; n: number }[];
  expect(ranked.slice(0, 3).map((r) => r.name)).toEqual(["Alpha Books", "Beta Books", "Gamma Books"]);
  expect(ranked.find((r) => r.name === "Double Credit")?.n).toBe(1);

  setSeriesFollowStatus(db, sid, "active");

  // The coverage that matters: observe the ranking through the public path. checkFollow
  // calls searchWorks once per name seriesAuthors returns (its top 3), so which authors
  // get searched is a direct, black-box readout of seriesAuthors' ranking.
  const seenAuthors: string[] = [];
  const recordingStub: MetadataProvider = {
    name: "recording",
    async searchWorks({ author }) { if (author) seenAuthors.push(author); return []; },
    async lookupByIsbn() { return null; },
  };
  const found = await runReleaseCheck(db, [recordingStub]);
  expect(found.checked).toBe(1);

  expect(seenAuthors).toEqual(["Alpha Books", "Beta Books", "Gamma Books"]);
  expect(seenAuthors).not.toContain("Double Credit");
});

test("the routine sweep enqueues a candidate published this year", async () => {
  const db = createTestDb();
  seedDresden(db);
  const recent: WorkCandidate = {
    provider: "stub", externalId: "R1", title: "Brand New Book", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: new Date().getFullYear(),
  };

  await runReleaseCheck(db, [stub([recent])]);

  expect(db.select().from(release).all().map((r) => r.title)).toContain("Brand New Book");
});

test("the routine sweep skips a candidate first published before the floor", async () => {
  const db = createTestDb();
  seedDresden(db);
  const old: WorkCandidate = {
    provider: "stub", externalId: "O1", title: "Old Backlist Book", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: 2019,
  };

  await runReleaseCheck(db, [stub([old])]);

  expect(db.select().from(release).all()).toHaveLength(0);
});

test("the routine sweep enqueues a candidate whose year is unknown", async () => {
  const db = createTestDb();
  seedDresden(db);
  const undated: WorkCandidate = {
    provider: "stub", externalId: "U1", title: "Year Unknown Book", authors: ["Jim Butcher"],
    isbns: [],
  };

  await runReleaseCheck(db, [stub([undated])]);

  expect(db.select().from(release).all().map((r) => r.title)).toContain("Year Unknown Book");
});

test("a backlist pass is not bounded by the recency floor", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const old: WorkCandidate = {
    provider: "stub", externalId: "O2", title: "Old Backlist Book", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: 2019,
  };

  await checkSeriesNow(db, sid, [stub([old])]);

  expect(db.select().from(release).all().map((r) => r.title)).toContain("Old Backlist Book");
});

test("a stale copy of a title does not block the genuinely new one in the same sweep", async () => {
  const db = createTestDb();
  seedDresden(db);
  const year = new Date().getUTCFullYear();
  // Providers are swept in a fixed order and all of the first one's candidates are
  // evaluated before any of the second's, so an under-dated copy arriving first must not
  // consume the title-dedup slot that the correctly-dated edition needs.
  const understated: WorkCandidate = {
    provider: "alpha", externalId: "A-OLD", title: "Contested Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: 2019,
  };
  const correctlyDated: WorkCandidate = {
    provider: "beta", externalId: "B-NEW", title: "Contested Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: year,
  };

  await runReleaseCheck(db, [stub([understated]), stub([correctlyDated])]);

  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].publicationDate).toBe(String(year));
});

test("a dismissal survives the same book arriving from a different provider", async () => {
  const db = createTestDb();
  seedDresden(db);
  const year = new Date().getUTCFullYear();
  // The reason release is keyed on match_key rather than (provider, provider_ref): a
  // dismissal has to mean "I decided no" about the BOOK, not about one provider's copy.
  const fromOpenLibrary: WorkCandidate = {
    provider: "openlibrary", externalId: "OL-9", title: "Ghost Story", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: year,
  };
  const fromGoogleBooks: WorkCandidate = {
    provider: "googlebooks", externalId: "GB-77", title: "Ghost Story", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: year,
  };
  await runReleaseCheck(db, [stub([fromOpenLibrary])]);
  const [first] = db.select().from(release).all();
  dismissReleases(db, [first.id]);

  await runReleaseCheck(db, [stub([fromGoogleBooks])]);

  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].state).toBe("dismissed");
});

test("the same book seen on a later run under a different provider stays one row", async () => {
  const db = createTestDb();
  seedDresden(db);
  const year = new Date().getFullYear();
  const fromAlpha: WorkCandidate = {
    provider: "alpha", externalId: "A1", title: "Shared Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: year,
  };
  const fromBeta: WorkCandidate = {
    provider: "beta", externalId: "B9", title: "Shared Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: year,
  };

  // Two SEPARATE runs. checkFollow's in-run `seenTitles` guard spans every provider in a
  // single run, so passing both at once would collapse them without the new key proving
  // anything. Across runs that guard is gone, and the old (follow, provider, provider_ref)
  // index does not match either -- so only the match_key uniqueness keeps this at one row.
  await runReleaseCheck(db, [stub([fromAlpha])]);
  await runReleaseCheck(db, [stub([fromBeta])]);

  expect(db.select().from(release).all()).toHaveLength(1);
});

test("running the sweep twice does not duplicate a candidate", async () => {
  const db = createTestDb();
  seedDresden(db);
  const repeat: WorkCandidate = {
    provider: "stub", externalId: "P1", title: "Repeat Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: new Date().getFullYear(),
  };

  await runReleaseCheck(db, [stub([repeat])]);
  await runReleaseCheck(db, [stub([repeat])]);

  expect(db.select().from(release).all()).toHaveLength(1);
});

test("a dismissed candidate is not re-enqueued by a later sweep", async () => {
  const db = createTestDb();
  seedDresden(db);
  const rejected: WorkCandidate = {
    provider: "stub", externalId: "J1", title: "Rejected Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: new Date().getFullYear(),
  };
  await runReleaseCheck(db, [stub([rejected])]);
  const [row] = db.select().from(release).all();
  dismissReleases(db, [row.id]);

  await runReleaseCheck(db, [stub([rejected])]);

  const rows = db.select().from(release).all();
  expect(rows).toHaveLength(1);
  expect(rows[0].state).toBe("dismissed");
});

test("a deleted candidate IS re-enqueued by a later backlist pass", async () => {
  // The invariant that forces retirement to delete rather than dismiss: a row nobody
  // triaged carries no decision, so it must be free to come back when asked for.
  const db = createTestDb();
  const sid = seedDresden(db);
  const old: WorkCandidate = {
    provider: "stub", externalId: "K1", title: "Old Title", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: 2019,
  };
  await checkSeriesNow(db, sid, [stub([old])]);
  const [row] = db.select().from(release).all();
  db.delete(release).where(eq(release.id, row.id)).run();

  await checkSeriesNow(db, sid, [stub([old])]);

  expect(db.select().from(release).all()).toHaveLength(1);
});

test("a creator follow surfaces a candidate that isSeriesEntry would have rejected", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  // isSeriesEntry rejects this outright on collectionRe, so only the creator branch's
  // accept-everything predicate can let it through -- which is what makes this test
  // distinguish the two branches rather than merely prove creator follows are swept.
  const collection: WorkCandidate = {
    provider: "stub", externalId: "SA-1", title: "A Butcher Collection",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };

  await runReleaseCheck(db, [stub([collection])]);

  const creatorFollow = db.select().from(follow).all().find((f) => f.targetType === "creator")!;
  expect(db.select().from(release).all().filter((r) => r.followId === creatorFollow.id).map((r) => r.title))
    .toContain("A Butcher Collection");
});

test("a creator follow is still bounded by the recency floor", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  const old: WorkCandidate = {
    provider: "stub", externalId: "SA-OLD", title: "An Old Standalone",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 2019,
  };
  // Positive control: only the creator branch can enqueue a collection title, so if that
  // branch is gone this assertion fails and the test cannot pass by accident.
  const control: WorkCandidate = {
    provider: "stub", externalId: "SA-CTL", title: "A Recent Butcher Collection",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };

  await runReleaseCheck(db, [stub([old, control])]);

  const creatorFollow = db.select().from(follow).all().find((f) => f.targetType === "creator")!;
  const titles = db.select().from(release).all()
    .filter((r) => r.followId === creatorFollow.id).map((r) => r.title);
  expect(titles).toContain("A Recent Butcher Collection");
  expect(titles).not.toContain("An Old Standalone");
});

test("a creator follow does not enqueue a book already in the library", async () => {
  const db = createTestDb();
  seedDresden(db);  // seeds "Storm Front" and "Fool Moon" as read
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  const owned: WorkCandidate = {
    provider: "stub", externalId: "SF-AGAIN", title: "Storm Front",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };
  // Positive control: only the creator branch can enqueue a collection title, so if that
  // branch is gone this assertion fails and the test cannot pass by accident.
  const control: WorkCandidate = {
    provider: "stub", externalId: "SA-CTL", title: "A Butcher Collection",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };

  await runReleaseCheck(db, [stub([owned, control])]);

  const creatorFollow = db.select().from(follow).all().find((f) => f.targetType === "creator")!;
  const titles = db.select().from(release).all()
    .filter((r) => r.followId === creatorFollow.id).map((r) => r.title);
  expect(titles).toContain("A Butcher Collection");
  expect(titles).not.toContain("Storm Front");
});

test("an archived creator follow is not swept", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "archived");
  const collection: WorkCandidate = {
    provider: "stub", externalId: "SA-2", title: "A Butcher Collection",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };

  // Phase 1: archived -> nothing swept.
  await runReleaseCheck(db, [stub([collection])]);
  const creatorFollow = db.select().from(follow).all().find((f) => f.targetType === "creator")!;
  expect(db.select().from(release).all().filter((r) => r.followId === creatorFollow.id)).toHaveLength(0);

  // Phase 2: the SAME follow, now active, does sweep the same candidate -- which proves
  // phase 1's emptiness came from the archived status and not from the sweep being broken.
  setCreatorFollowStatus(db, butcher.id, "active");
  await runReleaseCheck(db, [stub([collection])]);
  expect(db.select().from(release).all().filter((r) => r.followId === creatorFollow.id)).toHaveLength(1);
});

test("a creator follow whose creator was deleted is skipped without throwing", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  db.insert(follow).values({ targetType: "creator", targetId: 999999, status: "active" }).run();
  const orphanCandidate: WorkCandidate = {
    provider: "stub", externalId: "SA-3", title: "Orphan Follow Book",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };
  // Positive control on the real (non-orphan) creator follow: a run where nothing actually
  // works -- e.g. the creator branch reverted so every creator follow resolves as a missing
  // series and returns early -- must not pass merely because the orphan was harmlessly skipped.
  const control: WorkCandidate = {
    provider: "stub", externalId: "SA-CTL", title: "A Butcher Collection",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: new Date().getUTCFullYear(),
  };

  const stats = await runReleaseCheck(db, [stub([orphanCandidate, control])]);

  expect(stats.failures).toBe(0);
  const creatorFollow = db.select().from(follow).all()
    .find((f) => f.targetType === "creator" && f.targetId === butcher.id)!;
  expect(db.select().from(release).all().filter((r) => r.followId === creatorFollow.id).map((r) => r.title))
    .toContain("A Butcher Collection");
});

test("sweep rows are marked origin 'sweep' and backlist rows 'backlist'", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const fresh: WorkCandidate = {
    provider: "stub", externalId: "S1", title: "New One", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: new Date().getFullYear(),
  };
  const old: WorkCandidate = {
    provider: "stub", externalId: "S2", title: "Old One", authors: ["Jim Butcher"],
    isbns: [], firstPublicationYear: 2019,
  };
  await runReleaseCheck(db, [stub([fresh])]);
  await checkSeriesNow(db, sid, [stub([old])]);

  const rows = db.select().from(release).all();
  expect(rows.find((r) => r.title === "New One")?.origin).toBe("sweep");
  expect(rows.find((r) => r.title === "Old One")?.origin).toBe("backlist");
});

test("listInboxCandidates returns both series-headed and creator-headed rows", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  const year = new Date().getUTCFullYear();

  await runReleaseCheck(db, [stub([
    { provider: "stub", externalId: "IN-1", title: "Twelve Months", authors: ["Jim Butcher"],
      isbns: [], seriesName: "The Dresden Files", firstPublicationYear: year },
    { provider: "stub", externalId: "IN-2", title: "A Lone Standalone", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: year },
  ])]);

  const rows = listInboxCandidates(db);
  const byType = new Map(rows.map((r) => [r.targetType, r]));
  expect(byType.get("series")?.targetName).toBe("The Dresden Files");
  expect(byType.get("series")?.targetId).toBe(sid);
  expect(byType.get("creator")?.targetName).toBe("Jim Butcher");
  expect(byType.get("creator")?.targetId).toBe(butcher.id);
});

test("listInboxCandidates drops no row when a follow's target name is missing", () => {
  const db = createTestDb();
  seedDresden(db);
  const [f] = db.select().from(follow).all();
  db.insert(release).values({
    followId: f.id, title: "Orphan Row", provider: "stub", providerRef: "OR-1",
    matchKey: matchKey("Orphan Row"), state: "new",
  }).run();
  db.update(follow).set({ targetId: 999999 }).where(eq(follow.id, f.id)).run();

  // A LEFT JOIN must be used, not an inner one: a row whose target vanished still needs
  // triaging, and silently hiding it would leave work the user can never see or clear.
  expect(listInboxCandidates(db).map((r) => r.title)).toContain("Orphan Row");
});

test("checkCreatorNow pulls old books a routine sweep would skip", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  const old: WorkCandidate = {
    provider: "stub", externalId: "BL-1", title: "A Very Old Standalone",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 1998,
  };

  const result = await checkCreatorNow(db, butcher.id, [stub([old])]);

  expect(result.followCreated).toBe(true);
  const rows = db.select().from(release).all().filter((r) => r.title === "A Very Old Standalone");
  expect(rows).toHaveLength(1);
  expect(rows[0].origin).toBe("backlist");
  expect(rows[0].state).toBe("seen");
});

test("checkCreatorNow reuses an existing follow rather than reporting one created", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  setCreatorFollowStatus(db, butcher.id, "active");
  const old: WorkCandidate = {
    provider: "stub", externalId: "BL-2", title: "Another Old One",
    authors: ["Jim Butcher"], isbns: [], firstPublicationYear: 1999,
  };

  const result = await checkCreatorNow(db, butcher.id, [stub([old])]);

  expect(result.followCreated).toBe(false);
  expect(db.select().from(follow).all().filter((f) => f.targetType === "creator")).toHaveLength(1);
});

test("checkCreatorNow throws on an unknown creator", async () => {
  const db = createTestDb();
  seedDresden(db);
  await expect(checkCreatorNow(db, 999999, [stub([])])).rejects.toThrow("creator not found");
});

test("creatorCandidates lists that creator's pending rows, newest first", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  await checkCreatorNow(db, butcher.id, [stub([
    { provider: "stub", externalId: "BL-3", title: "Older Book", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 1990 },
    { provider: "stub", externalId: "BL-4", title: "Newer Book", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 2005 },
  ])]);

  expect(creatorCandidates(db, butcher.id).map((c) => c.title)).toEqual(["Newer Book", "Older Book"]);
});

test("creatorCandidates does not leak another follow's rows", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  // A SERIES candidate for the same author. The creator list must not show it, and a passing
  // assertion here requires the query to key off the creator follow rather than the author.
  await checkSeriesNow(db, sid, [stub([
    { provider: "stub", externalId: "SR-1", title: "Series Side Book", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 1991 },
  ])]);
  await checkCreatorNow(db, butcher.id, [stub([
    { provider: "stub", externalId: "CR-1", title: "Creator Side Book", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 1992 },
  ])]);

  expect(creatorCandidates(db, butcher.id).map((c) => c.title)).toEqual(["Creator Side Book"]);
  expect(releaseIdsForCreator(db, butcher.id)).toHaveLength(1);
});

test("the inbox shows sweep rows and hides backlist rows", async () => {
  const db = createTestDb();
  const sid = seedDresden(db);
  const year = new Date().getUTCFullYear();
  // A routine sweep row, which belongs in the inbox.
  await runReleaseCheck(db, [stub([
    { provider: "stub", externalId: "SW-1", title: "Swept In", authors: ["Jim Butcher"],
      isbns: [], seriesName: "The Dresden Files", firstPublicationYear: year },
  ])]);
  // A deliberate deep pass, which belongs only on the page that asked for it.
  await checkSeriesNow(db, sid, [stub([
    { provider: "stub", externalId: "BL-5", title: "Pulled Backlist", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 1995 },
  ])]);

  const titles = listInboxCandidates(db).map((r) => r.title);
  expect(titles).toContain("Swept In");
  expect(titles).not.toContain("Pulled Backlist");
  // Positive control on the other side: the backlist row exists and is pending, so its absence
  // from the inbox is the origin filter working rather than the row never having been created.
  expect(seriesCandidates(db, sid).map((c) => c.title)).toContain("Pulled Backlist");
});

test("addReleaseToLibrary accepts the retrospective statuses a backlist needs", async () => {
  const db = createTestDb();
  seedDresden(db);
  const [butcher] = db.select().from(creator).all().filter((c) => c.name === "Jim Butcher");
  await checkCreatorNow(db, butcher.id, [stub([
    { provider: "stub", externalId: "AB-1", title: "Abandoned Book", authors: ["Jim Butcher"],
      isbns: [], firstPublicationYear: 1997 },
  ])]);
  const [row] = creatorCandidates(db, butcher.id);

  const workId = addReleaseToLibrary(db, row.id, { status: "abandoned", linkSeries: false });

  expect(db.select().from(libraryEntry).all().find((e) => e.workId === workId)?.status)
    .toBe("abandoned");
});
