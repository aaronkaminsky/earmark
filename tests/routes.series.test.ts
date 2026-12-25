import bcrypt from "bcryptjs";
import { answersFor, keepPosition, markUnlistedOk } from "../app/lib/series-answers.server";
import { beforeAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { follow, release, series, seriesWork, work } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { getSeriesFollow, setSeriesFollowStatus } from "../app/lib/follows.server";
import { mergeSeries, pendingUndoForTarget, undoLastMerge } from "../app/lib/series.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

test.each(["abc", "999999"])("the page of a series that isn't there (%s) is a 404", async (id) => {
  const { loader } = await import("../app/routes/_app.series_.$id");
  const caught = await (loader as any)({ request: await authedRequest(`http://x/series/${id}`), params: { id } })
    .catch((e: unknown) => e);
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("deleting a series says not found only when it is, and lets any other failure through", async () => {
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Delete Fails" }).returning().all();
  const { action } = await import("../app/routes/_app.series_.$id");
  const del = async (id: number, intent = "delete_series") => {
    const form = new FormData();
    form.set("intent", intent);
    form.set("targetId", "999999");
    return (action as any)({ request: await authedRequest(`http://x/series/${id}`, { method: "POST", body: form }), params: { id: String(id) } })
      .catch((e: unknown) => e);
  };
  expect((await del(999999)).status).toBe(404);
  expect((await del(s.id, "merge")).status).toBe(404);
  db.$client.exec("CREATE TEMP TRIGGER boom BEFORE DELETE ON main.series BEGIN SELECT RAISE(ABORT, 'disk trouble'); END");
  try {
    const failed = await del(s.id);
    expect(failed).not.toBeInstanceOf(Response);
    expect(String(failed)).toContain("disk trouble");
  } finally {
    db.$client.exec("DROP TRIGGER boom");
  }
});

test("merge action folds current series into target and redirects", async () => {
  const db = getDb();
  const mk = (ext: string, title: string, seriesName: string) =>
    ingestCandidate(db, { provider: "t", externalId: ext, title, authors: [], isbns: [], seriesName });
  mk("R1", "Storm Front", "Dresden A");
  mk("R2", "Cold Days", "Dresden B");
  const all = db.select().from(series).all();
  const a = all.find((s) => s.name === "Dresden A")!;
  const b = all.find((s) => s.name === "Dresden B")!;
  const form = new FormData();
  form.set("intent", "merge");
  form.set("targetId", String(a.id));
  const { action } = await import("../app/routes/_app.series_.$id");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${b.id}`, { method: "POST", body: form }),
    params: { id: String(b.id) },
  })) as Response;
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${a.id}`);
  expect(db.select().from(series).all().map((s) => s.name)).not.toContain("Dresden B");
});

test("merge action with missing targetId 400s", async () => {
  const db = getDb();
  const mk = (ext: string, title: string, seriesName: string) =>
    ingestCandidate(db, { provider: "t", externalId: ext, title, authors: [], isbns: [], seriesName });
  mk("TEST1", "Test Book 1", "Test Series A");
  mk("TEST2", "Test Book 2", "Test Series B");
  const all = db.select().from(series).all();
  const b = all.find((s) => s.name === "Test Series B")!;

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "merge");
  // NOT setting targetId - should 400
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${b.id}`, { method: "POST", body: form }),
      params: { id: String(b.id) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("follow intent creates and updates a series follow", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "F1", title: "Follow Test Book", authors: [], isbns: [], seriesName: "Dresden Follow" });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Dresden Follow");
  const { action } = await import("../app/routes/_app.series_.$id");
  const post = async (status: string) => {
    const form = new FormData();
    form.set("intent", "follow");
    form.set("status", status);
    return (await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    })) as Response;
  };
  const res = await post("active");
  expect(res.status).toBe(302);
  expect(getSeriesFollow(db, s.id)?.status).toBe("active");
  await post("archived");
  expect(getSeriesFollow(db, s.id)?.status).toBe("archived");
  let caught: any;
  try { await post("nonsense"); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});

test("archiving then resuming a follow preserves its check time and releases", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "AR1", title: "Round Trip Book", authors: [], isbns: [], seriesName: "Round Trip" });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Round Trip");
  setSeriesFollowStatus(db, s.id, "active");
  const before = getSeriesFollow(db, s.id)!;
  db.update(follow).set({ lastCheckedAt: "2026-08-23T22:26:19.339Z" }).where(eq(follow.id, before.id)).run();
  db.insert(release).values({
    followId: before.id, title: "A candidate", provider: "t", providerRef: "rt1",
  }).run();

  const { action } = await import("../app/routes/_app.series_.$id");
  const post = async (status: string) => {
    const form = new FormData();
    form.set("intent", "follow");
    form.set("status", status);
    return (await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    })) as Response;
  };

  await post("archived");
  expect(getSeriesFollow(db, s.id)?.status).toBe("archived");
  await post("active");

  const after = getSeriesFollow(db, s.id)!;
  expect(after.id).toBe(before.id);
  expect(after.status).toBe("active");
  expect(after.lastCheckedAt).toBe("2026-08-23T22:26:19.339Z");
  expect(db.select().from(release).all().filter((r) => r.followId === before.id)).toHaveLength(1);
});

test("rename succeeds and updates the series", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "RN1", title: "Rename Book", authors: [], isbns: [], seriesName: "Old Name" });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Old Name");
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "rename");
  form.set("name", "New Name");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}`);
  expect(db.select().from(series).where(eq(series.id, s.id)).all()[0].name).toBe("New Name");
});

