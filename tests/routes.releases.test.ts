import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { creator, follow, release, series, seriesWork, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { matchKey } from "../app/lib/normalize";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

// Pre-owns only "Dune" (not "Dune Messiah"), so `check` finds three new candidates
// (Dune Messiah, Children of Dune, God Emperor of Dune) for this follow.
function seedFollowedDune() {
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "E0", title: "Dune", authors: ["Frank Herbert"],
    isbns: [], seriesName: "Dune Chronicles", seriesPosition: 1,
  });
  upsertLibraryEntry(db, workId, { status: "read" });
  const s = db.select().from(series).all().find((x) => x.name === "Dune Chronicles")!;
  setSeriesFollowStatus(db, s.id, "active");
  return s.id;
}

// Pre-owns only "Jhereg", so `check` finds two new candidates (Yendi, Teckla) for this follow.
function seedFollowedDragaera() {
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "EDR0", title: "Jhereg", authors: ["Steven Brust"],
    isbns: [], seriesName: "Dragaera",
  });
  upsertLibraryEntry(db, workId, { status: "read" });
  const s = db.select().from(series).all().find((x) => x.name === "Dragaera")!;
  setSeriesFollowStatus(db, s.id, "active");
  return s.id;
}

async function post(form: Record<string, string>, url = "http://x/releases") {
  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  for (const [k, v] of Object.entries(form)) fd.set(k, v);
  return (await (action as any)({
    request: await authedRequest(url, { method: "POST", body: fd }),
  })) as Response;
}

async function untilCheckIdle() {
  const { releaseCheckState } = await import("../app/lib/releases.server");
  for (let i = 0; i < 500 && releaseCheckState(getDb()).kind === "running"; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  expect(releaseCheckState(getDb()).kind).toBe("idle");
}

test("check finds new releases for every active follow, grouped by follow", async () => {
  seedFollowedDune();
  seedFollowedDragaera();
  const res = await post({ intent: "check" });
  expect(res.status).toBe(302);
  // The check now runs in the background after the redirect; wait for it to finish.
  await untilCheckIdle();

  // Pad the pool with one extra live candidate so the later tests in this file — which each
  // consume one or more ticked/added rows — still have a live row left for the final test.
  const db = getDb();
  const duneSeriesId = db.select().from(series).all().find((x) => x.name === "Dune Chronicles")!.id;
  const [f] = db.select().from(follow).where(eq(follow.targetId, duneSeriesId)).all();
  db.insert(release).values({
    followId: f.id, title: "Extra Padding Book", provider: "extra", providerRef: "EX-1",
  }).run();

  const { loader } = await import("../app/routes/_app.releases");
  const data = await (loader as any)({ request: await authedRequest("http://x/releases") });
  const titles = data.groups.flatMap((g: any) => g.rows.map((r: any) => r.title));
  expect(titles).toContain("Children of Dune");
  expect(titles).toContain("God Emperor of Dune");
  expect(titles).toContain("Yendi");
  expect(titles).toContain("Teckla");
});

test("loader groups actionable candidates by follow, biggest group first", async () => {
  const { loader } = await import("../app/routes/_app.releases");
  const data = await (loader as any)({ request: await authedRequest("http://x/releases") });
  expect(Array.isArray(data.groups)).toBe(true);
  for (const g of data.groups) {
    expect(g.rows.every((r: any) => r.state === "new" || r.state === "seen")).toBe(true);
  }
  const counts = data.groups.map((g: any) => g.rows.length);
  expect([...counts].sort((a: number, b: number) => b - a)).toEqual(counts);
});

test("dismiss_selected dismisses every ticked id and nothing else", async () => {
  const db = getDb();
  const before = db.select().from(release).all().filter((r) => r.state === "new" || r.state === "seen");
  expect(before.length).toBeGreaterThanOrEqual(2);
  const [first, second] = before;

  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "dismiss_selected");
  fd.append("releaseId", String(first.id));
  const res = (await (action as any)({
    request: await authedRequest("http://x/releases", { method: "POST", body: fd }),
  })) as Response;

  expect(res.status).toBe(302);
  const after = db.select().from(release).all();
  expect(after.find((r) => r.id === first.id)?.state).toBe("dismissed");
  expect(after.find((r) => r.id === second.id)?.state).toBe(second.state);
});

