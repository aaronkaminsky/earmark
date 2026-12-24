import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { collectionStory, creator, follow, libraryEntry, release, series, work, workCreator } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { creatorDetail } from "../app/lib/creators.server";
import { getCreatorFollow } from "../app/lib/follows.server";
import { matchKey } from "../app/lib/normalize";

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

async function post(id: number, fields: Record<string, string>) {
  const { action } = await import("../app/routes/_app.creators_.$id");
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return (await (action as any)({
    request: await authedRequest(`http://x/creators/${id}`, { method: "POST", body: form }),
    params: { id: String(id) },
  })) as Response;
}

test("creator detail loader returns the creator and their works", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Detail Author" }).returning().all();
  const [w] = db.insert(work).values({ title: "Detail Book" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: c.id }).run();

  const { loader } = await import("../app/routes/_app.creators_.$id");
  const data = await (loader as any)({
    request: await authedRequest(`http://x/creators/${c.id}`), params: { id: String(c.id) },
  });
  expect(data.creator.name).toBe("Detail Author");
  expect(data.creator.works.map((x: any) => x.title)).toEqual(["Detail Book"]);
});

test("creator detail loader 404s on an unknown id", async () => {
  const { loader } = await import("../app/routes/_app.creators_.$id");
  let caught: any;
  try {
    await (loader as any)({ request: await authedRequest("http://x/creators/999999"), params: { id: "999999" } });
  } catch (e) { caught = e; }
  expect(caught.status).toBe(404);
});

test("rename updates the creator and rejects a collision with 400", async () => {
  const db = getDb();
  const [a] = db.insert(creator).values({ name: "Rename Me" }).returning().all();
  db.insert(creator).values({ name: "Taken Name" }).run();

  const ok = await post(a.id, { intent: "rename", name: "Renamed Fine" });
  expect(ok.status).toBe(302);
  expect(creatorDetail(db, a.id)?.name).toBe("Renamed Fine");

  const [taken] = db.select().from(creator).where(eq(creator.name, "Taken Name")).all();
  const res: any = await post(a.id, { intent: "rename", name: "taken name" });
  expect(res.init.status).toBe(400);
  expect(res.data.rename).toEqual({
    error: 'Another creator is already called "Taken Name".', name: "taken name", taken: { id: taken.id, name: "Taken Name" },
  });
  expect(creatorDetail(db, a.id)?.name).toBe("Renamed Fine");
});

test("renaming to nothing asks for a name, and an unknown creator is still a 404", async () => {
  const [a] = getDb().insert(creator).values({ name: "Keeps Name" }).returning().all();
  const res: any = await post(a.id, { intent: "rename", name: "   " });
  expect(res.init.status).toBe(400);
  expect(res.data.rename).toEqual({ error: "Enter a name.", name: "   " });
  expect(creatorDetail(getDb(), a.id)?.name).toBe("Keeps Name");
  const caught: any = await post(999999, { intent: "rename", name: "Nobody" }).catch((e) => e);
  expect(caught.status).toBe(404);
});

