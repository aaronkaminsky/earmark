import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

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

async function makeWork() {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const db = getDb();
  return ingestCandidate(db, {
    provider: "t", externalId: "WORKS1", title: "Some Book", authors: ["A"], isbns: [],
  }).workId;
}

let freshCounter = 0;
async function freshWork() {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  return ingestCandidate(getDb(), {
    provider: "t", externalId: `FRESH${++freshCounter}`, title: `Fresh Book ${freshCounter}`, authors: ["A"], isbns: [],
  }).workId;
}

async function post(workId: number, fields: Record<string, string>): Promise<any> {
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return (action as any)({
    request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
    params: { id: String(workId) },
  });
}

async function entryOf(workId: number) {
  const { getDb } = await import("../app/db/client.server");
  const { libraryEntry } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  return getDb().select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all()[0];
}

test("set_status rejects an invalid status with 400 and writes nothing", async () => {
  const workId = await freshWork();
  const res = await post(workId, { intent: "set_status", status: "not_a_status" });
  expect(res.init.status).toBe(400);
  expect(await entryOf(workId)).toBeUndefined();
});

test("set_rating rejects out-of-range and non-integer ratings", async () => {
  const workId = await freshWork();
  expect(await post(workId, { intent: "set_status", status: "read" })).toEqual({ ok: true });
  expect((await post(workId, { intent: "set_rating", rating: "6" })).init.status).toBe(400);
  expect((await post(workId, { intent: "set_rating", rating: "3.5" })).init.status).toBe(400);
});

test("set_status keeps an existing rating and note", async () => {
  const workId = await freshWork();
  await post(workId, { intent: "set_status", status: "read" });
  await post(workId, { intent: "set_rating", rating: "4" });
  await post(workId, { intent: "set_notes", notes: "  loved it  " });
  expect(await post(workId, { intent: "set_status", status: "want_to_read" })).toEqual({ ok: true });
  expect(await entryOf(workId)).toMatchObject({ status: "want_to_read", rating: 4, notes: "loved it", statusOverridden: true });
});

test("set_rating and set_notes keep the status", async () => {
  const workId = await freshWork();
  await post(workId, { intent: "set_status", status: "abandoned" });
  await post(workId, { intent: "set_rating", rating: "2" });
  await post(workId, { intent: "set_notes", notes: "x" });
  expect(await entryOf(workId)).toMatchObject({ status: "abandoned", rating: 2, notes: "x" });
});

test("set_rating with an empty value clears the rating", async () => {
  const workId = await freshWork();
  await post(workId, { intent: "set_status", status: "read" });
  await post(workId, { intent: "set_rating", rating: "4" });
  expect((await entryOf(workId)).rating).toBe(4);
  await post(workId, { intent: "set_rating", rating: "" });
  expect((await entryOf(workId)).rating).toBeNull();
});

test("rating or note on a book not in the library is refused and creates no entry", async () => {
  const workId = await freshWork();
  const rating = await post(workId, { intent: "set_rating", rating: "3" });
  expect(rating.init.status).toBe(400);
  expect(rating.data.error).toBe("Choose a status first.");
  expect((await post(workId, { intent: "set_notes", notes: "hi" })).init.status).toBe(400);
  expect(await entryOf(workId)).toBeUndefined();

  await post(workId, { intent: "set_status", status: "read" });
  expect(await post(workId, { intent: "set_rating", rating: "3" })).toEqual({ ok: true });
  expect((await entryOf(workId)).rating).toBe(3);
});

test("set_status accepts excluded", async () => {
  const workId = await freshWork();
  expect(await post(workId, { intent: "set_status", status: "excluded" })).toEqual({ ok: true });
  expect((await entryOf(workId)).status).toBe("excluded");
});

test("no single-field save records a consumption event", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { consumptionEvent } = await import("../app/db/schema");
  const { recordManualRead } = await import("../app/lib/catalog.server");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const events = (id: number) => db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, id)).all().length;

  const control = await freshWork();
  recordManualRead(db, control, "read");
  expect(events(control)).toBe(1);

  const workId = await freshWork();
  await post(workId, { intent: "set_status", status: "read" });
  await post(workId, { intent: "set_rating", rating: "5" });
  await post(workId, { intent: "set_notes", notes: "n" });
  expect(events(workId)).toBe(0);
});

