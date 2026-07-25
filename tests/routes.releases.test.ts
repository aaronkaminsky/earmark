import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { follow, libraryEntry, release, series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";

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

function seedFollowedDune() {
  const db = getDb();
  for (const [i, title] of ["Dune", "Dune Messiah"].entries()) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `E${i}`, title, authors: ["Frank Herbert"],
      isbns: [], seriesName: "Dune Chronicles", seriesPosition: i + 1,
    });
    upsertLibraryEntry(db, workId, { status: "read" });
  }
  const s = db.select().from(series).all().find((x) => x.name === "Dune Chronicles")!;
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

test("check → loader lists new releases → seen/dismiss/add lifecycle", async () => {
  const db = getDb();
  seedFollowedDune();
  const res = await post({ intent: "check" });
  expect(res.status).toBe(302);
  const { loader } = await import("../app/routes/_app.releases");
  const data = await (loader as any)({ request: await authedRequest("http://x/releases") });
  const titles = data.rows.map((r: any) => r.title);
  expect(titles).toContain("Children of Dune");
  const target = data.rows.find((r: any) => r.title === "Children of Dune");

  await post({ intent: "seen", releaseId: String(target.id) });
  expect(db.select().from(release).where(eq(release.id, target.id)).all()[0].state).toBe("seen");

  await post({ intent: "add", releaseId: String(target.id) });
  const [r] = db.select().from(release).where(eq(release.id, target.id)).all();
  expect(r.state).toBe("added");
  const entries = db.select().from(libraryEntry).all();
  expect(entries.some((e) => e.status === "want_to_read")).toBe(true);

  const other = data.rows.find((row: any) => row.title !== "Children of Dune");
  if (other) {
    await post({ intent: "dismiss", releaseId: String(other.id) });
    expect(db.select().from(release).where(eq(release.id, other.id)).all()[0].state).toBe("dismissed");
  }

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
    providerRef: "DE-1", language: "de",
  }).run();

  const { loader } = await import("../app/routes/_app.releases");
  const def = await (loader as any)({ request: await authedRequest("http://x/releases") });
  expect(def.rows.some((r: any) => r.title === "Der Wüstenplanet")).toBe(false);
  expect(def.hiddenCount).toBe(1);
  expect(def.showAll).toBe(false);

  const all = await (loader as any)({ request: await authedRequest("http://x/releases?lang=all") });
  expect(all.rows.some((r: any) => r.title === "Der Wüstenplanet")).toBe(true);
  expect(all.hiddenCount).toBe(1);
  expect(all.showAll).toBe(true);
});

test("actions taken from the show-all view redirect back to ?lang=all", async () => {
  const seriesId = seedFollowedDune();
  const [f] = getDb().select().from(follow).where(eq(follow.targetId, seriesId)).all();
  const [r] = getDb().insert(release).values({
    followId: f.id, title: "Der Wüstenplanet", provider: "stub",
    providerRef: "DE-2", language: "de",
  }).returning().all();

  const res = await post({ intent: "dismiss", releaseId: String(r.id) }, "http://x/releases?lang=all");
  expect(res.headers.get("Location")).toBe("/releases?lang=all");
});

test("actions taken from the default view redirect back to the default view", async () => {
  seedFollowedDune();
  const res = await post({ intent: "seen_all" }, "http://x/releases");
  expect(res.headers.get("Location")).toBe("/releases");
});