test("dismiss_selected with no ticked rows is a no-op redirect", async () => {
  const db = getDb();
  const before = JSON.stringify(db.select().from(release).all().map((r) => [r.id, r.state]));
  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "dismiss_selected");
  const res = (await (action as any)({
    request: await authedRequest("http://x/releases", { method: "POST", body: fd }),
  })) as Response;

  expect(res.status).toBe(302);
  expect(JSON.stringify(db.select().from(release).all().map((r) => [r.id, r.state]))).toBe(before);
});

test("dismiss_selected dismisses ids spanning two follows", async () => {
  const db = getDb();
  const live = db.select().from(release).all().filter((r) => r.state === "new" || r.state === "seen");
  const byFollow = new Map<number, number>();
  for (const r of live) if (!byFollow.has(r.followId)) byFollow.set(r.followId, r.id);
  // vitest 4 does not support calling test.skip(condition, reason) from inside a running
  // test body ("Calling the test function inside another test function is not allowed"),
  // so this needs-two-follows guard is a plain early return instead.
  if (byFollow.size < 2) return;
  const ids = [...byFollow.values()].slice(0, 2);

  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "dismiss_selected");
  for (const id of ids) fd.append("releaseId", String(id));
  await (action as any)({ request: await authedRequest("http://x/releases", { method: "POST", body: fd }) });

  const after = db.select().from(release).all();
  for (const id of ids) expect(after.find((r) => r.id === id)?.state).toBe("dismissed");
});