test("action rejects an unknown intent with 400", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "not_a_real_intent");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("edit_work rejects a blank title with 400", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "edit_work");
  form.set("title", "   ");
  form.set("mediaType", "book");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("edit_work rejects an invalid media type with 400", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "edit_work");
  form.set("title", "Fine Title");
  form.set("mediaType", "audiobook");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("edit_work rejects a non-integer publication year with 400", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "edit_work");
  form.set("title", "Fine Title");
  form.set("mediaType", "book");
  form.set("firstPublicationYear", "not-a-year");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("edit_work updates title, media type, and publication year", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "edit_work");
  form.set("title", "The Matrix Resurrections");
  form.set("mediaType", "movie");
  form.set("firstPublicationYear", "2021");
  const res = await (action as any)({
    request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
    params: { id: String(workId) },
  });
  expect(res).toBeNull();

  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const [w] = db.select().from(work).where(eq(work.id, workId)).all();
  expect(w).toMatchObject({ title: "The Matrix Resurrections", mediaType: "movie", firstPublicationYear: 2021 });
});

test("edit_work allows clearing the publication year", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "edit_work");
  form.set("title", "Fine Title");
  form.set("mediaType", "book");
  form.set("firstPublicationYear", "");
  const res = await (action as any)({
    request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
    params: { id: String(workId) },
  });
  expect(res).toBeNull();

  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const [w] = db.select().from(work).where(eq(work.id, workId)).all();
  expect(w.firstPublicationYear).toBeNull();
});

test("add_to_series links the work into an existing series and stores the position", async () => {
  const workId = await makeWork();
  const { getDb } = await import("../app/db/client.server");
  const { series, seriesWork } = await import("../app/db/schema");
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Some Series", mediaType: "book" }).returning().all();

  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "add_to_series");
  form.set("seriesId", String(s.id));
  form.set("position", "3");
  const res = await (action as any)({
    request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
    params: { id: String(workId) },
  });
  expect(res).toBeNull();

  const { and, eq } = await import("drizzle-orm");
  const [link] = db.select().from(seriesWork)
    .where(and(eq(seriesWork.workId, workId), eq(seriesWork.seriesId, s.id))).all();
  expect(link).toMatchObject({ seriesId: s.id, position: 3 });
});

test("add_to_series works without a position", async () => {
  const workId = await makeWork();
  const { getDb } = await import("../app/db/client.server");
  const { series, seriesWork } = await import("../app/db/schema");
  const db = getDb();
  const [s] = db.insert(series).values({ name: "No Position Series", mediaType: "book" }).returning().all();

  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "add_to_series");
  form.set("seriesId", String(s.id));
  await (action as any)({
    request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
    params: { id: String(workId) },
  });

  const { and, eq } = await import("drizzle-orm");
  const [link] = db.select().from(seriesWork)
    .where(and(eq(seriesWork.workId, workId), eq(seriesWork.seriesId, s.id))).all();
  expect(link).toMatchObject({ seriesId: s.id, position: null });
});