test("rename to a name already used by another series of the same type 400s", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "RN2", title: "Book A", authors: [], isbns: [], seriesName: "Taken Name" });
  ingestCandidate(db, { provider: "t", externalId: "RN3", title: "Book B", authors: [], isbns: [], seriesName: "Rename Me" });
  const all = db.select().from(series).all();
  const target = all.find((x) => x.name === "Rename Me")!;
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "rename");
  form.set("name", "Taken Name");
  const rename = async () => (action as any)({
    request: await authedRequest(`http://x/series/${target.id}`, { method: "POST", body: form }),
    params: { id: String(target.id) },
  });
  const res = await rename();
  expect(res.init.status).toBe(400);
  expect(res.data.rename).toEqual({
    error: 'Another series is already called "Taken Name".', name: "Taken Name",
    taken: { id: all.find((x) => x.name === "Taken Name")!.id, name: "Taken Name" },
  });
  form.set("name", " ");
  const empty = await rename();
  expect(empty.init.status).toBe(400);
  expect(empty.data.rename).toEqual({ error: "Enter a name.", name: " " });
  expect(db.select().from(series).where(eq(series.id, target.id)).all()[0].name).toBe("Rename Me");
});

test("series page offers and performs undo after a merge", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "UM1", title: "Undo Merge Book", authors: [], isbns: [], seriesName: "Undo Merge Source" });
  ingestCandidate(db, { provider: "t", externalId: "UM2", title: "Undo Merge Book 2", authors: [], isbns: [], seriesName: "Undo Merge Target" });
  const all = db.select().from(series).all();
  const source = all.find((x) => x.name === "Undo Merge Source")!;
  const target = all.find((x) => x.name === "Undo Merge Target")!;

  mergeSeries(db, target.id, source.id);

  const { loader, action } = await import("../app/routes/_app.series_.$id");
  const loaded = await (loader as any)({
    request: await authedRequest(`http://x/series/${target.id}`),
    params: { id: String(target.id) },
  });
  expect(loaded.pendingUndo).toBe("Undo Merge Source");

  const form = new FormData();
  form.set("intent", "undo_merge");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${target.id}`, { method: "POST", body: form }),
    params: { id: String(target.id) },
  })) as Response;
  expect(res.status).toBe(302);
  expect(pendingUndoForTarget(db, target.id)).toBeNull();
  const restoredNames = db.select().from(series).all().map((s) => s.name);
  expect(restoredNames).toContain("Undo Merge Source");
});

test("undo_merge 400s when there is nothing pending for this series", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "UM3", title: "No Undo Book", authors: [], isbns: [], seriesName: "No Undo Series" });
  const [s] = db.select().from(series).all().filter((x) => x.name === "No Undo Series");
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "undo_merge");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("remove_work drops a book from the series and redirects back to it", async () => {
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "RW1", title: "Bantam Book", authors: [], isbns: [], seriesName: "A Bantam Spectra",
  });
  const [s] = db.select().from(series).all().filter((x) => x.name === "A Bantam Spectra");
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "remove_work");
  form.set("workId", String(workId));
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}`);

  const { loader } = await import("../app/routes/_app.series_.$id");
  const loaded = await (loader as any)({
    request: await authedRequest(`http://x/series/${s.id}`),
    params: { id: String(s.id) },
  });
  expect(loaded.works).toHaveLength(0);
  expect(db.select().from(work).where(eq(work.id, workId)).all()).toHaveLength(1);
});