test("delete_creator removes a creator with no works and refuses one with works", async () => {
  const db = getDb();
  const [empty] = db.insert(creator).values({ name: "Delete Me" }).returning().all();
  const [busy] = db.insert(creator).values({ name: "Busy Person" }).returning().all();
  const [w] = db.insert(work).values({ title: "Busy Book" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: busy.id }).run();

  const ok = await post(empty.id, { intent: "delete_creator" });
  expect(ok.status).toBe(302);
  expect(ok.headers.get("location")).toBe("/creators");
  expect(creatorDetail(db, empty.id)).toBeNull();

  let caught: any;
  try { await post(busy.id, { intent: "delete_creator" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
  expect(creatorDetail(db, busy.id)).not.toBeNull();
});

test("an unknown intent is a 400", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Intent Test" }).returning().all();
  let caught: any;
  try { await post(c.id, { intent: "nonsense" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});

test("merge_creator folds the picked creator into this one", async () => {
  const db = getDb();
  const [target] = db.insert(creator).values({ name: "Merge Target" }).returning().all();
  const [source] = db.insert(creator).values({ name: "Merge Source" }).returning().all();
  const [w] = db.insert(work).values({ title: "Merged Book" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: source.id, role: "author" }).run();

  const form = new FormData();
  form.set("intent", "merge_creator");
  form.set("sourceId", String(source.id));
  const { action } = await import("../app/routes/_app.creators_.$id");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/creators/${target.id}`, { method: "POST", body: form }),
    params: { id: String(target.id) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe(`/creators/${target.id}`);
  expect(creatorDetail(db, source.id)).toBeNull();
  expect(creatorDetail(db, target.id)?.works.map((x) => x.title)).toEqual(["Merged Book"]);
});

test("merge_creator 404s on an unknown source and 400s on a missing one", async () => {
  const db = getDb();
  const [target] = db.insert(creator).values({ name: "Merge Guard Target" }).returning().all();
  const { action } = await import("../app/routes/_app.creators_.$id");
  const post = async (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return (await (action as any)({
      request: await authedRequest(`http://x/creators/${target.id}`, { method: "POST", body: form }),
      params: { id: String(target.id) },
    })) as Response;
  };

  let notFound: any;
  try { await post({ intent: "merge_creator", sourceId: "999999" }); } catch (e) { notFound = e; }
  expect(notFound.status).toBe(404);

  let bad: any;
  try { await post({ intent: "merge_creator", sourceId: "nonsense" }); } catch (e) { bad = e; }
  expect(bad.status).toBe(400);
});

test("creator detail loader offers merge candidates and honours mergeQ", async () => {
  const db = getDb();
  const [target] = db.insert(creator).values({ name: "Candidate Target" }).returning().all();
  db.insert(creator).values({ name: "Candidate Alpha" }).run();

  const { loader } = await import("../app/routes/_app.creators_.$id");
  const all = await (loader as any)({
    request: await authedRequest(`http://x/creators/${target.id}`), params: { id: String(target.id) },
  });
  expect(all.mergeCandidates.rows.map((r: any) => r.id)).not.toContain(target.id);

  const filtered = await (loader as any)({
    request: await authedRequest(`http://x/creators/${target.id}?mergeQ=Candidate Alpha`),
    params: { id: String(target.id) },
  });
  expect(filtered.mergeCandidates.rows.map((r: any) => r.name)).toEqual(["Candidate Alpha"]);
});

test("follow intent follows, archives, and resumes a creator", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Button Author" }).returning().all();

  const res = await post(c.id, { intent: "follow", status: "active" });
  expect(res.status).toBe(302);
  expect(getCreatorFollow(db, c.id)?.status).toBe("active");

  const { loader } = await import("../app/routes/_app.creators_.$id");
  const def = await (loader as any)({
    request: await authedRequest(`http://x/creators/${c.id}`), params: { id: String(c.id) },
  });
  expect(def.follow?.status).toBe("active");

  await post(c.id, { intent: "follow", status: "archived" });
  expect(getCreatorFollow(db, c.id)?.status).toBe("archived");

  await post(c.id, { intent: "follow", status: "active" });
  expect(getCreatorFollow(db, c.id)?.status).toBe("active");
  expect(db.select().from(follow).all().filter((f) => f.targetType === "creator")).toHaveLength(1);
});

test("follow intent rejects a bad status and an unknown creator", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Guard Author" }).returning().all();

  let bad: any;
  try { await post(c.id, { intent: "follow", status: "nonsense" }); } catch (e) { bad = e; }
  expect(bad.status).toBe(400);

  let notFound: any;
  try { await post(999999, { intent: "follow", status: "active" }); } catch (e) { notFound = e; }
  expect(notFound.status).toBe(404);
});