test("add_to_series rejects a non-numeric seriesId with 400", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "add_to_series");
  form.set("seriesId", "not-a-number");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("add_to_series rejects a non-numeric position with 400", async () => {
  const workId = await makeWork();
  const { getDb } = await import("../app/db/client.server");
  const { series } = await import("../app/db/schema");
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Bad Position Series", mediaType: "book" }).returning().all();

  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "add_to_series");
  form.set("seriesId", String(s.id));
  form.set("position", "not-a-number");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("add_to_series 404s for an unknown series id", async () => {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "add_to_series");
  form.set("seriesId", "999999");
  let caught: any;
  try {
    await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("loader 404s for an unknown work id", async () => {
  const { loader } = await import("../app/routes/_app.works.$id");
  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest("http://x/works/999999"),
      params: { id: "999999" },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("loader 404s for a non-numeric work id", async () => {
  const { loader } = await import("../app/routes/_app.works.$id");
  let caught: any;
  try {
    await (loader as any)({
      request: await authedRequest("http://x/works/not-a-number"),
      params: { id: "not-a-number" },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(404);
});

test("work loader filters addable series by name and treats wildcards literally", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const db = getDb();
  const workId = ingestCandidate(db, {
    provider: "t", externalId: "WSQ1", title: "Series Filter Book", authors: [], isbns: [],
  }).workId;
  ingestCandidate(db, { provider: "t", externalId: "WSQ2", title: "B", authors: [], isbns: [], seriesName: "Dresden Filterable" });
  ingestCandidate(db, { provider: "t", externalId: "WSQ3", title: "C", authors: [], isbns: [], seriesName: "Discworld Filterable" });

  const { loader } = await import("../app/routes/_app.works.$id");
  const load = async (qs: string) =>
    (loader as any)({ request: await authedRequest(`http://x/works/${workId}${qs}`), params: { id: String(workId) } });

  const all = await load("");
  expect(all.addableSeries.map((s: any) => s.name)).toEqual(
    expect.arrayContaining(["Dresden Filterable", "Discworld Filterable"]),
  );

  const filtered = await load("?seriesQ=Dresden");
  expect(filtered.addableSeries.map((s: any) => s.name)).toEqual(["Dresden Filterable"]);
  expect(filtered.seriesQ).toBe("Dresden");

  const wildcard = await load("?seriesQ=%25");
  expect(wildcard.addableSeries).toEqual([]);
});

test("work loader filters addable creators by name via creatorQ", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const db = getDb();
  const workId = ingestCandidate(db, {
    provider: "t", externalId: "WCQ1", title: "Creator Filter Book", authors: [], isbns: [],
  }).workId;
  ingestCandidate(db, {
    provider: "t", externalId: "WCQ2", title: "B", authors: ["Dresden Creatorable"], isbns: [],
  });
  ingestCandidate(db, {
    provider: "t", externalId: "WCQ3", title: "C", authors: ["Discworld Creatorable"], isbns: [],
  });

  const { loader } = await import("../app/routes/_app.works.$id");
  const load = async (qs: string) =>
    (loader as any)({ request: await authedRequest(`http://x/works/${workId}${qs}`), params: { id: String(workId) } });

  const all = await load("");
  expect(all.addableCreators.rows.map((c: any) => c.name)).toEqual(
    expect.arrayContaining(["Dresden Creatorable", "Discworld Creatorable"]),
  );
  expect(all.creatorQ).toBe("");

  const filtered = await load("?creatorQ=Dresden");
  expect(filtered.addableCreators.rows.map((c: any) => c.name)).toEqual(["Dresden Creatorable"]);
  expect(filtered.creatorQ).toBe("Dresden");
});

test("add_to_series rejects a series of a different media type and an unknown series", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const { series, seriesWork } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = getDb();

  const bookId = ingestCandidate(db, {
    provider: "t", externalId: "ATS1", title: "A Book Work", authors: [], isbns: [],
  }).workId;
  ingestCandidate(db, {
    provider: "t", externalId: "ATS2", title: "A Movie Work", authors: [], isbns: [],
    mediaType: "movie", seriesName: "Movie Only Series",
  });
  const [movieSeries] = db.select().from(series).where(eq(series.name, "Movie Only Series")).all();

  const { action } = await import("../app/routes/_app.works.$id");
  const post = async (seriesId: string) => {
    const form = new FormData();
    form.set("intent", "add_to_series");
    form.set("seriesId", seriesId);
    try {
      await (action as any)({
        request: await authedRequest(`http://x/works/${bookId}`, { method: "POST", body: form }),
        params: { id: String(bookId) },
      });
    } catch (e) { return e as Response; }
    return null;
  };

  const wrongType = await post(String(movieSeries.id));
  expect(wrongType).toBeInstanceOf(Response);
  expect(wrongType!.status).toBe(400);

  const unknown = await post("999999");
  expect(unknown).toBeInstanceOf(Response);
  expect(unknown!.status).toBe(404);

  const blank = await post("");
  expect(blank).toBeInstanceOf(Response);
  expect(blank!.status).toBe(400);

  expect(db.select().from(seriesWork).where(eq(seriesWork.workId, bookId)).all()).toEqual([]);
});

async function worksTestDb() {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const { creator, workCreator } = await import("../app/db/schema");
  return { db: getDb(), ingestCandidate, creator, workCreator };
}

test("add_creator attaches a creator, and rejects a role that is not offered", async () => {
  const { db, ingestCandidate, workCreator } = await worksTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "WC1", title: "Creatorless Book", authors: [], isbns: [],
  });
  const { action } = await import("../app/routes/_app.works.$id");
  const post = async (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return (await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    })) as Response;
  };

  const ok = await post({ intent: "add_creator", name: "Fresh Author", role: "illustrator" });
  expect(ok.status).toBe(302);
  const links = db.select().from(workCreator).all().filter((l) => l.workId === workId);
  expect(links).toHaveLength(1);
  expect(links[0].role).toBe("illustrator");

  let caught: any;
  try { await post({ intent: "add_creator", name: "Nope", role: "chief vibes officer" }); }
  catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});

test("remove_creator and set_creator_role 404 on a credit not on this work", async () => {
  const { db, ingestCandidate, workCreator } = await worksTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "WC2", title: "Scoping Book", authors: ["Scoped Person"], isbns: [],
  });
  const { workId: other } = ingestCandidate(db, {
    provider: "t", externalId: "WC3", title: "Other Book", authors: ["Elsewhere Person"], isbns: [],
  });
  const elsewhere = db.select().from(workCreator).all().find((l) => l.workId === other)!;

  const { action } = await import("../app/routes/_app.works.$id");
  const post = async (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return (await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    })) as Response;
  };

  // The creator exists, but not on THIS work — the id alone must not be enough.
  let caught: any;
  try {
    await post({ intent: "remove_creator", creatorId: String(elsewhere.creatorId), role: "author" });
  } catch (e) { caught = e; }
  expect(caught.status).toBe(404);

  let caught2: any;
  try {
    await post({
      intent: "set_creator_role", creatorId: String(elsewhere.creatorId),
      fromRole: "author", role: "editor",
    });
  } catch (e) { caught2 = e; }
  expect(caught2.status).toBe(404);
  expect(db.select().from(workCreator).all().filter((l) => l.workId === other)).toHaveLength(1);
});