test("remove_work rejects a non-numeric workId with 400", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "RW2", title: "Bad Remove", authors: [], isbns: [], seriesName: "Bad Remove Series" });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Bad Remove Series");
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "remove_work");
  form.set("workId", "not-a-number");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("delete_series removes the series, keeps its books, and redirects to the series list", async () => {
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "DS1", title: "Imprint Book", authors: [], isbns: [], seriesName: "A Bantam Spectra Imprint",
  });
  const [s] = db.select().from(series).all().filter((x) => x.name === "A Bantam Spectra Imprint");

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "delete_series");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/series");

  expect(db.select().from(series).where(eq(series.id, s.id)).all()).toHaveLength(0);
  expect(db.select().from(work).where(eq(work.id, workId)).all()).toHaveLength(1);
});

test("delete_series 404s for an unknown series id", async () => {
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "delete_series");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/999999", { method: "POST", body: form }),
      params: { id: "999999" },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("remove_work 404s for an unknown series id instead of silently no-oping", async () => {
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "remove_work");
  form.set("workId", "1");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/999999", { method: "POST", body: form }),
      params: { id: "999999" },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("set_position updates a work's position and redirects back to the series", async () => {
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "SP1", title: "Reorder Me", authors: [], isbns: [], seriesName: "Reorder Series",
  });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Reorder Series");
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "set_position");
  form.set("workId", String(workId));
  form.set("position", "1.5");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}`);

  const [link] = db.select().from(seriesWork)
    .where(eq(seriesWork.workId, workId)).all();
  expect(link.position).toBe(1.5);
});

test("set_position with an empty value clears the position", async () => {
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "SP2", title: "Clear Me", authors: [], isbns: [],
    seriesName: "Clear Series", seriesPosition: 3,
  });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Clear Series");
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "set_position");
  form.set("workId", String(workId));
  form.set("position", "");
  await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  });

  const [link] = db.select().from(seriesWork).where(eq(seriesWork.workId, workId)).all();
  expect(link.position).toBeNull();
});

test("set_position rejects a non-numeric position with 400", async () => {
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "SP3", title: "Bad Position", authors: [], isbns: [], seriesName: "Bad Position Series",
  });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Bad Position Series");
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "set_position");
  form.set("workId", String(workId));
  form.set("position", "not-a-number");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("set_position 404s for an unknown series id", async () => {
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "set_position");
  form.set("workId", "1");
  form.set("position", "1");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/999999", { method: "POST", body: form }),
      params: { id: "999999" },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("series loader searches addable works by author and filters merge targets by name", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "PK1", title: "Picker Book One", authors: ["Picker Author"], isbns: [], seriesName: "Picker Series" });
  ingestCandidate(db, { provider: "t", externalId: "PK2", title: "Picker Book Two", authors: ["Picker Author"], isbns: [] });
  ingestCandidate(db, { provider: "t", externalId: "PK3", title: "Merge Target Book", authors: ["Other Author"], isbns: [], seriesName: "Mergeable Target" });
  const [s] = db.select().from(series).where(eq(series.name, "Picker Series")).all();

  const { loader } = await import("../app/routes/_app.series_.$id");
  const load = async (qs: string) =>
    (loader as any)({ request: await authedRequest(`http://x/series/${s.id}${qs}`), params: { id: String(s.id) } });

  const bare = await load("");
  expect(bare.addableWorks).toEqual([]);

  const searched = await load("?addAuthor=Picker");
  expect(searched.addableWorks.map((w: any) => w.title)).toEqual(["Picker Book Two"]);
  expect(searched.addableWorks[0].authorName).toBe("Picker Author");

  const wildcard = await load("?addAuthor=%25");
  expect(wildcard.addableWorks).toEqual([]);

  const merges = await load("?mergeQ=Mergeable");
  expect(merges.otherSeries.map((x: any) => x.name)).toEqual(["Mergeable Target"]);
  expect(merges.otherSeries.map((x: any) => x.name)).not.toContain("Picker Series");
});