test("the loader returns this creator's candidates and the filter it was given", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Backlist Author" }).returning().all();
  const [f] = db.insert(follow).values({
    targetType: "creator", targetId: c.id, status: "active",
  }).returning().all();
  for (const title of ["Alpha Book", "Beta Book"]) {
    db.insert(release).values({
      followId: f.id, title, provider: "stub", providerRef: `BK-${title}`,
      matchKey: matchKey(title, "Backlist Author"), state: "seen", origin: "backlist",
      rawData: JSON.stringify({
        provider: "stub", externalId: `BK-${title}`, title,
        authors: ["Backlist Author"], isbns: [],
      }),
    }).run();
  }

  const { loader } = await import("../app/routes/_app.creators_.$id");
  const all = await (loader as any)({
    request: await authedRequest(`http://x/creators/${c.id}`), params: { id: String(c.id) },
  });
  expect(all.candidates.map((r: any) => r.title).sort()).toEqual(["Alpha Book", "Beta Book"]);

  const filtered = await (loader as any)({
    request: await authedRequest(`http://x/creators/${c.id}?backlistQ=alpha`),
    params: { id: String(c.id) },
  });
  expect(filtered.backlistQ).toBe("alpha");
  expect(filtered.candidates.map((r: any) => r.title)).toEqual(["Alpha Book"]);
});