test("set_creator_role moves a credit on this work", async () => {
  const { db, ingestCandidate, workCreator } = await worksTestDb();
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "WC4", title: "Re-role Book", authors: ["Role Mover"], isbns: [],
  });
  const link = db.select().from(workCreator).all().find((l) => l.workId === workId)!;

  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "set_creator_role");
  form.set("creatorId", String(link.creatorId));
  form.set("fromRole", "author");
  form.set("role", "letterer");
  const res = (await (action as any)({
    request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
    params: { id: String(workId) },
  })) as Response;

  expect(res.status).toBe(302);
  expect(db.select().from(workCreator).all().find((l) => l.workId === workId)?.role).toBe("letterer");
});

async function seedWork(ext: string, title: string, opts: { events?: number; status?: "read" | "want_to_read" } = {}) {
  const { getDb } = await import("../app/db/client.server");
  const { addConsumptionEvent, ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = getDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: ext, title, authors: ["Route Maint Author"], isbns: [] });
  if (opts.status) upsertLibraryEntry(db, workId, { status: opts.status });
  for (let i = 0; i < (opts.events ?? 0); i++) addConsumptionEvent(db, workId, { source: "manual" });
  return workId;
}

async function postWork(id: number, fields: Record<string, string>) {
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  try {
    return await (action as any)({
      request: await authedRequest(`http://x/works/${id}`, { method: "POST", body: form }),
      params: { id: String(id) },
    });
  } catch (e) {
    return e;
  }
}

async function workExists(id: number) {
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  return getDb().select().from(work).where(eq(work.id, id)).all().length === 1;
}

test("remove_work refuses to delete read history without the confirmation", async () => {
  const id = await seedWork("RM1", "Remove With History", { events: 2 });
  const res = await postWork(id, { intent: "remove_work" });
  expect(res).toBeInstanceOf(Response);
  expect(res.status).toBe(400);
  expect(await res.text()).toBe("Tick the confirmation to delete read history");
  expect(await workExists(id)).toBe(true);
});