function batchSeriesFixture(name: string, titles: string[]) {
  const db = getDb();
  const [s] = db.insert(series).values({ name, mediaType: "book" }).returning().all();
  const ids = titles.map(
    (title) => db.insert(work).values({ title, mediaType: "book" }).returning().all()[0].id,
  );
  return { db, s, ids };
}

test("add_works links every selected work and keeps the search in the redirect", async () => {
  const { db, s, ids } = batchSeriesFixture("Batch Add Series", ["Batch One", "Batch Two"]);
  const form = new FormData();
  form.set("intent", "add_works");
  for (const id of ids) form.append("workId", String(id));
  form.set("addAuthor", "Kusaka");

  const { action } = await import("../app/routes/_app.series_.$id");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}?addAuthor=Kusaka`);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, s.id)).all()).toHaveLength(2);
});

test("add_works takes books and films together, and the series is then Mixed", async () => {
  const { db, s, ids } = batchSeriesFixture("Batch Mixed Series", ["Good Book"]);
  const [film] = db.insert(work).values({ title: "Batch Film", mediaType: "movie" }).returning().all();
  const { action, loader } = await import("../app/routes/_app.series_.$id");
  const send = async (fields: [string, string][]) => {
    const form = new FormData();
    for (const [k, v] of fields) form.append(k, v);
    return (action as any)({ request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }), params: { id: String(s.id) } });
  };
  const type = async () => {
    const d = await (loader as any)({ request: await authedRequest(`http://x/series/${s.id}`), params: { id: String(s.id) } });
    return [d.mediaType, d.typeOwn, d.automaticType];
  };
  await send([["intent", "add_works"], ["workId", String(ids[0])], ["workId", String(film.id)]]);
  expect(await type()).toEqual(["mixed", false, "mixed"]);
  expect(await send([["intent", "set_type"], ["type", "book"]])).toEqual({ ok: true });
  expect(await type()).toEqual(["book", true, "mixed"]);
  await send([["intent", "set_type"], ["type", ""]]);
  expect(await type()).toEqual(["mixed", false, "mixed"]);
  await expect(send([["intent", "set_type"], ["type", "opera"]])).rejects.toMatchObject({ status: 400 });
});

test("add_works 404s when one selected work does not exist", async () => {
  const { db, s, ids } = batchSeriesFixture("Batch Ghost Series", ["Extant Book"]);

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_works");
  form.append("workId", String(ids[0]));
  form.append("workId", "999999");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    });
  } catch (e) { caught = e; }

  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, s.id)).all()).toHaveLength(0);
});

