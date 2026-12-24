// NOTE: tests 1, 5-7 and the last test are order-dependent. Test 1 must run first: it creates the
// shared "Compare Dawn" work, and its compare_load is the first normal listing of Compare Saga, so the
// fixture series source has nothing "cached" before it. Identity links are global (one Hardcover book
// links to one work across the whole shared db), so test 7's "already linked" refusal relies on test 5
// having linked HC-CMP-2, and the last test links the shared Compare Dawn work, so it must stay last.
// Each test otherwise uses its own series name, because the db is shared across tests.
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { collectionContent, keptPosition, pairingRejection, unlistedOk, collectionStory, consumptionEvent, externalId, libraryEntry, series, seriesMemberShown, seriesWork, work } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { COLD_CACHE_MESSAGE } from "../app/lib/series-compare.server";
import { rowProblem, unlistedProblem } from "../app/lib/series-problems";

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

function seedCompare(name: string, opts: { follow?: boolean } = {}): number {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: `${name}-1`, title: "Compare Dawn", authors: ["Compare Testauthor"],
    isbns: [], seriesName: name, seriesPosition: 1 });
  ingestCandidate(db, { provider: "t", externalId: `${name}-x`, title: `${name} Rising Deluxe`, authors: ["Compare Testauthor"],
    isbns: [], seriesName: name, seriesPosition: 9 });
  const id = db.select().from(series).all().find((s) => s.name === name)!.id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 9002, hardcoverName: "Compare Saga", hardcoverSlug: "compare-saga" })
    .where(eq(series.id, id)).run();
  if (opts.follow) setSeriesFollowStatus(db, id, "active");
  return id;
}

async function act(id: number, fields: Record<string, string>): Promise<Response> {
  const { action } = await import("../app/routes/_app.series_.$id");
  return (action as any)({
    request: await authedRequest(`http://x/series/${id}`, { method: "POST", body: new URLSearchParams(fields) }),
    params: { id: String(id) },
  });
}

async function load(id: number) {
  const { loader } = await import("../app/routes/_app.series_.$id");
  return (loader as any)({ request: await authedRequest(`http://x/series/${id}`), params: { id: String(id) } });
}

async function thrown(p: Promise<Response>): Promise<Response> {
  try {
    await p;
  } catch (e) {
    return e as Response;
  }
  throw new Error("expected the action to throw a Response");
}

const hardcoverLinks = () => getDb().select().from(externalId).where(eq(externalId.provider, "hardcover")).all();

const deluxeId = (id: number) =>
  getDb().select({ id: work.id, title: work.title }).from(seriesWork).innerJoin(work, eq(work.id, seriesWork.workId))
    .where(eq(seriesWork.seriesId, id)).all().find((w) => w.title.endsWith("Rising Deluxe"))!.id;

test("the loader reads only the cache: an unlisted series offers Load, and compare_load then fills it", async () => {
  const id = seedCompare("Compare Loader");
  const first = await load(id);
  expect(first.compare).toBeNull();
  expect(first.compareLoadable).toBe(true);
  const res = await act(id, { intent: "compare_load" });
  expect(res.status).toBe(302);
  const p = await load(id);
  expect(p.compare.groups.map((g: any) => g.kind)).toEqual(["main"]);
  expect(p.compare.groups[0].rows).toHaveLength(4);
  expect(p.compare.groups[0].rows.map((r: any) => r.kind)).toEqual(["assumed", "missing", "missing", "missing"]);
  expect(p.compare.groups.flatMap((g: any) => g.unlisted).map((w: any) => w.title)).toContain("Compare Loader Rising Deluxe");
  expect(p.compareLoadable).toBe(false);
  expect(p.compareError).toBeNull();

  ingestCandidate(getDb(), { provider: "t", externalId: "Plain-1", title: "Plain One", authors: ["A"], isbns: [],
    seriesName: "Compare Plain", seriesPosition: 1 });
  const plainId = getDb().select().from(series).all().find((s) => s.name === "Compare Plain")!.id;
  const plain = await load(plainId);
  expect(plain.compare).toBeNull();
  expect(plain.compareLoadable).toBe(false);
});