test("remove_work with the confirmation deletes the work and redirects with a notice", async () => {
  const id = await seedWork("RM2", "Remove Confirmed", { events: 1 });
  const res = await postWork(id, { intent: "remove_work", confirmHistory: "1" });
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe("/library?removed=Remove%20Confirmed");
  expect(await workExists(id)).toBe(false);
});

test("remove_work on a work with no history needs no confirmation", async () => {
  const id = await seedWork("RM3", "Remove No History");
  const res = await postWork(id, { intent: "remove_work" });
  expect(res.status).toBe(302);
  expect(await workExists(id)).toBe(false);
});

test("merge_work rejects merging a work into itself", async () => {
  const id = await seedWork("MG1", "Merge Self");
  const res = await postWork(id, { intent: "merge_work", keepId: String(id), otherId: String(id) });
  expect(res.status).toBe(400);
  expect(await workExists(id)).toBe(true);
});

test("merge_work rejects a missing other work", async () => {
  const id = await seedWork("MG2", "Merge Missing Other");
  const res = await postWork(id, { intent: "merge_work", keepId: String(id), otherId: "999999" });
  expect(res.status).toBe(400);
  expect(await res.text()).toBe("work not found");
  expect(await workExists(id)).toBe(true);
});

test("merge_work rejects a pair that does not involve this page's work", async () => {
  const page = await seedWork("MG3", "Merge Bystander");
  const x = await seedWork("MG4", "Merge X");
  const y = await seedWork("MG5", "Merge Y");
  const res = await postWork(page, { intent: "merge_work", keepId: String(x), otherId: String(y) });
  expect(res.status).toBe(400);
  expect(await res.text()).toBe("the merge must include this book");
  expect(await workExists(x)).toBe(true);
  expect(await workExists(y)).toBe(true);
});

test("merge_work merges the pair and redirects to the kept work, even when kept is the other book", async () => {
  const page = await seedWork("MG6", "Merge Page Copy", { status: "want_to_read" });
  const keep = await seedWork("MG7", "Merge Keeper", { status: "read" });
  const res = await postWork(page, { intent: "merge_work", keepId: String(keep), otherId: String(page) });
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe(`/works/${keep}?merged=Merge%20Page%20Copy`);
  expect(await workExists(page)).toBe(false);
  expect(await workExists(keep)).toBe(true);
});

test("loader returns merge search results without the current work, and a preview for mergeWith", async () => {
  const current = await seedWork("ML1", "Loaderpick Current", { status: "read" });
  const other = await seedWork("ML2", "Loaderpick Other", { status: "want_to_read" });
  const { loader } = await import("../app/routes/_app.works.$id");
  const load = async (qs: string) => (loader as any)({
    request: await authedRequest(`http://x/works/${current}${qs}`), params: { id: String(current) },
  });

  const searched = await load("?mergeQ=Loaderpick");
  expect(searched.mergeResults.map((r: { workId: number }) => r.workId)).toEqual([other]);

  const short = await load("?mergeQ=L");
  expect(short.mergeResults).toEqual([]);

  const previewed = await load(`?mergeWith=${other}`);
  expect(previewed.mergePreview.other.id).toBe(other);
  expect(previewed.snapshot.id).toBe(current);

  const none = await load("");
  expect(none.mergePreview).toBeNull();
});

test("remove_work with exactly one event still demands the confirmation", async () => {
  const id = await seedWork("RM4", "Remove One Event", { events: 1 });
  const res = await postWork(id, { intent: "remove_work" });
  expect(res.status).toBe(400);
  expect(await res.text()).toBe("Tick the confirmation to delete read history");
  expect(await workExists(id)).toBe(true);
});

test("remove_work accepts only confirmHistory=1, not any truthy value", async () => {
  const id = await seedWork("RM5", "Remove Wrong Confirm", { events: 2 });
  const res = await postWork(id, { intent: "remove_work", confirmHistory: "on" });
  expect(res.status).toBe(400);
  expect(await res.text()).toBe("Tick the confirmation to delete read history");
  expect(await workExists(id)).toBe(true);
});