test("add_works rejects a non-integer work id", async () => {
  const { s } = batchSeriesFixture("Batch Junk Series", []);

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_works");
  form.append("workId", "not-a-number");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    });
  } catch (e) { caught = e; }

  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("add_works with nothing selected redirects back without changing anything", async () => {
  const { db, s } = batchSeriesFixture("Batch Empty Series", []);

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_works");
  form.set("addAuthor", "Lemire");
  form.set("mergeQ", "Descender");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}?addAuthor=Lemire&mergeQ=Descender`);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, s.id)).all()).toHaveLength(0);
});

test("add_works 404s for an unknown series id", async () => {
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_works");
  form.append("workId", "1");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest("http://x/series/999999", { method: "POST", body: form }),
      params: { id: "999999" },
    });
  } catch (e) { caught = e; }

  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("add_works dedupes a repeated workId into a single insert", async () => {
  const { db, s, ids } = batchSeriesFixture("Batch Dupe Series", ["Dupe Book"]);

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_works");
  form.append("workId", String(ids[0]));
  form.append("workId", String(ids[0]));
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, s.id)).all()).toHaveLength(1);
});

test("find_missing follows the series, records candidates, and redirects back", async () => {
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Find Missing Series", mediaType: "book" }).returning().all();
  const { workId } = ingestCandidate(db, {
    provider: "test", externalId: "anchor-1", title: "Anchor Book", authors: ["Frank Herbert"], isbns: [],
  });
  db.insert(seriesWork).values({ seriesId: s.id, workId }).run();

  const { getSeriesFollow } = await import("../app/lib/follows.server");
  expect(getSeriesFollow(db, s.id)).toBeNull();

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "find_missing");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  })) as Response;

  expect(res.status).toBe(302);
  // The follow did not exist beforehand, so the page announces that it now watches this series.
  expect(res.headers.get("Location")).toBe(`/series/${s.id}?nowWatching=1`);
  expect(getSeriesFollow(db, s.id)?.status).toBe("active");
  const { seriesCandidates } = await import("../app/lib/releases.server");
  expect(seriesCandidates(db, s.id).length).toBeGreaterThan(0);
});

test("add_candidates rejects a release id from another series and writes nothing", async () => {
  const db = getDb();
  const [mine] = db.insert(series).values({ name: "Mine Series", mediaType: "book" }).returning().all();
  const [theirs] = db.insert(series).values({ name: "Theirs Series", mediaType: "book" }).returning().all();
  const { setSeriesFollowStatus } = await import("../app/lib/follows.server");
  setSeriesFollowStatus(db, mine.id, "active");
  setSeriesFollowStatus(db, theirs.id, "active");
  const { getSeriesFollow } = await import("../app/lib/follows.server");
  const theirFollow = getSeriesFollow(db, theirs.id)!;
  const { release } = await import("../app/db/schema");
  const [foreign] = db.insert(release).values({
    followId: theirFollow.id, title: "Not Yours", provider: "stub", providerRef: "NY1",
    rawData: JSON.stringify({ provider: "stub", externalId: "NY1", title: "Not Yours", authors: [], isbns: [] }),
  }).returning().all();

  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_candidates");
  form.append("releaseId", String(foreign.id));
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${mine.id}`, { method: "POST", body: form }),
      params: { id: String(mine.id) },
    });
  } catch (e) { caught = e; }

  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
  expect(db.select().from(release).where(eq(release.id, foreign.id)).all()[0].state).toBe("new");
});

test("add_candidates and dismiss_candidates with nothing selected are no-ops", async () => {
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Empty Select Series", mediaType: "book" }).returning().all();
  const { action } = await import("../app/routes/_app.series_.$id");
  for (const intent of ["add_candidates", "dismiss_candidates"]) {
    const form = new FormData();
    form.set("intent", intent);
    const res = (await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    })) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(`/series/${s.id}`);
  }
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, s.id)).all()).toHaveLength(0);
});

