import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { getSeriesFollow } from "../app/lib/follows.server";
import { mergeSeries, pendingUndoForTarget, undoLastMerge } from "../app/lib/series.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

test("series loader tolerates non-numeric id", async () => {
  const { loader } = await import("../app/routes/_app.series_.$id");
  const result = await (loader as any)({
    request: await authedRequest("http://x/series/abc"),
    params: { id: "abc" },
  });
  expect(result.seriesName).toBe("(unknown)");
  expect(result.works).toEqual([]);
});

test("series loader tolerates unknown numeric id", async () => {
  const { loader } = await import("../app/routes/_app.series_.$id");
  const result = await (loader as any)({
    request: await authedRequest("http://x/series/999999"),
    params: { id: "999999" },
  });
  expect(result.seriesName).toBe("(unknown)");
  expect(result.works).toEqual([]);
  expect(result.lastReadWorkId).toBe(null);
  expect(result.nextUnreadWorkId).toBe(null);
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
  await post("dropped");
  expect(getSeriesFollow(db, s.id)?.status).toBe("dropped");
  let caught: any;
  try { await post("nonsense"); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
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
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/series/${target.id}`, { method: "POST", body: form }),
      params: { id: String(target.id) },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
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