test("remove_work on a missing work is a 404", async () => {
  const res = await postWork(987654, { intent: "remove_work" });
  expect(res).toBeInstanceOf(Response);
  expect(res.status).toBe(404);
  expect(await res.text()).toBe("work not found");
});

test("merge_work rejects non-numeric and non-positive ids as a bad work", async () => {
  const id = await seedWork("MG8", "Merge Bad Ids");
  for (const bad of ["abc", "0"]) {
    const res = await postWork(id, { intent: "merge_work", keepId: String(id), otherId: bad });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("bad work");
    const res2 = await postWork(id, { intent: "merge_work", keepId: bad, otherId: String(id) });
    expect(res2.status).toBe(400);
    expect(await res2.text()).toBe("bad work");
  }
  expect(await workExists(id)).toBe(true);
});

test("loader merge search needs two characters, even when the one-letter word is indexed", async () => {
  const current = await seedWork("MS0", "Threshold Current");
  const q = await seedWork("MS1", "Threshold Q Book", { status: "read" });
  const qz = await seedWork("MS2", "Threshold Qz Book", { status: "read" });
  const { loader } = await import("../app/routes/_app.works.$id");
  const load = async (qs: string) => (loader as any)({
    request: await authedRequest(`http://x/works/${current}${qs}`), params: { id: String(current) },
  });
  const ids = (r: { mergeResults: { workId: number }[] }) => r.mergeResults.map((m) => m.workId);

  expect(ids(await load("?mergeQ=Qz"))).toEqual([qz]);
  // Positive control: the one-letter word is indexed and matches once the query is long enough.
  expect(ids(await load("?mergeQ=Threshold%20Q"))).toContain(q);
  expect(ids(await load("?mergeQ=Q"))).toEqual([]);
});

test("loader merge search caps results at 10 and leaves out the current work", async () => {
  const current = await seedWork("MC0", "Capword Current", { status: "read" });
  const others: number[] = [];
  for (let i = 1; i <= 12; i++) others.push(await seedWork(`MC${i}`, `Capword Book ${i}`, { status: "read" }));
  const { loader } = await import("../app/routes/_app.works.$id");
  const res = await (loader as any)({
    request: await authedRequest(`http://x/works/${current}?mergeQ=Capword`), params: { id: String(current) },
  });
  expect(res.mergeResults).toHaveLength(10);
  expect(res.mergeResults.map((m: { workId: number }) => m.workId)).not.toContain(current);
  for (const m of res.mergeResults) expect(others).toContain(m.workId);
});

async function coverOf(workId: number) {
  const { getDb } = await import("../app/db/client.server");
  const { displayCover } = await import("../app/lib/covers.server");
  return displayCover(getDb(), workId);
}

test("set_cover_link then remove_cover", async () => {
  const workId = await freshWork();
  expect(await post(workId, { intent: "set_cover_link", url: "https://mine/c.jpg" })).toEqual({ ok: true });
  expect(await coverOf(workId)).toBe("https://mine/c.jpg");
  const bad = await post(workId, { intent: "set_cover_link", url: "javascript:alert(1)" });
  expect(bad.init?.status).toBe(400);
  expect(bad.data.error).toBe("That isn't an image link.");
  expect(await coverOf(workId)).toBe("https://mine/c.jpg");
  expect(await post(workId, { intent: "remove_cover" })).toEqual({ ok: true });
  expect(await coverOf(workId)).toBeNull();
});

test("a body declaring more than the cover limit is refused before it is read", async () => {
  const workId = await freshWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "set_cover_link");
  form.set("url", "https://mine/never.jpg");
  const request = await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form });
  const big = new Request(request, { headers: { ...Object.fromEntries(request.headers), "content-length": String(10 * 1024 * 1024) } });
  const res = await (action as any)({ request: big, params: { id: String(workId) } });
  expect(res.init?.status).toBe(413);
  expect(await coverOf(workId)).toBeNull();
});

test("set_cover_upload with a small JPEG", async () => {
  const workId = await freshWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "set_cover_upload");
  form.set("image", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "cover.jpg", { type: "image/jpeg" }));
  const res = await (action as any)({
    request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
    params: { id: String(workId) },
  });
  expect(res).toEqual({ ok: true });
  expect(await coverOf(workId)).toMatch(new RegExp(`^/covers/${workId}\\?v=\\d+$`));
});