test("add_candidates rejects a non-integer release id", async () => {
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Junk Release Series", mediaType: "book" }).returning().all();
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "add_candidates");
  form.append("releaseId", "not-a-number");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
      params: { id: String(s.id) },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("the series loader parses findUnavailable and reports the configured providers", async () => {
  const { loader } = await import("../app/routes/_app.series_.$id");
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Outage Parse Series", mediaType: "book" }).returning().all();
  const result = await (loader as any)({
    request: await authedRequest(`http://x/series/${s.id}?findUnavailable=googlebooks:174`),
    params: { id: String(s.id) },
  });
  expect(result.findUnavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 174_000 }]);
  expect(result.providerNames.length).toBeGreaterThan(0);
});

test("the series loader drops a malformed findUnavailable", async () => {
  const { loader } = await import("../app/routes/_app.series_.$id");
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Outage Junk Series", mediaType: "book" }).returning().all();
  const result = await (loader as any)({
    request: await authedRequest(`http://x/series/${s.id}?findUnavailable=%3Cscript%3E:5`),
    params: { id: String(s.id) },
  });
  expect(result.findUnavailable).toEqual([]);
});

async function setKind(seriesId: number, workId: number, kind: string) {
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "set_kind");
  form.set("workId", String(workId));
  form.set("kind", kind);
  return (action as any)({
    request: await authedRequest(`http://x/series/${seriesId}`, { method: "POST", body: form }),
    params: { id: String(seriesId) },
  }) as Promise<Response>;
}

test("set_kind stores a kind, leaves the position, and an empty value clears it", async () => {
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "SK1", title: "Kind Me", authors: [], isbns: [], seriesName: "Kind Series", seriesPosition: 4,
  });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Kind Series");
  const res = await setKind(s.id, workId, "stories");
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${s.id}`);
  const link = () => db.select().from(seriesWork).where(eq(seriesWork.workId, workId)).get()!;
  expect(link().kind).toBe("stories");
  expect(link().position).toBe(4);
  await setKind(s.id, workId, "");
  expect(link().kind).toBeNull();
  expect(link().position).toBe(4);
});

test("set_kind rejects an unknown kind with 400 and changes nothing", async () => {
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "SK2", title: "Bad Kind", authors: [], isbns: [], seriesName: "Bad Kind Series",
  });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Bad Kind Series");
  await expect(setKind(s.id, workId, "bogus")).rejects.toMatchObject({ status: 400 });
  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, workId)).get()!.kind).toBeNull();
});

test("the unmatched series page groups books by kind, with a kind select on each edit row", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createRoutesStub } = await import("react-router");
  const { createElement } = await import("react");
  const route = await import("../app/routes/_app.series_.$id");
  const w = (workId: number, title: string, position: number | null, kind: string | null) =>
    ({ workId, title, position, kind, status: null, coverUrl: null });
  const data = {
    seriesName: "Kinds Page", mediaType: "book", works: [
      w(1, "Core One", 1, null), w(2, "Odd Tale", null, "stories"), w(3, "Core Two", null, "main"), w(4, "Wider Thing", 2, "other"),
    ],
    lastReadWorkId: null, nextUnreadWorkId: null, alsoNext: { workId: 2, kind: "stories" },
    standing: { readUpTo: null, next: { title: "Odd Tale", groupName: "Short stories & novellas" }, waitingFor: null },
    addAuthor: "", mergeQ: "", otherSeries: [], addableWorks: [], follow: null, pendingUndo: null, candidates: [],
    nowWatching: false, findError: false, findUnavailable: [], providerNames: [], hardcover: null,
    hardcoverAuthRejected: false, hardcoverError: null, compare: null, compareLoadable: false, compareError: null,
  };
  const Stub = createRoutesStub([{ id: "series", path: "/series/:id", Component: route.default as any, loader: () => data }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: ["/series/1"], hydrationData: { loaderData: { series: data } } }));
  const at = (s: string) => html.indexOf(s);
  const h = (t: string) => at(`dark:text-gray-100">${t}</h3>`);
  expect(h("Main series")).toBeGreaterThan(-1);
  expect(h("Main series")).toBeLessThan(h("Short stories &amp; novellas"));
  expect(h("Short stories &amp; novellas")).toBeLessThan(h("Other books in this world"));
  expect(h("Main series")).toBeLessThan(at("Core Two"));
  expect(at("Core Two")).toBeLessThan(h("Short stories &amp; novellas"));
  expect(html).toContain('aria-label="Kind of Odd Tale"');
  expect(html).toMatch(/<option value="stories" selected="">Short story or novella<\/option>/);
  expect(html).toContain('<option value="">Not set</option>');
  // Next up falls to the other group's book, named with its group.
  expect(html).toMatch(/Next up:<\/strong> (<!-- -->)?Odd Tale(<!-- -->)? \(Short stories &amp; novellas\)/);
  // A non-main book with no position is not a gap.
  const row = (workId: number) => {
    const from = html.lastIndexOf("<li", at(`href="/works/${workId}"`));
    return html.slice(from, html.indexOf("</li>", from));
  };
  expect(row(2)).toContain("Odd Tale");
  expect(row(2)).not.toContain("set position");
  // Positive control: a main book with no position is a gap.
  expect(row(3)).toContain("Core Two");
  expect(row(3)).toContain("set position");
});