test("dismiss_candidates clears selected rows and rejects another creator's id", async () => {
  const db = getDb();
  const [mine] = db.insert(creator).values({ name: "Mine Author" }).returning().all();
  const [theirs] = db.insert(creator).values({ name: "Theirs Author" }).returning().all();
  const [fm] = db.insert(follow).values({
    targetType: "creator", targetId: mine.id, status: "active",
  }).returning().all();
  const [ft] = db.insert(follow).values({
    targetType: "creator", targetId: theirs.id, status: "active",
  }).returning().all();
  const [rm] = db.insert(release).values({
    followId: fm.id, title: "Mine Book", provider: "stub", providerRef: "MB-1",
    matchKey: matchKey("Mine Book", "Mine Author"), state: "seen", origin: "backlist",
  }).returning().all();
  const [rt] = db.insert(release).values({
    followId: ft.id, title: "Theirs Book", provider: "stub", providerRef: "TB-1",
    matchKey: matchKey("Theirs Book", "Theirs Author"), state: "seen", origin: "backlist",
  }).returning().all();

  // Acting on your own row works.
  await post(mine.id, { intent: "dismiss_candidates", releaseId: String(rm.id) });
  expect(db.select().from(release).all().find((r) => r.id === rm.id)?.state).toBe("dismissed");

  // Acting on someone else's does not, and leaves it untouched.
  let caught: any;
  try { await post(mine.id, { intent: "dismiss_candidates", releaseId: String(rt.id) }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
  expect(db.select().from(release).all().find((r) => r.id === rt.id)?.state).toBe("seen");
});

test("add_backlist adds with a retrospective status and rejects one that is not a status", async () => {
  const db = getDb();
  const [c] = db.insert(creator).values({ name: "Adder Author" }).returning().all();
  const [f] = db.insert(follow).values({
    targetType: "creator", targetId: c.id, status: "active",
  }).returning().all();
  const [r] = db.insert(release).values({
    followId: f.id, title: "Gave Up On This", provider: "stub", providerRef: "GU-1",
    matchKey: matchKey("Gave Up On This", "Adder Author"), state: "seen", origin: "backlist",
    rawData: JSON.stringify({
      provider: "stub", externalId: "GU-1", title: "Gave Up On This",
      authors: ["Adder Author"], isbns: [],
    }),
  }).returning().all();
  // A second, still-pending release: the "nonsense" attempt below must hit it so the allowlist
  // check (which would otherwise exclude `r` once it flips to "added") cannot be what produces
  // the 400 — only the status guard can.
  const [r2] = db.insert(release).values({
    followId: f.id, title: "Also Pending", provider: "stub", providerRef: "GU-2",
    matchKey: matchKey("Also Pending", "Adder Author"), state: "seen", origin: "backlist",
    rawData: JSON.stringify({
      provider: "stub", externalId: "GU-2", title: "Also Pending",
      authors: ["Adder Author"], isbns: [],
    }),
  }).returning().all();

  await post(c.id, { intent: "add_backlist", releaseId: String(r.id), status: "abandoned" });
  const added = db.select().from(release).all().find((x) => x.id === r.id)!;
  expect(added.state).toBe("added");

  let caught: any;
  try { await post(c.id, { intent: "add_backlist", releaseId: String(r2.id), status: "nonsense" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
  expect(db.select().from(release).all().find((x) => x.id === r2.id)?.state).toBe("seen");
});

test("add_selected adds every picked row as want to read, keeps a status already set, and takes only this creator's rows", async () => {
  const db = getDb();
  const [mine, other] = ["Bulk Author", "Other Bulk Author"].map((name) => {
    const [c] = db.insert(creator).values({ name }).returning().all();
    const [f] = db.insert(follow).values({ targetType: "creator", targetId: c.id, status: "active" }).returning().all();
    return { id: c.id, name, followId: f.id };
  });
  const pending = (who: typeof mine, title: string) => db.insert(release).values({
    followId: who.followId, title, provider: "stub", providerRef: title, matchKey: matchKey(title, who.name), state: "seen", origin: "backlist",
    rawData: JSON.stringify({ provider: "stub", externalId: title, title, authors: [who.name], isbns: [] }),
  }).returning().all()[0].id;
  const [one, two, unpicked, theirs] = [pending(mine, "Bulk One"), pending(mine, "Bulk Two"), pending(mine, "Bulk Unpicked"), pending(other, "Bulk Theirs")];
  const owned = ingestCandidate(db, { provider: "stub", externalId: "Bulk Two", title: "Bulk Two", authors: [mine.name], isbns: [] }).workId;
  upsertLibraryEntry(db, owned, { status: "read" });
  const state = (id: number) => db.select().from(release).where(eq(release.id, id)).get()!.state;
  const send = async (ids: number[]) => {
    const { action } = await import("../app/routes/_app.creators_.$id");
    const form = new FormData();
    form.set("intent", "add_selected");
    for (const id of ids) form.append("releaseId", String(id));
    return (action as any)({
      request: await authedRequest(`http://x/creators/${mine.id}`, { method: "POST", body: form }), params: { id: String(mine.id) },
    });
  };

  // One foreign row refuses the whole batch.
  expect((await send([one, theirs]).catch((e) => e)).status).toBe(400);
  expect([one, theirs].map(state)).toEqual(["seen", "seen"]);

  expect((await send([one, two])).status).toBe(302);
  expect([one, two, unpicked].map(state)).toEqual(["added", "added", "seen"]);
  const statusOf = (title: string) => db.select({ s: libraryEntry.status }).from(libraryEntry)
    .innerJoin(work, eq(work.id, libraryEntry.workId)).where(eq(work.title, title)).all();
  expect(statusOf("Bulk One")).toEqual([{ s: "want_to_read" }]);
  expect(statusOf("Bulk Two")).toEqual([{ s: "read" }]);
});

test("the backlist says which row a collection in the library already holds", async () => {
  const db = getDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: "BOX", title: "Story Box", authors: ["Box Author"], isbns: [], seriesName: "Box Saga" });
  upsertLibraryEntry(db, workId, { status: "want_to_read" });
  db.update(work).set({ isCollection: true }).where(eq(work.id, workId)).run();
  const s = db.select().from(series).where(eq(series.name, "Box Saga")).get()!;
  db.insert(collectionStory).values({ collectionWorkId: workId, seriesId: s.id, title: "Held Story", position: 1, createdAt: "2026-12-24" }).run();
  const c = db.select().from(creator).where(eq(creator.name, "Box Author")).get()!;
  const f = db.insert(follow).values({ targetType: "creator", targetId: c.id }).returning().get();
  const add = (title: string) => db.insert(release).values({ followId: f.id, title, provider: "p", providerRef: title,
    matchKey: matchKey(title, "Box Author"), state: "seen", rawData: JSON.stringify({ title, authors: ["Box Author"] }) }).returning().get().id;
  const held = add("Held Story");
  add("Loose Story");
  const { loader } = await import("../app/routes/_app.creators_.$id");
  const data = await (loader as any)({ request: await authedRequest(`http://x/creators/${c.id}`), params: { id: String(c.id) } });
  expect(data.candidates).toHaveLength(2);
  expect(data.collectedIn).toEqual({ [held]: [{ workId, title: "Story Box", status: "want_to_read" }] });
});