test("the book page's search and filter GET forms keep the scroll position", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../app/routes/_app.works.$id.tsx", import.meta.url), "utf8");
  const maint = readFileSync(new URL("../app/components/LibraryMaintenance.tsx", import.meta.url), "utf8");
  for (const [src, label] of [[page, "Filter creators by name"], [page, "Filter series by name"], [maint, "Search your library by title or author"]]) {
    const m = src.match(new RegExp(`<Form\\b[^>]*>(?:(?!</Form>)[\\s\\S])*aria-label="${label}"`));
    expect(m, label).not.toBeNull();
    expect(m![0], label).toMatch(/^<Form\b[^>]*\bmethod="get"/);
    expect(m![0], label).toMatch(/^<Form\b[^>]*\bpreventScrollReset\b/);
  }
  expect(maint).toMatch(/<Link\b[^>]*\bto=\{`\?mergeWith=[^>]*\bpreventScrollReset\b/);
});

async function seriesLink(position: number | null, kind: string | null) {
  const workId = await freshWork();
  const { getDb } = await import("../app/db/client.server");
  const { series, seriesWork } = await import("../app/db/schema");
  const db = getDb();
  const [s] = db.insert(series).values({ name: `Membership Series ${workId}`, mediaType: "book" }).returning().all();
  db.insert(seriesWork).values({ seriesId: s.id, workId, position, kind: kind as any }).run();
  return { workId, seriesId: s.id, db, seriesWork };
}

async function setMembership(workId: number, fields: Record<string, string>) {
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  form.set("intent", "set_series_membership");
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  try {
    return await (action as any)({
      request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
      params: { id: String(workId) },
    });
  } catch (e) { return e; }
}

test("set_series_membership sets the position and kind together, and clears both", async () => {
  const { workId, seriesId, db, seriesWork } = await seriesLink(null, null);
  const { and, eq } = await import("drizzle-orm");
  const row = () => db.select().from(seriesWork)
    .where(and(eq(seriesWork.workId, workId), eq(seriesWork.seriesId, seriesId))).all()[0];

  expect(await setMembership(workId, { seriesId: String(seriesId), position: "2.5", kind: "spinoff" })).toBeNull();
  expect(row()).toMatchObject({ position: 2.5, kind: "spinoff" });

  expect(await setMembership(workId, { seriesId: String(seriesId), position: "", kind: "" })).toBeNull();
  expect(row()).toMatchObject({ position: null, kind: null });
});

test("set_series_membership rejects bad kind, position and series with 400, and a non-member with 404", async () => {
  const { workId, seriesId } = await seriesLink(1, "main");
  const bad = async (fields: Record<string, string>) => (await setMembership(workId, fields)) as Response;
  expect((await bad({ seriesId: String(seriesId), position: "1", kind: "nope" })).status).toBe(400);
  expect((await bad({ seriesId: String(seriesId), position: "x", kind: "main" })).status).toBe(400);
  expect((await bad({ seriesId: "abc", position: "1", kind: "main" })).status).toBe(400);
  expect((await bad({ seriesId: "999999", position: "1", kind: "main" })).status).toBe(404);
});

async function saveDetails(year: string, unpublished: boolean, startNoticed = false) {
  const workId = await makeWork();
  const { action } = await import("../app/routes/_app.works.$id");
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  if (startNoticed) getDb().update(work).set({ publishedNoticeAt: "2026-01-01T00:00:00Z" }).where(eq(work.id, workId)).run();
  const form = new FormData();
  form.set("intent", "edit_work");
  form.set("title", "Some Title");
  form.set("mediaType", "book");
  form.set("firstPublicationYear", year);
  if (unpublished) form.set("unpublished", "on");
  await (action as any)({
    request: await authedRequest(`http://x/works/${workId}`, { method: "POST", body: form }),
    params: { id: String(workId) },
  });
  const [row] = getDb().select().from(work).where(eq(work.id, workId)).all();
  return { unpublished: row.unpublished, year: row.firstPublicationYear, noticed: row.publishedNoticeAt != null };
}