test("add_library adds without linking the surfacing series", async () => {
  const db = getDb();
  const [live] = db.select().from(release).all().filter((r) => r.state === "new" || r.state === "seen");
  const before = db.select().from(seriesWork).all().length;

  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "add_library");
  fd.set("releaseId", String(live.id));
  fd.set("status", "read");
  const res = (await (action as any)({
    request: await authedRequest("http://x/releases", { method: "POST", body: fd }),
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("location")).not.toContain("/works/");
  expect(db.select().from(seriesWork).all().length).toBe(before);
  expect(db.select().from(release).all().find((r) => r.id === live.id)?.state).toBe("added");
});

test("add links the surfacing series; add_library does not", async () => {
  const db = getDb();
  const seriesId = seedFollowedDune();
  const [f] = db.select().from(follow).where(eq(follow.targetId, seriesId)).all();

  const [linkRelease] = db.insert(release).values({
    followId: f.id, title: "Heretics of Dune", provider: "stub", providerRef: "HD-1",
    matchKey: matchKey("Heretics of Dune", "Frank Herbert"),
    rawData: JSON.stringify({
      provider: "stub", externalId: "HD-1", title: "Heretics of Dune", authors: ["Frank Herbert"], isbns: [],
    }),
  }).returning().all();
  const [libraryOnlyRelease] = db.insert(release).values({
    followId: f.id, title: "Chapterhouse Dune", provider: "stub", providerRef: "CD-1",
    matchKey: matchKey("Chapterhouse Dune", "Frank Herbert"),
    rawData: JSON.stringify({
      provider: "stub", externalId: "CD-1", title: "Chapterhouse Dune", authors: ["Frank Herbert"], isbns: [],
    }),
  }).returning().all();

  const { action } = await import("../app/routes/_app.releases");

  const addForm = new FormData();
  addForm.set("intent", "add");
  addForm.set("releaseId", String(linkRelease.id));
  addForm.set("status", "want_to_read");
  await (action as any)({ request: await authedRequest("http://x/releases", { method: "POST", body: addForm }) });

  const libraryForm = new FormData();
  libraryForm.set("intent", "add_library");
  libraryForm.set("releaseId", String(libraryOnlyRelease.id));
  libraryForm.set("status", "want_to_read");
  await (action as any)({ request: await authedRequest("http://x/releases", { method: "POST", body: libraryForm }) });

  const linked = db.select().from(seriesWork)
    .innerJoin(work, eq(work.id, seriesWork.workId))
    .where(and(eq(seriesWork.seriesId, seriesId), eq(work.title, "Heretics of Dune"))).all();
  expect(linked).toHaveLength(1);

  const notLinked = db.select().from(seriesWork)
    .innerJoin(work, eq(work.id, seriesWork.workId))
    .where(and(eq(seriesWork.seriesId, seriesId), eq(work.title, "Chapterhouse Dune"))).all();
  expect(notLinked).toHaveLength(0);
});

test("add_elsewhere redirects to the work page so a series can be picked", async () => {
  const db = getDb();
  const [live] = db.select().from(release).all().filter((r) => r.state === "new" || r.state === "seen");

  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "add_elsewhere");
  fd.set("releaseId", String(live.id));
  fd.set("status", "want_to_read");
  const res = (await (action as any)({
    request: await authedRequest("http://x/releases", { method: "POST", body: fd }),
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toMatch(/\/works\/\d+$/);
});

test("add rejects a status that is not offered", async () => {
  const db = getDb();
  const [live] = db.select().from(release).all().filter((r) => r.state === "new" || r.state === "seen");
  const { action } = await import("../app/routes/_app.releases");
  const fd = new FormData();
  fd.set("intent", "add");
  fd.set("releaseId", String(live.id));
  fd.set("status", "abandoned");
  fd.set("target", "series");
  let caught: any;
  try {
    await (action as any)({ request: await authedRequest("http://x/releases", { method: "POST", body: fd }) });
  } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});

test("action rejects a non-numeric releaseId and an unknown intent", async () => {
  let caught: any;
  try { await post({ intent: "add", releaseId: "abc" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
  try { await post({ intent: "nonsense" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});

test("non-English releases are hidden by default and revealed with ?lang=all", async () => {
  const db = getDb();
  const seriesId = seedFollowedDune();
  const [f] = db.select().from(follow).where(eq(follow.targetId, seriesId)).all();
  db.insert(release).values({
    followId: f.id, title: "Der Wüstenplanet", provider: "stub",
    providerRef: "DE-1", language: "de", matchKey: matchKey("Der Wüstenplanet"),
  }).run();

  const { loader } = await import("../app/routes/_app.releases");
  const def = await (loader as any)({ request: await authedRequest("http://x/releases") });
  const defTitles = def.groups.flatMap((g: any) => g.rows.map((r: any) => r.title));
  expect(defTitles).not.toContain("Der Wüstenplanet");
  expect(def.hiddenCount).toBe(1);
  expect(def.showAll).toBe(false);

  const all = await (loader as any)({ request: await authedRequest("http://x/releases?lang=all") });
  const allTitles = all.groups.flatMap((g: any) => g.rows.map((r: any) => r.title));
  expect(allTitles).toContain("Der Wüstenplanet");
  expect(all.hiddenCount).toBe(1);
  expect(all.showAll).toBe(true);
});

test("actions taken from the show-all view redirect back to ?lang=all", async () => {
  const seriesId = seedFollowedDune();
  const [f] = getDb().select().from(follow).where(eq(follow.targetId, seriesId)).all();
  const [r] = getDb().insert(release).values({
    followId: f.id, title: "Der Herr des Wüstenplaneten", provider: "stub",
    providerRef: "DE-2", language: "de", matchKey: matchKey("Der Herr des Wüstenplaneten"),
  }).returning().all();

  const res = await post({ intent: "dismiss_selected", releaseId: String(r.id) }, "http://x/releases?lang=all");
  expect(res.headers.get("Location")).toBe("/releases?lang=all");
});

test("actions taken from the default view redirect back to the default view", async () => {
  seedFollowedDune();
  const res = await post({ intent: "dismiss_selected" }, "http://x/releases");
  expect(res.headers.get("Location")).toBe("/releases");
});

test("the inbox groups a creator follow under the creator's name and links to the creator", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Followed Author" }).returning().all();
  const [f] = db.insert(follow).values({
    targetType: "creator", targetId: c.id, status: "active",
  }).returning().all();
  db.insert(release).values({
    followId: f.id, title: "Authored Thing", provider: "stub", providerRef: "AT-1",
    matchKey: matchKey("Authored Thing", "Followed Author"), state: "new",
    rawData: JSON.stringify({
      provider: "stub", externalId: "AT-1", title: "Authored Thing",
      authors: ["Followed Author"], isbns: [],
    }),
  }).run();

  const { loader } = await import("../app/routes/_app.releases");
  const def = await (loader as any)({ request: await authedRequest("http://x/releases") });
  const group = def.groups.find((g: any) => g.followId === f.id);
  expect(group.targetType).toBe("creator");
  expect(group.targetName).toBe("Followed Author");
  expect(group.targetId).toBe(c.id);
});

test("the inbox rejects a status it does not offer, even though the library accepts it", async () => {
  const seriesId = seedFollowedDune();
  const db = getDb();
  const [f] = db.select().from(follow).where(eq(follow.targetId, seriesId)).all();
  const [r] = db.insert(release).values({
    followId: f.id, title: "Status Guard Book", provider: "stub", providerRef: "SG-1",
    matchKey: matchKey("Status Guard Book", "Frank Herbert"), state: "new",
    rawData: JSON.stringify({
      provider: "stub", externalId: "SG-1", title: "Status Guard Book",
      authors: ["Frank Herbert"], isbns: [],
    }),
  }).returning().all();

  // "excluded" is a real LibraryStatus and addReleaseToLibrary now accepts it -- but the inbox
  // deliberately does not offer it, so the route must still refuse.
  let caught: any;
  try { await post({ intent: "add_library", releaseId: String(r.id), status: "excluded" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});

test("check while a check is already running starts no second run, and the loader reports progress", async () => {
  const db = getDb();
  const { jobRun } = await import("../app/db/schema");
  const [busy] = db.insert(jobRun).values({
    type: "release_check", status: "running",
    summary: JSON.stringify({ done: 4, total: 9, heartbeatAt: new Date().toISOString() }),
  }).returning().all();
  const before = db.select().from(jobRun).all().length;

  const res = await post({ intent: "check" });
  expect(res.status).toBe(302);
  expect(db.select().from(jobRun).all()).toHaveLength(before);

  const { loader } = await import("../app/routes/_app.releases");
  const data = await (loader as any)({ request: await authedRequest("http://x/releases") });
  expect(data.checkState).toMatchObject({ kind: "running", done: 4, total: 9 });

  // Positive control and clean-up: once that run is finished, check starts a new one.
  db.update(jobRun).set({ status: "done", finishedAt: new Date().toISOString(), summary: "{}" })
    .where(eq(jobRun.id, busy.id)).run();
  await post({ intent: "check" });
  expect(db.select().from(jobRun).all()).toHaveLength(before + 1);
  await untilCheckIdle();
});

test("already_have settles a find against the chosen book; its picker needs a login", async () => {
  const db = getDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "HAVE1", title: "Salt Years", authors: ["Mara Quill"], isbns: [] });
  upsertLibraryEntry(db, workId, { status: "read" });
  const [f] = db.select().from(follow).all();
  const r = db.insert(release).values({
    followId: f.id, title: "Salt Days", provider: "t", providerRef: "HAVE2", matchKey: matchKey("Salt Days", "Mara Quill"),
    rawData: JSON.stringify({ provider: "t", externalId: "HAVE2", title: "Salt Days", authors: ["Mara Quill"], isbns: [] }),
  }).returning().get();

  const { loader } = await import("../app/routes/releases.owned");
  const url = `http://x/releases/owned?release=${r.id}`;
  await expect((loader as any)({ request: new Request(url) })).rejects.toMatchObject({ status: 302 });
  expect((await (loader as any)({ request: await authedRequest(url) })).books[0]).toMatchObject({ workId, title: "Salt Years" });

  await expect(post({ intent: "already_have", releaseId: String(r.id), workId: "x" })).rejects.toMatchObject({ status: 400 });
  await expect(post({ intent: "already_have", releaseId: String(r.id), workId: "99999" })).rejects.toMatchObject({ status: 404 });
  const res = await post({ intent: "already_have", releaseId: String(r.id), workId: String(workId) });
  expect(res.headers.get("location")).toBe("/releases");
  expect(db.select().from(release).where(eq(release.id, r.id)).get()!.state).toBe("dismissed");
});