test("an unmatched series of only unset and main books has no group headings", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createRoutesStub } = await import("react-router");
  const { createElement } = await import("react");
  const route = await import("../app/routes/_app.series_.$id");
  const data = {
    seriesName: "Plain", mediaType: "book",
    works: [{ workId: 1, title: "Only", position: 1, kind: null, status: null, coverUrl: null }],
    lastReadWorkId: null, nextUnreadWorkId: 1, alsoNext: null, standing: { readUpTo: null, next: { title: "Only", groupName: null }, waitingFor: null },
    addAuthor: "", mergeQ: "", otherSeries: [], addableWorks: [], follow: null, pendingUndo: null, candidates: [],
    nowWatching: false, findError: false, findUnavailable: [], providerNames: [], hardcover: null,
    hardcoverAuthRejected: false, hardcoverError: null, compare: null, compareLoadable: false, compareError: null,
  };
  const Stub = createRoutesStub([{ id: "series", path: "/series/:id", Component: route.default as any, loader: () => data }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: ["/series/1"], hydrationData: { loaderData: { series: data } } }));
  expect(html).not.toContain("Main series</h3>");
});

test("the set_kind forms keep the scroll position", async () => {
  const { readFileSync } = await import("node:fs");
  for (const f of ["../app/components/SeriesComparison.tsx"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    const forms = [...src.matchAll(/<Form\b[^>]*>\s*<input type="hidden" name="intent" value="set_kind"/g)];
    expect(forms.length, f).toBeGreaterThan(0);
    for (const m of forms) expect(m[0]).toMatch(/<Form\b[^>]*\bpreventScrollReset\b/);
  }
});

test("remove_work clears the work's kept number and fine answers in that series, not others", async () => {
  const db = getDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "RWA1", title: "Answered Book", authors: [], isbns: [], seriesName: "Answer Series",
  });
  const [s] = db.select().from(series).all().filter((x) => x.name === "Answer Series");
  const other = db.insert(series).values({ name: "Other Answer Series" }).returning().all()[0].id;
  keepPosition(db, s.id, workId, "B1", 3);
  markUnlistedOk(db, s.id, workId);
  keepPosition(db, other, workId, "B1", 3);
  const { action } = await import("../app/routes/_app.series_.$id");
  const form = new FormData();
  form.set("intent", "remove_work");
  form.set("workId", String(workId));
  await (action as any)({
    request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body: form }),
    params: { id: String(s.id) },
  });
  const a = answersFor(db, s.id, [workId]);
  expect(a.kept.size).toBe(0);
  expect(a.ok.size).toBe(0);
  expect(answersFor(db, other, [workId]).kept.size).toBe(1);
});