test("edit_work with Unpublished ticked and no year stores unpublished with no year", async () => {
  expect(await saveDetails("", true)).toEqual({ unpublished: true, year: null, noticed: false });
});

test("edit_work with a future year stores unpublished even when the box is unticked", async () => {
  expect(await saveDetails("2999", false)).toEqual({ unpublished: true, year: 2999, noticed: false });
});

test("edit_work with a past year and the box unticked stores not unpublished", async () => {
  expect(await saveDetails("2001", false)).toEqual({ unpublished: false, year: 2001, noticed: false });
});

test("edit_work re-marking a published book Unpublished clears its Newly published notice", async () => {
  expect(await saveDetails("", true, true)).toEqual({ unpublished: true, year: null, noticed: false });
});

test("edit_work with Unpublished unticked keeps a Newly published notice", async () => {
  expect(await saveDetails("2001", false, true)).toEqual({ unpublished: false, year: 2001, noticed: true });
});

async function collectionOf(workId: number) {
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  return getDb().select().from(work).where(eq(work.id, workId)).all()[0].isCollection;
}

const editFields = { intent: "edit_work", title: "Some Book", mediaType: "book" };

test("edit_work: an unchanged collection box leaves the answer unset, a changed one writes it", async () => {
  const id = await freshWork();
  await post(id, { ...editFields, collection: "on", collectionWas: "1" });
  expect(await collectionOf(id)).toBeNull();
  await post(id, { ...editFields, collectionWas: "1" });
  expect(await collectionOf(id)).toBe(false);
  await post(id, { ...editFields, collectionWas: "0", collection: "on" });
  expect(await collectionOf(id)).toBe(true);
});

test("edit_work without the collection fields leaves the answer alone", async () => {
  const id = await freshWork();
  await post(id, { ...editFields, collectionWas: "0", collection: "on" });
  await post(id, editFields);
  expect(await collectionOf(id)).toBe(true);
});

test("reset_collection puts the answer back to unset", async () => {
  const id = await freshWork();
  await post(id, { ...editFields, collectionWas: "0", collection: "on" });
  await post(id, { intent: "reset_collection" });
  expect(await collectionOf(id)).toBeNull();
});

async function workRow(workId: number) {
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  return getDb().select().from(work).where(eq(work.id, workId)).get()!;
}
const details = { intent: "edit_work", title: "Due Book", mediaType: "book", firstPublicationYear: "" };
const nextYear = new Date().getUTCFullYear() + 1;

test("edit_work with a future release date sets the year and Unpublished, and clears old notices", async () => {
  const workId = await freshWork();
  const { getDb } = await import("../app/db/client.server");
  getDb().$client.prepare("UPDATE work SET published_notice_at = 'x', release_alerted_at = 'x' WHERE id = ?").run(workId);
  await post(workId, { ...details, releaseDate: `${nextYear}-05-04` });
  expect(await workRow(workId)).toMatchObject({
    releaseDate: `${nextYear}-05-04`, firstPublicationYear: nextYear, unpublished: true, publishedNoticeAt: null, releaseAlertedAt: null,
  });
});

test("edit_work keeps a typed January 1", async () => {
  const workId = await freshWork();
  await post(workId, { ...details, releaseDate: `${nextYear}-01-01` });
  expect((await workRow(workId)).releaseDate).toBe(`${nextYear}-01-01`);
});

test("edit_work refuses an impossible release date and stores nothing", async () => {
  const workId = await freshWork();
  const caught = await post(workId, { ...details, releaseDate: "2027-02-31" }).catch((e) => e);
  expect(caught.status).toBe(400);
  expect(await workRow(workId)).toMatchObject({ releaseDate: null, title: expect.stringContaining("Fresh Book") });
});

test("edit_work clears the release date when the field is emptied, and leaves it when the form has none", async () => {
  const workId = await freshWork();
  await post(workId, { ...details, releaseDate: `${nextYear}-05-04` });
  await post(workId, details);
  expect((await workRow(workId)).releaseDate).toBe(`${nextYear}-05-04`);
  await post(workId, { ...details, releaseDate: "" });
  expect((await workRow(workId)).releaseDate).toBeNull();
});