test("compare_add puts the missing member in the series with a read event", async () => {
  const id = seedCompare("Compare Add");
  const res = await act(id, { intent: "compare_add", bookId: "HC-CMP-3", status: "read" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  const db = getDb();
  const fall = db.select({ id: work.id, position: seriesWork.position }).from(seriesWork)
    .innerJoin(work, eq(work.id, seriesWork.workId))
    .where(eq(seriesWork.seriesId, id)).all().find((w) => w.position === 3)!;
  expect(db.select().from(work).where(eq(work.id, fall.id)).get()!.title).toBe("Compare Fall");
  expect(db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, fall.id)).all()).toHaveLength(1);
});

test("compare_add with a forged book id is a 400 and writes nothing", async () => {
  const id = seedCompare("Compare Forged");
  const before = getDb().select().from(seriesWork).where(eq(seriesWork.seriesId, id)).all().length;
  const res = await thrown(act(id, { intent: "compare_add", bookId: "HC-NOPE", status: "read" }));
  expect(res.status).toBe(400);
  expect(getDb().select().from(seriesWork).where(eq(seriesWork.seriesId, id)).all()).toHaveLength(before);
  // positive control: a real member id is accepted on the same series
  expect((await act(id, { intent: "compare_add", bookId: "HC-CMP-4", status: "want_to_read" })).status).toBe(302);
  expect(getDb().select().from(seriesWork).where(eq(seriesWork.seriesId, id)).all()).toHaveLength(before + 1);
});

test("compare_dismiss needs a followed series, and the loader then shows the row dismissed", async () => {
  const plain = seedCompare("Compare Dismiss Unfollowed");
  expect((await thrown(act(plain, { intent: "compare_dismiss", bookId: "HC-CMP-3" }))).status).toBe(400);

  const id = seedCompare("Compare Dismiss Followed", { follow: true });
  // the shared "Compare Dawn" work belongs to the first series that created it, so row 1's kind varies
  // with test order: compare only the dismissed row, before and after
  const before = (await load(id)).compare.groups[0].rows.map((r: any) => r.kind);
  expect(before[2]).toBe("missing");
  const res = await act(id, { intent: "compare_dismiss", bookId: "HC-CMP-3" });
  expect(res.status).toBe(302);
  const after = (await load(id)).compare.groups[0].rows.map((r: any) => r.kind);
  expect(after[2]).toBe("dismissed");
  expect(after.filter((_: string, i: number) => i !== 2)).toEqual(before.filter((_: string, i: number) => i !== 2));
});

test("compare_pair links the Deluxe work to book 2 and the loader shows it owned with a differing position", async () => {
  const id = seedCompare("Compare Pair");
  const res = await act(id, { intent: "compare_pair", workId: String(deluxeId(id)), bookId: "HC-CMP-2" });
  expect(res.status).toBe(302);
  const row2 = (await load(id)).compare.groups[0].rows[1];
  expect(row2).toMatchObject({ kind: "owned", positionDiffers: true });
});

test("compare_position takes Hardcover's position for the linked work", async () => {
  const id = getDb().select().from(series).all().find((s) => s.name === "Compare Pair")!.id;
  const res = await act(id, { intent: "compare_position", workId: String(deluxeId(id)) });
  expect(res.status).toBe(302);
  expect((await load(id)).compare.groups[0].rows[1]).toMatchObject({ kind: "owned", positionDiffers: false });
});

test("compare_link refuses a book already linked to another work, with a message on the page", async () => {
  const id = seedCompare("Compare Link Refused");
  const holder = hardcoverLinks().find((l) => l.value === "HC-CMP-2")!.entityId;
  const res = await act(id, { intent: "compare_link", workId: String(deluxeId(id)), bookId: "HC-CMP-2" });
  expect(res.status).toBe(302);
  const location = decodeURIComponent(res.headers.get("Location")!);
  expect(location).toContain("compareError=");
  expect(location).toContain("already linked");
  // nothing was written: this Deluxe has no link, and HC-CMP-2 still belongs to test 5's work
  expect(hardcoverLinks().filter((l) => l.entityId === deluxeId(id))).toEqual([]);
  expect(hardcoverLinks().filter((l) => l.value === "HC-CMP-2").map((l) => l.entityId)).toEqual([holder]);
});

