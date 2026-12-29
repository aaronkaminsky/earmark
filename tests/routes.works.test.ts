import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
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

test("remove_work with the confirmation deletes the work and redirects to the Library", async () => {
  const id = await seedWork("RM2", "Remove Confirmed", { events: 1 });
  const res = await postWork(id, { intent: "remove_work", confirmHistory: "1" });
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe("/library");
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
  expect(await res.text()).toBe("can't merge a book into itself");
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
  expect(res.headers.get("location")).toBe(`/works/${keep}`);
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

test("the book page's merge search keeps the scroll position", async () => {
  const { readFileSync } = await import("node:fs");
  const maint = readFileSync(new URL("../app/components/LibraryMaintenance.tsx", import.meta.url), "utf8");
  for (const [src, label] of [[maint, "Search your library by title or author"]]) {
    const m = src.match(new RegExp(`<Form\\b[^>]*>(?:(?!</Form>)[\\s\\S])*aria-label="${label}"`));
    expect(m, label).not.toBeNull();
    expect(m![0], label).toMatch(/^<Form\b[^>]*\bmethod="get"/);
    expect(m![0], label).toMatch(/^<Form\b[^>]*\bpreventScrollReset\b/);
  }
  expect(maint).toMatch(/<Link\b[^>]*\bto=\{`\?mergeWith=[^>]*\bpreventScrollReset\b/);
});

test("a field save answers with what saved, or refuses with a 400 and what to put right", async () => {
  const id = await freshWork();
  expect(await post(id, { intent: "set_title", title: "Renamed" })).toMatchObject({ ok: true, saved: "Title saved", undo: { intent: "set_title" } });
  const refused = await post(id, { intent: "set_title", title: " " });
  expect([refused.init.status, refused.data]).toEqual([400, { error: "A book needs a title." }]);
});

/** A season of a show, with its row in the series. */
async function freshSeason(mediaType: "tv" | "movie" = "tv", inShow = true) {
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { addWorkToSeries, createSeries } = await import("../app/lib/series.server");
  const db = getDb();
  const id = db.insert(work).values({ title: `Salt Roads: Season ${++freshCounter}`, mediaType }).returning().get().id;
  if (inShow) addWorkToSeries(db, createSeries(db, { name: `Salt Roads ${freshCounter}`, mediaType }).seriesId, id, 1);
  return id;
}

test("a season can go back to not watched, losing its rating, note and dates, and Undo brings them back", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { readingsOf } = await import("../app/lib/read-dates.server");
  const { undo, undoable } = await import("../app/lib/undo.server");
  const db = getDb();
  const id = await freshSeason();
  await post(id, { intent: "set_status", status: "in_progress" });
  await post(id, { intent: "set_status", status: "read" });
  await post(id, { intent: "set_rating", rating: "4" });
  await post(id, { intent: "set_notes", notes: "Good ending" });
  const dates = readingsOf(db, id).map((r) => r.date);
  expect(dates).toHaveLength(1);

  expect(await post(id, { intent: "clear_status" })).toEqual({ ok: true });
  expect(await entryOf(id)).toBeUndefined();
  expect(readingsOf(db, id)).toEqual([]);
  const [last] = undoable(db);
  expect(last.label).toMatch(/^Marked "Salt Roads: Season \d+" as not watched$/);
  // Again changes nothing, so there is nothing more to undo.
  await post(id, { intent: "clear_status" });
  expect(undoable(db)[0].id).toBe(last.id);

  undo(db, last.id);
  expect(await entryOf(id)).toMatchObject({ status: "read", rating: 4, notes: "Good ending" });
  expect(readingsOf(db, id).map((r) => r.date)).toEqual(dates);
});

test("only a season listed in a show can go back to not watched", async () => {
  for (const id of [await freshWork(), await freshSeason("movie"), await freshSeason("tv", false)]) {
    await post(id, { intent: "set_status", status: "abandoned" });
    expect((await post(id, { intent: "clear_status" })).init.status).toBe(400);
    expect((await entryOf(id)).status).toBe("abandoned");
  }
});