test("compare_load fetches the list and redirects back without an error", async () => {
  const id = seedCompare("Compare Load");
  const res = await act(id, { intent: "compare_load" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
});

test("compare_contents stores the ticked books and redirects; a bad workId is a 400", async () => {
  const id = seedCompare("Compare Contents");
  const wid = deluxeId(id);
  const body = new URLSearchParams({ intent: "compare_contents", workId: String(wid) });
  body.append("bookId", "HC-CMP-3");
  body.append("bookId", "HC-CMP-4");
  const { action } = await import("../app/routes/_app.series_.$id");
  const res = await (action as any)({
    request: await authedRequest(`http://x/series/${id}`, { method: "POST", body }),
    params: { id: String(id) },
  });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  const rows = () => getDb().select().from(collectionContent).where(eq(collectionContent.collectionWorkId, wid)).all()
    .map((r) => r.hardcoverBookId).sort();
  expect(rows()).toEqual(["HC-CMP-3", "HC-CMP-4"]);
  expect(getDb().select().from(work).where(eq(work.id, wid)).get()!.isCollection).toBe(true);
  expect((await thrown(act(id, { intent: "compare_contents", workId: "abc" }))).status).toBe(400);
  expect(rows()).toEqual(["HC-CMP-3", "HC-CMP-4"]);
  // an empty list is valid and clears the ticks
  expect((await act(id, { intent: "compare_contents", workId: String(wid) })).status).toBe(302);
  expect(rows()).toEqual([]);
});

test("compare_link links an assumed work, and the loader then shows it owned", async () => {
  // test 1's series: the shared Compare Dawn work is in it, assumed by title
  const id = getDb().select().from(series).all().find((s) => s.name === "Compare Loader")!.id;
  const before = (await load(id)).compare.groups[0].rows[0];
  expect(before).toMatchObject({ kind: "assumed", via: "title" });
  const res = await act(id, { intent: "compare_link", workId: String(before.work.workId), bookId: "HC-CMP-1" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(hardcoverLinks().filter((l) => l.value === "HC-CMP-1").map((l) => l.entityId)).toEqual([before.work.workId]);
  expect((await load(id)).compare.groups[0].rows[0]).toMatchObject({ kind: "owned", work: { workId: before.work.workId } });
});

function seedGroup(name: string): number {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: `${name}-1`, title: `${name} Dawn`, authors: ["Group Testauthor"],
    isbns: [], seriesName: name, seriesPosition: 1 });
  const id = db.select().from(series).all().find((s) => s.name === name)!.id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 9003, hardcoverName: "Group Saga", hardcoverSlug: "group-saga" })
    .where(eq(series.id, id)).run();
  return id;
}

const shownIds = (id: number) => getDb().select().from(seriesMemberShown).where(eq(seriesMemberShown.seriesId, id)).all()
  .map((r) => r.hardcoverBookId);
const storyRows = (wid: number) => getDb().select().from(collectionStory).where(eq(collectionStory.collectionWorkId, wid)).all();

test("compare_show puts a hidden book back and compare_unshow hides it again", async () => {
  const id = seedGroup("Compare Show");
  expect((await thrown(act(id, { intent: "compare_show", bookId: "HC-GRP-1" }))).status).toBe(400);
  expect(shownIds(id)).toEqual([]);
  const res = await act(id, { intent: "compare_show", bookId: "HC-GRP-2-ES" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(shownIds(id)).toEqual(["HC-GRP-2-ES"]);
  expect((await act(id, { intent: "compare_unshow", bookId: "HC-GRP-2-ES" })).status).toBe(302);
  expect(shownIds(id)).toEqual([]);
});

test("compare_undismiss returns a dismissed book to the missing rows", async () => {
  const id = seedCompare("Compare Undismiss", { follow: true });
  await act(id, { intent: "compare_dismiss", bookId: "HC-CMP-3" });
  const kind = async () => (await load(id)).compare.groups[0].rows[2].kind;
  expect(await kind()).toBe("dismissed");
  const res = await act(id, { intent: "compare_undismiss", bookId: "HC-CMP-3" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(await kind()).toBe("missing");
});

test("compare_contents adds a typed story, ignores a blank title, and compare_story_remove deletes it", async () => {
  const id = seedCompare("Compare Stories");
  const wid = deluxeId(id);
  const f = { intent: "compare_contents", workId: String(wid) };
  expect((await act(id, { ...f, storyTitle: "   ", storyPosition: "" })).status).toBe(302);
  expect(storyRows(wid)).toEqual([]);
  expect((await thrown(act(id, { ...f, storyTitle: "Lost Tale", storyPosition: "abc" }))).status).toBe(400);
  expect(storyRows(wid)).toEqual([]);
  expect((await act(id, { ...f, storyTitle: "Lost Tale", storyPosition: "1.5" })).status).toBe(302);
  const [story] = storyRows(wid);
  expect(story).toMatchObject({ title: "Lost Tale", position: 1.5, seriesId: id });
  expect((await thrown(act(id, { intent: "compare_story_remove", storyId: "x" }))).status).toBe(400);
  expect(storyRows(wid)).toHaveLength(1);
  const res = await act(id, { intent: "compare_story_remove", storyId: String(story.id) });
  expect(res.status).toBe(302);
  expect(storyRows(wid)).toEqual([]);
  // storyRemove on compare_contents removes too
  await act(id, { ...f, storyTitle: "Second Tale" });
  const [second] = storyRows(wid);
  expect(second.title).toBe("Second Tale");
  await act(id, { ...f, storyRemove: String(second.id) });
  expect(storyRows(wid)).toEqual([]);
});

test("compare_contents saves several new stories in one submit, and removals with additions together", async () => {
  const id = seedCompare("Compare Many Stories");
  const wid = deluxeId(id);
  const send = async (pairs: [string, string][]) => {
    const body = new URLSearchParams({ intent: "compare_contents", workId: String(wid) });
    for (const [k, v] of pairs) body.append(k, v);
    const { action } = await import("../app/routes/_app.series_.$id");
    return (action as any)({ request: await authedRequest(`http://x/series/${id}`, { method: "POST", body }), params: { id: String(id) } });
  };
  expect((await send([["storyTitle", "One"], ["storyPosition", "1"], ["storyTitle", "Two"], ["storyPosition", ""], ["storyTitle", "three"], ["storyPosition", "3.5"]])).status).toBe(302);
  expect(storyRows(wid).map((r) => [r.title, r.position])).toEqual([["One", 1], ["Two", null], ["three", 3.5]]);
  const [one, two] = storyRows(wid);
  expect((await send([["storyRemove", String(one.id)], ["storyRemove", String(two.id)], ["storyTitle", "Four"], ["storyPosition", "4"], ["storyTitle", "THREE"], ["storyPosition", ""]])).status).toBe(302);
  expect(storyRows(wid).map((r) => r.title)).toEqual(["three", "Four"]);
  // A bad position anywhere, or a bad id, is a 400 and nothing is written.
  expect((await thrown(send([["storyTitle", "Five"], ["storyPosition", "5"], ["storyTitle", "Six"], ["storyPosition", "x"]]))).status).toBe(400);
  expect((await thrown(send([["storyRemove", "abc"], ["storyTitle", "Five"], ["storyPosition", "5"]]))).status).toBe(400);
  expect(storyRows(wid).map((r) => r.title)).toEqual(["three", "Four"]);
  // A refused contents save (a book outside the list) writes no stories either.
  expect((await thrown(send([["bookId", "HC-NOPE"], ["storyTitle", "Seven"], ["storyPosition", "7"]]))).status).toBe(400);
  expect(storyRows(wid).map((r) => r.title)).toEqual(["three", "Four"]);
});

test("compare_add refuses a typed-story ref", async () => {
  const id = seedCompare("Compare Typed Add");
  const before = getDb().select().from(seriesWork).where(eq(seriesWork.seriesId, id)).all().length;
  expect((await thrown(act(id, { intent: "compare_add", bookId: "typed:1", status: "read" }))).status).toBe(400);
  expect(getDb().select().from(seriesWork).where(eq(seriesWork.seriesId, id)).all()).toHaveLength(before);
});

test("compare_keep_in_collection needs confirmation for read history, then deletes the work", async () => {
  const id = seedCompare("Compare Keep Only");
  await act(id, { intent: "compare_add", bookId: "HC-CMP-3", status: "want_to_read" });
  const fall = getDb().select({ id: work.id }).from(work).where(eq(work.title, "Compare Fall")).get()!.id;
  await act(id, { intent: "compare_add", bookId: "HC-CMP-4", status: "want_to_read" });
  const end = getDb().select({ id: work.id }).from(work).where(eq(work.title, "Compare End")).get()!.id;
  expect((await act(id, { intent: "compare_contents", workId: String(end), bookId: "HC-CMP-3" })).status).toBe(302);
  if (!getDb().select().from(consumptionEvent).where(eq(consumptionEvent.workId, fall)).get()) {
    getDb().insert(consumptionEvent).values({ workId: fall, source: "manual", occurredAt: "2026-01-01" }).run();
  }
  const refused = await act(id, { intent: "compare_keep_in_collection", workId: String(fall) });
  expect(refused.status).toBe(302);
  expect(decodeURIComponent(refused.headers.get("Location")!)).toContain("compareError=Tick the confirmation");
  expect(getDb().select().from(work).where(eq(work.id, fall)).get()).toBeDefined();
  const ok = await act(id, { intent: "compare_keep_in_collection", workId: String(fall), confirmHistory: "1" });
  expect(ok.status).toBe(302);
  expect(ok.headers.get("Location")).toBe(`/series/${id}`);
  expect(getDb().select().from(work).where(eq(work.id, fall)).get()).toBeUndefined();
});

test("compare_collection flags and unflags a work; bad workId or on is a 400; a work outside the series is refused", async () => {
  const id = seedCompare("Compare Collection Flag");
  const wid = deluxeId(id);
  const flagOf = (w: number) => getDb().select().from(work).where(eq(work.id, w)).get()!.isCollection;
  expect(flagOf(wid)).toBeNull();
  const res = await act(id, { intent: "compare_collection", workId: String(wid), on: "1" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(flagOf(wid)).toBe(true);
  expect((await act(id, { intent: "compare_collection", workId: String(wid), on: "0" })).status).toBe(302);
  expect(flagOf(wid)).toBe(false);
  expect((await thrown(act(id, { intent: "compare_collection", workId: "abc", on: "1" }))).status).toBe(400);
  expect((await thrown(act(id, { intent: "compare_collection", workId: String(wid), on: "yes" }))).status).toBe(400);
  expect((await thrown(act(id, { intent: "compare_collection", workId: String(wid) }))).status).toBe(400);
  expect(flagOf(wid)).toBe(false);
  const other = seedCompare("Compare Collection Other");
  const outsider = deluxeId(other);
  expect(outsider).not.toBe(wid);
  const refused = await thrown(act(id, { intent: "compare_collection", workId: String(outsider), on: "1" }));
  expect(refused.status).toBe(400);
  expect(flagOf(outsider)).toBeNull();
});

function seedMatched(name: string, hardcoverSeriesId: number): number {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: `${name}-1`, title: `${name} Seed`, authors: ["Bulk Testauthor"],
    isbns: [], seriesName: name, seriesPosition: 9 });
  const id = db.select().from(series).all().find((s) => s.name === name)!.id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId, hardcoverName: name, hardcoverSlug: name.toLowerCase().replace(/ /g, "-") })
    .where(eq(series.id, id)).run();
  return id;
}

const entryOf = (w: number) => getDb().select().from(libraryEntry).where(eq(libraryEntry.workId, w)).get();
const compareErrorOf = (res: Response) =>
  new URL(res.headers.get("Location")!, "http://x").searchParams.get("compareError");

test("compare_status sets any library status on a series work; a bad status or workId is a 400", async () => {
  const id = seedCompare("Compare Status Intent");
  const wid = deluxeId(id);
  const res = await act(id, { intent: "compare_status", workId: String(wid), status: "excluded" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(entryOf(wid)?.status).toBe("excluded");
  const again = await act(id, { intent: "compare_status", workId: String(wid), status: "abandoned" });
  expect(again.headers.get("Location")).toBe(`/series/${id}`);
  expect(entryOf(wid)?.status).toBe("abandoned");
  expect((await thrown(act(id, { intent: "compare_status", workId: String(wid), status: "bogus" }))).status).toBe(400);
  expect((await thrown(act(id, { intent: "compare_status", workId: "abc", status: "read" }))).status).toBe(400);
  expect(entryOf(wid)?.status).toBe("abandoned");
});

test("compare_mark_read on a series whose Hardcover list is not cached redirects with the cold-cache message", async () => {
  const id = seedMatched("Cold Tales Intent", 9005);
  const cold = await act(id, { intent: "compare_mark_read", group: "main:", bookId: "HC-TLS-1" });
  expect(cold.status).toBe(302);
  expect(compareErrorOf(cold)).toBe(COLD_CACHE_MESSAGE);
  // positive control: once listed, the same post does not produce the cold-cache error
  await act(id, { intent: "compare_load" });
  const warm = await act(id, { intent: "compare_mark_read", group: "main:", bookId: "HC-TLS-1" });
  expect(compareErrorOf(warm)).not.toBe(COLD_CACHE_MESSAGE);
});

test("compare_add_all adds every missing member with the chosen status; a bad status is a 400", async () => {
  const id = seedMatched("Flag Saga", 9007);
  await act(id, { intent: "compare_load" });
  const titles = () => getDb().select({ id: work.id, title: work.title }).from(seriesWork).innerJoin(work, eq(work.id, seriesWork.workId))
    .where(eq(seriesWork.seriesId, id)).all();
  expect(titles().map((w) => w.title)).not.toContain("Flag One");
  expect((await thrown(act(id, { intent: "compare_add_all", group: "main:", status: "abandoned" }))).status).toBe(400);
  expect(titles().map((w) => w.title)).not.toContain("Flag One");
  const res = await act(id, { intent: "compare_add_all", group: "main:", status: "want_to_read" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  for (const t of ["Flag One", "Flag Two"]) {
    const w = titles().find((x) => x.title === t);
    expect(res.headers.get("Location"), t).toBe(`/series/${id}`);
    expect(w, t).toBeDefined();
    expect(entryOf(w!.id)?.status).toBe("want_to_read");
  }
});

const answerRows = (seriesId: number, workId: number) => ({
  rejected: getDb().select().from(pairingRejection).where(eq(pairingRejection.workId, workId)).all(),
  kept: getDb().select().from(keptPosition).where(eq(keptPosition.workId, workId)).all().filter((k) => k.seriesId === seriesId),
  ok: getDb().select().from(unlistedOk).where(eq(unlistedOk.workId, workId)).all().filter((k) => k.seriesId === seriesId),
});
// Identity links are global across the shared db, so earlier tests hold the fixture's books; take the book back first.
async function pairTo(id: number, wid: number, bookId: string) {
  getDb().delete(externalId).where(eq(externalId.value, bookId)).run();
  await act(id, { intent: "compare_pair", workId: String(wid), bookId });
}
const unlistedTitles = (c: any) => c.groups.flatMap((g: any) => g.unlisted).map((w: any) => w.title);

test("compare_reject unpairs the work for good and the loader lists it as unlisted", async () => {
  const id = seedCompare("Compare Reject");
  const wid = deluxeId(id);
  await pairTo(id, wid, "HC-CMP-2");
  const paired = (await load(id)).compare;
  expect(paired.groups[0].rows[1]).toMatchObject({ kind: "owned" });
  expect(unlistedTitles(paired)).not.toContain("Compare Reject Rising Deluxe");

  const res = await act(id, { intent: "compare_reject", workId: String(wid), bookId: "HC-CMP-2" });
  expect(res.status).toBe(302);
  expect(answerRows(id, wid).rejected.map((r) => r.hardcoverBookId)).toEqual(["HC-CMP-2"]);
  expect(hardcoverLinks().filter((l) => l.entityId === wid)).toEqual([]);
  const after = (await load(id)).compare;
  expect(after.groups[0].rows[1]).toMatchObject({ kind: "missing" });
  expect(unlistedTitles(after)).toContain("Compare Reject Rising Deluxe");
});

test("compare_reject without a book id, with a bad work, or for a work outside the series is a 400", async () => {
  const id = seedCompare("Compare Reject Bad");
  const wid = deluxeId(id);
  const other = seedCompare("Compare Reject Other");
  expect((await thrown(act(id, { intent: "compare_reject", workId: String(wid) }))).status).toBe(400);
  expect((await thrown(act(id, { intent: "compare_reject", workId: "abc", bookId: "HC-CMP-2" }))).status).toBe(400);
  expect((await thrown(act(id, { intent: "compare_reject", workId: String(deluxeId(other)), bookId: "HC-CMP-2" }))).status).toBe(400);
  expect(getDb().select().from(pairingRejection).where(eq(pairingRejection.workId, wid)).all()).toEqual([]);
  // positive control: a work in the series with a book id is accepted
  expect((await act(id, { intent: "compare_reject", workId: String(wid), bookId: "HC-CMP-2" })).status).toBe(302);
  expect(answerRows(id, wid).rejected).toHaveLength(1);
});

test("compare_keep_position keeps the number: the numbers problem goes away", async () => {
  const id = seedCompare("Compare Keep");
  const wid = deluxeId(id);
  await pairTo(id, wid, "HC-CMP-2");
  const rowOf = async () => (await load(id)).compare.groups[0].rows[1];
  expect(rowProblem(await rowOf())).toMatchObject({ kind: "numbers", yours: 9, theirs: 2 });

  const res = await act(id, { intent: "compare_keep_position", workId: String(wid) });
  expect(res.status).toBe(302);
  expect(answerRows(id, wid).kept).toMatchObject([{ hardcoverBookId: "HC-CMP-2", hardcoverPosition: 2 }]);
  expect(rowProblem(await rowOf())).toBeNull();
  expect(getDb().select().from(seriesWork).where(eq(seriesWork.workId, wid)).all().find((s) => s.seriesId === id)!.position).toBe(9);
});

test("compare_keep_position on a work with no Hardcover link, a bad work id or a work outside the series is a 400", async () => {
  const id = seedCompare("Compare Keep Bad");
  const wid = deluxeId(id);
  expect((await thrown(act(id, { intent: "compare_keep_position", workId: String(wid) }))).status).toBe(400);
  expect((await thrown(act(id, { intent: "compare_keep_position", workId: "0" }))).status).toBe(400);
  expect((await thrown(act(id, { intent: "compare_keep_position", workId: String(deluxeId(seedCompare("Compare Keep Other"))) }))).status).toBe(400);
  expect(answerRows(id, wid).kept).toEqual([]);
  await pairTo(id, wid, "HC-CMP-2");
  expect((await act(id, { intent: "compare_keep_position", workId: String(wid) })).status).toBe(302);
  expect(answerRows(id, wid).kept).toHaveLength(1);
});

test("compare_unlisted_ok clears the unlisted problem", async () => {
  const id = seedCompare("Compare Unlisted Ok");
  const wid = deluxeId(id);
  const rowOf = async () => (await load(id)).compare.groups.flatMap((g: any) => g.unlisted).find((w: any) => w.workId === wid);
  expect(unlistedProblem(await rowOf())).toMatchObject({ kind: "unlisted" });
  const res = await act(id, { intent: "compare_unlisted_ok", workId: String(wid) });
  expect(res.status).toBe(302);
  expect(answerRows(id, wid).ok).toHaveLength(1);
  expect(unlistedProblem(await rowOf())).toBeNull();
});

test("compare_unlisted_ok with a bad work id or a work outside the series is a 400", async () => {
  const id = seedCompare("Compare Unlisted Bad");
  const wid = deluxeId(id);
  expect((await thrown(act(id, { intent: "compare_unlisted_ok", workId: "abc" }))).status).toBe(400);
  expect((await thrown(act(id, { intent: "compare_unlisted_ok", workId: String(deluxeId(seedCompare("Compare Unlisted Other"))) }))).status).toBe(400);
  expect(answerRows(id, wid).ok).toEqual([]);
  expect((await act(id, { intent: "compare_unlisted_ok", workId: String(wid) })).status).toBe(302);
  expect(answerRows(id, wid).ok).toHaveLength(1);
});

test("pairing clears an earlier Keep # and It's fine", async () => {
  for (const intent of ["compare_pair", "compare_link"]) {
    const id = seedCompare(`Compare Clears ${intent}`);
    const wid = deluxeId(id);
    await pairTo(id, wid, "HC-CMP-2");
    await act(id, { intent: "compare_keep_position", workId: String(wid) });
    await act(id, { intent: "compare_unlisted_ok", workId: String(wid) });
    expect(answerRows(id, wid).kept).toHaveLength(1);
    expect(answerRows(id, wid).ok).toHaveLength(1);
    getDb().delete(externalId).where(eq(externalId.value, "HC-CMP-2")).run();
    const res = await act(id, { intent, workId: String(wid), bookId: "HC-CMP-2" });
    expect(res.status).toBe(302);
    expect(answerRows(id, wid), intent).toMatchObject({ kept: [], ok: [] });
  }
});

test("pairing a book the work was told is not that book overrides the earlier Not this book", async () => {
  const id = seedCompare("Compare Reject Then Pair");
  const wid = deluxeId(id);
  await pairTo(id, wid, "HC-CMP-2");
  await act(id, { intent: "compare_reject", workId: String(wid), bookId: "HC-CMP-2" });
  expect(answerRows(id, wid).rejected).toHaveLength(1);
  const res = await act(id, { intent: "compare_pair", workId: String(wid), bookId: "HC-CMP-2" });
  expect(res.status).toBe(302);
  expect(answerRows(id, wid).rejected).toEqual([]);
  expect((await load(id)).compare.groups[0].rows[1]).toMatchObject({ kind: "owned", work: { workId: wid } });
});

test("compare_reject for a book outside the list is a 400 and changes nothing", async () => {
  const id = seedCompare("Compare Reject Forged");
  const wid = deluxeId(id);
  await pairTo(id, wid, "HC-CMP-2");
  await act(id, { intent: "compare_keep_position", workId: String(wid) });
  const links = hardcoverLinks().map((l) => `${l.entityId}:${l.value}`).sort();
  expect((await thrown(act(id, { intent: "compare_reject", workId: String(wid), bookId: "HC-NOPE" }))).status).toBe(400);
  expect(answerRows(id, wid).rejected).toEqual([]);
  expect(answerRows(id, wid).kept).toHaveLength(1);
  expect(hardcoverLinks().map((l) => `${l.entityId}:${l.value}`).sort()).toEqual(links);
  expect(links).toContain(`${wid}:HC-CMP-2`);
  // positive control: a real list member is accepted
  expect((await act(id, { intent: "compare_reject", workId: String(wid), bookId: "HC-CMP-2" })).status).toBe(302);
  expect(answerRows(id, wid).rejected).toHaveLength(1);
});

test("finishing a collection from its series page finishes its stories, and answers with what Undo needs", async () => {
  const { collectionItem } = await import("../app/db/schema");
  const { upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const id = seedCompare("Compare Finish");
  const wid = deluxeId(id);
  const db = getDb();
  const story = ingestCandidate(db, { provider: "t", externalId: "finish-story", title: "Finish Story", authors: ["F"], isbns: [] }).workId;
  upsertLibraryEntry(db, story, { status: "want_to_read" });
  upsertLibraryEntry(db, wid, { status: "in_progress" });
  db.insert(collectionItem).values({ collectionWorkId: wid, title: "Finish Story", workId: story, createdAt: "x" }).run();
  db.update(work).set({ isCollection: true }).where(eq(work.id, wid)).run();
  const res = await act(id, { intent: "compare_status", workId: String(wid), status: "read" }) as any;
  expect(res.data.notice).toMatchObject({ workId: String(wid), text: "Marked Read, with 1 story in it", undo: { intent: "restore_statuses" } });
  expect(JSON.parse(res.data.notice.undo.was).map((w: any) => [w.workId, w.status])).toEqual([[wid, "in_progress"], [story, "want_to_read"]]);
});
