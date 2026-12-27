import bcrypt from "bcryptjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeAll, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import {
  creator, follow, followSuppression, gapIgnore, importBatch, importItem, libraryEntry, release, series, seriesWork, work, workCreator,
} from "../app/db/schema";
import { matchKey } from "../app/lib/normalize";
import { findDuplicateWorkGroups } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { listDataGaps } from "../app/lib/tidy.server";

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

async function post(form: Record<string, string>) {
  const { action } = await import("../app/routes/_app.tidy");
  const fd = new FormData();
  for (const [k, v] of Object.entries(form)) fd.set(k, v);
  return (await (action as any)({
    request: await authedRequest("http://x/tidy", { method: "POST", body: fd }),
  })) as Response;
}

function addWork(title: string, o: { year?: number | null; creatorName?: string | null } = {}) {
  const db = getDb();
  const [w] = db.insert(work).values({
    title, firstPublicationYear: o.year === undefined ? 2000 : o.year,
  }).returning().all();
  const name = o.creatorName === undefined ? `Author of ${title}` : o.creatorName;
  if (name !== null) {
    const c = db.select().from(creator).where(eq(creator.name, name)).all()[0]
      ?? db.insert(creator).values({ name }).returning().all()[0];
    db.insert(workCreator).values({ workId: w.id, creatorId: c.id }).run();
  }
  return w.id;
}

function seedInboxRelease(title: string) {
  const db = getDb();
  const [s] = db.insert(series).values({ name: `Followed for ${title}` }).returning().all();
  const [f] = db.insert(follow).values({ targetType: "series", targetId: s.id, status: "active" }).returning().all();
  const [r] = db.insert(release).values({
    followId: f.id, title, provider: "stub", providerRef: `ref-${title}`,
    matchKey: matchKey(title, "Frank Herbert"), state: "new",
    rawData: JSON.stringify({ provider: "stub", externalId: `ref-${title}`, title, authors: ["Frank Herbert"], isbns: [] }),
  }).returning().all();
  return { seriesId: s.id, releaseId: r.id };
}

function seedSuggestableSeries(name: string) {
  const db = getDb();
  const [s] = db.insert(series).values({ name }).returning().all();
  for (const pos of [1, 2]) {
    const w = addWork(`${name} ${pos}`);
    db.insert(seriesWork).values({ seriesId: s.id, workId: w, position: pos }).run();
    db.insert(libraryEntry).values({ workId: w, status: "read" }).run();
  }
  return s.id;
}

const gapRows = () => getDb().select().from(gapIgnore).all();

// This test runs first, on an empty database, because it asserts exact counts.
test("the loader returns every section", async () => {
  const db = getDb();
  const twinA = addWork("Twin Book", { creatorName: "Twin Author" });
  const twinB = addWork("Twin Book", { creatorName: "Twin Author" });
  const noCreators = addWork("Orphan Book", { creatorName: null });
  const noYear = addWork("Undated Book", { year: null });
  const [gapSeries] = db.insert(series).values({ name: "Gap Series" }).returning().all();
  const unplaced = addWork("Unplaced Book");
  db.insert(seriesWork).values({ seriesId: gapSeries.id, workId: unplaced, position: null }).run();
  seedInboxRelease("Fresh Release");
  for (let i = 1; i <= 6; i++) seedSuggestableSeries(`Suggestable ${i}`);

  const { loader } = await import("../app/routes/_app.tidy");
  const data = await (loader as any)({ request: await authedRequest("http://x/tidy") });
  expect(data.duplicates).toHaveLength(1);
  expect(data.duplicates[0].works.map((w: any) => w.id).sort()).toEqual([twinA, twinB].sort());
  expect(data.releases.groups).toHaveLength(1);
  expect(data.suggestions).toHaveLength(6);
  expect(data.checkState.kind).toBe("idle");
  expect(data.gaps.seriesPosition).toEqual([
    { seriesId: gapSeries.id, seriesName: "Gap Series", workId: unplaced, title: "Unplaced Book" },
  ]);
  expect(data.gaps.noCreators).toEqual([{ workId: noCreators, title: "Orphan Book" }]);
  expect(data.gaps.noYear).toEqual([{ workId: noYear, title: "Undated Book", mediaType: "book" }]);
});

test("ignore_gap hides the item and redirects to /tidy", async () => {
  const w = addWork("Ignorable", { year: null });
  expect(listDataGaps(getDb()).noYear.map((g) => g.workId)).toContain(w);

  const res = await post({ intent: "ignore_gap", kind: "no_year", workId: String(w) });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/tidy");
  expect(listDataGaps(getDb()).noYear.map((g) => g.workId)).not.toContain(w);
});

test("ignore_gap on a series position stores that series and hides only that pairing", async () => {
  const db = getDb();
  const [s1] = db.insert(series).values({ name: "Pair One" }).returning().all();
  const [s2] = db.insert(series).values({ name: "Pair Two" }).returning().all();
  const w = addWork("In Two Series");
  db.insert(seriesWork).values([
    { seriesId: s1.id, workId: w, position: null },
    { seriesId: s2.id, workId: w, position: null },
  ]).run();
  const pairs = () => listDataGaps(db).seriesPosition.filter((g) => g.workId === w).map((g) => g.seriesId);
  expect(pairs().sort()).toEqual([s1.id, s2.id].sort());

  const res = await post({ intent: "ignore_gap", kind: "series_position", workId: String(w), seriesId: String(s1.id) });
  expect(res.status).toBe(302);
  expect(pairs()).toEqual([s2.id]);
});

test.each([
  { kind: "no_cover", workId: "1" },
  { kind: "no_year", workId: "x" },
  { kind: "no_year", workId: "0" },
  { kind: "series_position", workId: "1" },
  { kind: "series_position", workId: "1", seriesId: "0" },
] as Record<string, string>[])("ignore_gap rejects %o with 400 and writes nothing", async (form) => {
  const before = gapRows().length;
  let caught: any;
  try { await post({ intent: "ignore_gap", ...form }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
  expect(gapRows()).toHaveLength(before);
});

test("ignore_gap for a non-series kind ignores a stray seriesId", async () => {
  const w = addWork("Stray Series Id", { year: null });
  const res = await post({ intent: "ignore_gap", kind: "no_year", workId: String(w), seriesId: "junk" });
  expect(res.status).toBe(302);
  expect(gapRows().find((r) => r.workId === w)?.seriesId).toBe(0);
});

test("release adds posted to /tidy come back to /tidy", async () => {
  const a = seedInboxRelease("Added Here");
  const added = await post({ intent: "add", releaseId: String(a.releaseId), status: "want_to_read" });
  expect(added.status).toBe(302);
  expect(added.headers.get("Location")).toBe("/tidy");
  expect(getDb().select().from(release).where(eq(release.id, a.releaseId)).all()[0].state).toBe("added");

  const b = seedInboxRelease("Added Elsewhere");
  const elsewhere = await post({ intent: "add_elsewhere", releaseId: String(b.releaseId), status: "want_to_read" });
  expect(elsewhere.status).toBe(302);
  expect(elsewhere.headers.get("Location")).toMatch(/^\/works\/\d+$/);

  const c = seedInboxRelease("Dismissed Here");
  const dismissed = await post({ intent: "dismiss_selected", releaseId: String(c.releaseId) });
  expect(dismissed.status).toBe(302);
  expect(dismissed.headers.get("Location")).toBe("/tidy");
  expect(getDb().select().from(release).where(eq(release.id, c.releaseId)).all()[0].state).toBe("dismissed");
});

test("follow and dismiss from /tidy come back to /tidy", async () => {
  const db = getDb();
  const toFollow = seedSuggestableSeries("Follow Me");
  const followed = await post({ intent: "follow", seriesId: String(toFollow) });
  expect(followed.status).toBe(302);
  expect(followed.headers.get("Location")).toBe("/tidy");
  expect(db.select().from(follow).where(and(eq(follow.targetType, "series"), eq(follow.targetId, toFollow))).all()
    .map((f) => f.status)).toEqual(["active"]);

  const toDismiss = seedSuggestableSeries("Dismiss Me");
  const dismissed = await post({ intent: "dismiss", seriesId: String(toDismiss) });
  expect(dismissed.status).toBe(302);
  expect(dismissed.headers.get("Location")).toBe("/tidy");
  expect(db.select().from(followSuppression).where(eq(followSuppression.targetId, toDismiss)).all()).toHaveLength(1);
});

test("an unknown intent is a 400", async () => {
  let caught: any;
  try { await post({ intent: "nonsense" }); } catch (e) { caught = e; }
  expect(caught.status).toBe(400);
});

async function render(over: Record<string, unknown>): Promise<string> {
  const route = await import("../app/routes/_app.tidy");
  const request = await authedRequest("http://x/tidy");
  const data = { ...(await (route.loader as any)({ request, params: {} })), ...over };
  const Stub = createRoutesStub([{ id: "tidy", path: "/tidy", Component: route.default as any, loader: () => data }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/tidy"], hydrationData: { loaderData: { tidy: data } } }));
}

test("the page renders the four sections in order, with linked, ignorable gap items", async () => {
  const html = await render({
    gaps: {
      seriesPosition: [{ seriesId: 11, seriesName: "Saga", workId: 21, title: "Unplaced" }],
      noCreators: [{ workId: 22, title: "Nameless" }],
      noYear: [{ workId: 23, title: "Undated", mediaType: "book" }, { workId: 24, title: "Filmy", mediaType: "movie" }],
      newlyPublished: [], waiting: [], sameNumber: [], missingNumber: [],
    },
  });
  const at = ["Possible duplicates", "New releases", "Suggested follows", "Data gaps"].map((t) => {
    const m = html.match(new RegExp(`<h2[^>]*>${t}(?:<|\\s)`));
    expect(m, t).not.toBeNull();
    return m!.index!;
  });
  expect([...at].sort((a, b) => a - b)).toEqual(at);

  const gapSection = html.slice(html.indexOf("Data gaps"));
  // A book opens in Edit, at the field to fix.
  expect(gapSection).toContain('href="/works/21?edit=1#field-series-11"');
  expect(gapSection).toContain('href="/series/11"');
  expect(gapSection).toContain('href="/works/22?edit=1#field-creators"');
  expect(gapSection).toContain('href="/works/23?edit=1#field-published"');
  const ignores = gapSection.match(/<button[^>]*>Ignore<\/button>/g) ?? [];
  expect(ignores).toHaveLength(4);
  expect(gapSection).toMatch(/<summary[^>]*>No year\s/);
  expect(gapSection).not.toContain("Books with no year");
  const row = (id: number) => gapSection.match(new RegExp(`<li[^>]*>(?:(?!</li>)[\\s\\S])*href="/works/${id}\\?edit=1#[^"]*"[\\s\\S]*?</li>`))?.[0] ?? "";
  expect(row(24)).toContain(">Movie<");
  expect(row(23)).toContain("Undated");
  expect(row(23)).not.toMatch(/>(Book|Movie|TV|Podcast)</);
  const seriesForm = gapSection.match(/<form[^>]*>(?:(?!<\/form>)[\s\S])*value="series_position"[\s\S]*?<\/form>/)?.[0] ?? "";
  expect(seriesForm).toContain('name="seriesId" value="11"');
  expect(seriesForm).toContain('name="workId" value="21"');
  expect(seriesForm).toContain('name="intent" value="ignore_gap"');
});

test("empty sections still render with Nothing here.", async () => {
  const html = await render({
    duplicates: [], releases: { groups: [] }, suggestions: [],
    gaps: { seriesPosition: [], noCreators: [], noYear: [], newlyPublished: [], waiting: [], sameNumber: [], missingNumber: [] },
  });
  for (const t of ["Possible duplicates", "New releases", "Suggested follows", "Data gaps"]) {
    expect(html).toMatch(new RegExp(`<h2[^>]*>${t}(?:<|\\s)`));
  }
  expect(html.match(/Nothing here\./g)!.length).toBeGreaterThanOrEqual(3);
});

test.each([
  { name: "with releases", over: {} },
  { name: "empty", over: { releases: { groups: [] } } },
])("summaries hold only the heading, and the release controls sit in the body ($name)", async ({ over }) => {
  const html = await render(over);
  const summaries = [...html.matchAll(/<summary[^>]*>([\s\S]*?)<\/summary>/g)].map((m) => m[1]);
  const releaseSummary = summaries.find((s) => s.includes("New releases"));
  expect(releaseSummary).toBeDefined();
  for (const s of summaries) {
    expect(s).not.toMatch(/<form|<a |<details|<button/);
  }
  const body = html.slice(html.indexOf("New releases"), html.indexOf("Suggested follows"));
  expect(body).toContain('name="intent" value="check"');
  expect(body).toContain('href="/releases"');
});

test("not_duplicate dismisses the pair and redirects to /tidy", async () => {
  const a = addWork("Dismiss Twin", { creatorName: "Dismiss Author" });
  const b = addWork("Dismiss Twin", { creatorName: "Dismiss Author" });
  const has = () => findDuplicateWorkGroups(getDb()).some((g) => g.works.some((w) => w.id === a));
  expect(has()).toBe(true);
  const res = await post({ intent: "not_duplicate", workId: String(a), otherIds: String(b) });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/tidy");
  expect(has()).toBe(false);
});

test.each([{ otherIds: "" }, { otherIds: "x,2" }])("not_duplicate with otherIds=$otherIds is a 400", async ({ otherIds }) => {
  const res = await post({ intent: "not_duplicate", workId: "1", otherIds }).catch((e) => e);
  expect(res.status).toBe(400);
});

test("set_series_kind sets the kind, keeps position, redirects; bad kind is a 400", async () => {
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Kind Series" }).returning().all();
  const w = addWork("Kind Book");
  db.insert(seriesWork).values({ seriesId: s.id, workId: w, position: null }).run();
  const row = () => db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, s.id), eq(seriesWork.workId, w))).all()[0];

  const bad = await post({ intent: "set_series_kind", seriesId: String(s.id), workId: String(w), kind: "novella" }).catch((e) => e);
  expect(bad.status).toBe(400);
  expect(row().kind).toBeNull();

  const res = await post({ intent: "set_series_kind", seriesId: String(s.id), workId: String(w), kind: "stories" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/tidy");
  expect(row().kind).toBe("stories");
  expect(row().position).toBeNull();
});

test("render: Not a duplicate beside Keep this one, and a kind select per no-position row", async () => {
  const html = await render({
    duplicates: [{ key: "k", works: [{ id: 31, title: "Dup A" }, { id: 32, title: "Dup B" }] }],
    gaps: { seriesPosition: [{ seriesId: 11, seriesName: "Saga", workId: 21, title: "Unplaced" }], noCreators: [], noYear: [], newlyPublished: [], waiting: [], sameNumber: [], missingNumber: [] },
  });
  expect(html.match(/>Not a duplicate</g)).toHaveLength(2);
  expect(html.match(/>Keep this one</g)).toHaveLength(2);
  const btn = (label: string) => html.match(new RegExp(`<button[^>]*>\\s*${label}\\s*</button>`))?.[0] ?? "";
  expect(btn("Keep this one")).toContain("border");
  expect(btn("Not a duplicate")).not.toContain("border");
  expect(btn("Not a duplicate")).toContain("hover:underline");
  expect(btn("Not a duplicate")).toContain("focus-visible:outline-gray-600");
  expect(btn("Not a duplicate")).toContain("dark:focus-visible:outline-gray-300");
  expect(html).toContain('name="intent" value="not_duplicate"');
  expect(html).toContain('name="otherIds" value="32"');
  const sel = html.match(/<select[^>]*aria-label="Kind of Unplaced in Saga"[^>]*>[\s\S]*?<\/select>/)?.[0] ?? "";
  for (const l of ["Main series", "Side story", "Short story or novella", "Other book in this world"]) expect(sel).toContain(`>${l}<`);
  expect(html).toContain('name="intent" value="set_series_kind"');
  expect(html).toMatch(/<button[^>]*>Set<\/button>/);
});

test("render: a possible duplicate links to the merge preview of its two books", async () => {
  const links = (html: string) => [...html.matchAll(/<a[^>]*href="([^"]*mergeWith[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => [m[1], m[2]]);
  const pair = await render({ duplicates: [{ key: "k", works: [{ id: 31, title: "Night Ferry" }, { id: 32, title: "Night Ferries" }] }] });
  expect(links(pair)).toEqual([["/works/31?mergeWith=32#library-maintenance", "Compare"]]);
  expect(pair).toContain('aria-label="Compare Night Ferry with Night Ferries"');

  // The preview takes two at a time, so a bigger group gets a link for each of the others, named.
  const three = await render({ duplicates: [{ key: "k", works: [{ id: 31, title: "Fog" }, { id: 32, title: "Fog: A Novel" }, { id: 33, title: "Fog: Stories" }] }] });
  expect(links(three)).toEqual([
    ["/works/31?mergeWith=32#library-maintenance", "Compare with Fog: A Novel"],
    ["/works/31?mergeWith=33#library-maintenance", "Compare with Fog: Stories"],
  ]);
});

test("an Unpublished book with no year waits, and is not a No year gap", async () => {
  const db = getDb();
  const w = addWork("Not Out Yet", { year: null });
  db.update(work).set({ unpublished: true }).where(eq(work.id, w)).run();
  const gaps = listDataGaps(db);
  expect(gaps.noYear.map((g) => g.workId)).not.toContain(w);
  expect(gaps.waiting).toContainEqual({ workId: w, title: "Not Out Yet", year: null, releaseDate: null });
});

test("a newly published book counts toward the badge; a waiting one does not", async () => {
  const { tidyCount } = await import("../app/lib/tidy.server");
  const db = getDb();
  const before = tidyCount(db);
  const waiting = addWork("Still Waiting", { year: 2999 });
  db.update(work).set({ unpublished: true }).where(eq(work.id, waiting)).run();
  expect(tidyCount(db)).toBe(before);
  const out = addWork("Just Out", { year: 2026 });
  db.update(work).set({ publishedNoticeAt: "2026-12-17T00:00:00Z" }).where(eq(work.id, out)).run();
  expect(tidyCount(db)).toBe(before + 1);
  expect(listDataGaps(db).newlyPublished).toContainEqual({ workId: out, title: "Just Out", year: 2026 });
});

test("published_seen clears the notice and redirects to /tidy", async () => {
  const db = getDb();
  const w = addWork("Seen It", { year: 2026 });
  db.update(work).set({ publishedNoticeAt: "2026-12-17T00:00:00Z" }).where(eq(work.id, w)).run();
  const res = await post({ intent: "published_seen", workId: String(w) });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/tidy");
  expect(listDataGaps(db).newlyPublished.map((g) => g.workId)).not.toContain(w);
});

test("the page shows Newly published with a Seen button and Waiting to be published with the expected year", async () => {
  const html = await render({
    gaps: {
      seriesPosition: [], noCreators: [], noYear: [],
      newlyPublished: [{ workId: 31, title: "Fresh Book", year: 2026 }],
      waiting: [{ workId: 32, title: "Future Book", year: 2027 }, { workId: 33, title: "Undated Future", year: null }], sameNumber: [], missingNumber: [],
    },
  });
  expect(html).toContain("Newly published");
  expect(html).toContain('aria-label="Seen Fresh Book"');
  expect(html).toContain("Waiting to be published");
  expect(html).toContain("expected 2027");
  expect(html).toContain("Undated Future");
});

test("a book with a future year but no flag still shows as waiting", async () => {
  const w = addWork("Announced Book", { year: 2999 });
  expect(listDataGaps(getDb()).waiting).toContainEqual({ workId: w, title: "Announced Book", year: 2999, releaseDate: null });
});

test("Waiting to be published still shows when there are no data gaps at all", async () => {
  const html = await render({
    gaps: { seriesPosition: [], noCreators: [], noYear: [], newlyPublished: [], waiting: [{ workId: 41, title: "Lone Future Book", year: 2027 }], sameNumber: [], missingNumber: [] },
  });
  expect(html).toContain("Waiting to be published");
  expect(html).toContain("Lone Future Book");
});

test("the page lists a same-number clash with links to the series and both books, and an Ignore", async () => {
  const html = await render({
    gaps: {
      seriesPosition: [], noCreators: [], noYear: [], newlyPublished: [], waiting: [],
      sameNumber: [{ seriesId: 31, seriesName: "Hellblazer", position: 11.5, books: [{ workId: 41, title: "Rake" }, { workId: 42, title: "Last Man Standing" }] }],
      missingNumber: [],
    },
  });
  const gapSection = html.slice(html.indexOf("Data gaps"));
  expect(gapSection).toMatch(/<summary[^>]*>Same number twice\s/);
  const row = gapSection.match(/<li[^>]*>(?:(?!<\/li>)[\s\S])*href="\/series\/31"[\s\S]*?<\/li>/)?.[0] ?? "";
  expect(row).toMatch(/href="\/series\/31"[^>]*>Hellblazer #11\.5</);
  expect(row).toContain('href="/works/41?edit=1#field-series-31"');
  expect(row).toContain('href="/works/42?edit=1#field-series-31"');
  expect(row).toContain('name="intent" value="ignore_same_number"');
  expect(row).toContain('name="seriesId" value="31"');
  expect(row).toContain('name="position" value="11.5"');
});

test("ignore_same_number hides the clash and redirects; a bad position is a 400", async () => {
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Clash Saga" }).returning().all();
  for (const title of ["Clash A", "Clash B"]) db.insert(seriesWork).values({ seriesId: s.id, workId: addWork(title), position: 7 }).run();
  expect(listDataGaps(db).sameNumber.some((g) => g.seriesId === s.id)).toBe(true);
  const res = await post({ intent: "ignore_same_number", seriesId: String(s.id), position: "7" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/tidy");
  expect(listDataGaps(db).sameNumber.some((g) => g.seriesId === s.id)).toBe(false);
  await expect(post({ intent: "ignore_same_number", seriesId: String(s.id), position: "x" })).rejects.toMatchObject({ status: 400 });
});

test("the page lists a series' missing numbers with a link to the series and an Ignore", async () => {
  const html = await render({
    gaps: {
      seriesPosition: [], noCreators: [], noYear: [], newlyPublished: [], waiting: [], sameNumber: [],
      missingNumber: [{ seriesId: 31, seriesName: "Hellblazer", numbers: [8, 9, 17] }],
    },
  });
  const gapSection = html.slice(html.indexOf("Data gaps"));
  expect(gapSection).toMatch(/<summary[^>]*>Missing number\s/);
  const row = gapSection.match(/<li[^>]*>(?:(?!<\/li>)[\s\S])*href="\/series\/31"[\s\S]*?<\/li>/)?.[0] ?? "";
  expect(row).toMatch(/href="\/series\/31"[^>]*>Hellblazer</);
  expect(row).toContain("missing #8, 9, 17");
  expect(row).toContain('name="intent" value="ignore_missing_number"');
  expect(row).toContain('name="seriesId" value="31"');
});

test("ignore_missing_number hides the row and redirects; a bad series is a 400", async () => {
  const db = getDb();
  const [s] = db.insert(series).values({ name: "Holey Saga" }).returning().all();
  setSeriesFollowStatus(db, s.id, "active");
  for (const [title, pos] of [["Holey 1", 1], ["Holey 3", 3]] as const) {
    db.insert(seriesWork).values({ seriesId: s.id, workId: addWork(title), position: pos }).run();
  }
  expect(listDataGaps(db).missingNumber.some((g) => g.seriesId === s.id)).toBe(true);
  const res = await post({ intent: "ignore_missing_number", seriesId: String(s.id) });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/tidy");
  expect(listDataGaps(db).missingNumber.some((g) => g.seriesId === s.id)).toBe(false);
  await expect(post({ intent: "ignore_missing_number", seriesId: "x" })).rejects.toMatchObject({ status: 400 });
});

test("the Data gaps count includes missing-number rows", async () => {
  const html = await render({
    gaps: {
      seriesPosition: [], noCreators: [], noYear: [], newlyPublished: [], waiting: [], sameNumber: [],
      missingNumber: [{ seriesId: 31, seriesName: "Hellblazer", numbers: [8] }],
    },
  });
  expect(html).toMatch(/<h2[^>]*>Data gaps\s*(?:<!-- -->)?\s*<span[^>]*>1<\/span>/);
});

test("a Tidy count badge is neutral at 0 and accent above 0", async () => {
  const badge = (html: string, label: string) => html.match(new RegExp(`${label}[\\s\\S]*?<span class="([^"]*)"`))?.[1] ?? "";
  const html = await render({
    duplicates: [{ key: "k", works: [{ id: 31, title: "Dup A" }, { id: 32, title: "Dup B" }] }],
    releases: { groups: [] },
    suggestions: [],
    gaps: {
      seriesPosition: [{ seriesId: 11, seriesName: "Saga", workId: 21, title: "Unplaced" }],
      noCreators: [], noYear: [], newlyPublished: [],
      waiting: [{ workId: 32, title: "Future Book", year: 2027 }],
      sameNumber: [], missingNumber: [],
    },
  });
  expect(badge(html, "Possible duplicates")).toContain("bg-orange-600");
  expect(badge(html, "New releases")).toContain("bg-gray-100");
  expect(badge(html, "Suggested follows")).toContain("bg-gray-100");
  expect(badge(html, "Data gaps")).toContain("bg-orange-600");
  expect(badge(html, "Series links with no position")).toContain("bg-orange-600");
  expect(badge(html, "Same number twice")).toContain("bg-gray-100");
  expect(badge(html, "Waiting to be published")).toContain("bg-gray-100");
  expect(badge(html, "Waiting to be published")).not.toContain("bg-orange-600");
});

test("the loader returns waiting scans and the page lists them under their section", async () => {
  const db = getDb();
  const [b] = db.insert(importBatch).values({ source: "photo" }).returning().all();
  db.insert(importItem).values({ batchId: b.id, raw: JSON.stringify({ title: "Unreviewed Title", authors: [] }), status: "needs_review" }).run();
  db.insert(importItem).values({ batchId: b.id, raw: JSON.stringify({ title: "Already Added", authors: [] }), status: "resolved" }).run();

  const { loader } = await import("../app/routes/_app.tidy");
  const data = await (loader as any)({ request: await authedRequest("http://x/tidy") });
  expect(data.waiting).toMatchObject([{ batchId: b.id, open: 1, titles: ["Unreviewed Title"] }]);

  const html = await render({});
  const section = html.slice(html.indexOf("Scans waiting for review"));
  expect(section).toContain(`href="/scan/${b.id}"`);
  expect(section).toContain("Unreviewed Title");
  expect(html).not.toContain("Already Added");
});

test("everything that clears a row can be undone, under the words its line uses", async () => {
  const labels = await import("../app/lib/settled");
  const { undo, undoable } = await import("../app/lib/undo.server");
  const { undoAction } = await import("../app/db/schema");
  const { loader } = await import("../app/routes/_app.tidy");
  const db = getDb();
  const lists = async () => {
    const { duplicates, releases, suggestions, gaps } = await (loader as any)({ request: await authedRequest("http://x/tidy") });
    // Not the plots: opening the page starts looking those up.
    return JSON.stringify({ duplicates, finds: releases.groups.flatMap((g: any) => g.rows.map((r: any) => r.title)), suggestions, gaps });
  };
  const inSeries = (name: string, ...positions: (number | null)[]) => {
    const s = db.insert(series).values({ name }).returning().get();
    const works = positions.map((position, i) => {
      const w = addWork(`${name} ${String.fromCharCode(65 + i)}`);
      db.insert(seriesWork).values({ seriesId: s.id, workId: w, position }).run();
      return w;
    });
    return { id: s.id, works };
  };
  const [noYear, noCreator, out] = [addWork("Undo Yearless", { year: null }), addWork("Undo Nobody", { creatorName: null }), addWork("Undo Out")];
  db.update(work).set({ publishedNoticeAt: "2026-01-01T00:00:00.000Z" }).where(eq(work.id, out)).run();
  const [twinA, twinB] = [addWork("Undo Twin", { creatorName: "Twin" }), addWork("Undo Twin: Harbor 1", { creatorName: "Twin" })];
  const loose = inSeries("Undo Loose", null);
  const clash = inSeries("Undo Clash", 1, 1);
  const gap = inSeries("Undo Gap", 1, 3);
  setSeriesFollowStatus(db, gap.id, "active");
  const suggested = seedSuggestableSeries("Undo Suggested");
  const [one, two, three] = ["Undo Fog", "Undo Salt", "Undo Ferry"].map((t) => seedInboxRelease(t).releaseId);

  const actions: [Record<string, string>, string][] = [
    [{ intent: "ignore_gap", kind: "no_year", workId: String(noYear) }, labels.ignoredLabel.no_year("Undo Yearless")],
    [{ intent: "ignore_gap", kind: "no_creators", workId: String(noCreator) }, labels.ignoredLabel.no_creators("Undo Nobody")],
    [{ intent: "ignore_gap", kind: "series_position", workId: String(loose.works[0]), seriesId: String(loose.id) }, labels.ignoredLabel.series_position("Undo Loose A", "Undo Loose")],
    [{ intent: "set_series_kind", workId: String(loose.works[0]), seriesId: String(loose.id), kind: "stories" }, labels.kindLabel("Undo Loose A", "Undo Loose", "stories")],
    [{ intent: "ignore_same_number", seriesId: String(clash.id), position: "1" }, labels.ignoredLabel.same_number("Undo Clash", 1)],
    [{ intent: "ignore_missing_number", seriesId: String(gap.id) }, labels.ignoredLabel.missing_number("Undo Gap")],
    [{ intent: "published_seen", workId: String(out) }, labels.seenLabel("Undo Out")],
    [{ intent: "not_duplicate", workId: String(twinA), otherIds: String(twinB) }, labels.notDuplicateLabel("Undo Twin")],
    [{ intent: "merge_duplicate_work", targetId: String(twinA), sourceIds: String(twinB) }, labels.mergedLabel(["Undo Twin: Harbor 1"], "Undo Twin")],
    [{ intent: "dismiss", seriesId: String(suggested) }, labels.suggestionLabel("Undo Suggested")],
    [{ intent: "dismiss_selected", releaseId: String(one) }, labels.dismissedLabel(["Undo Fog"])],
    [{ intent: "already_have", releaseId: String(three), workId: String(noYear) }, labels.alreadyHaveLabel("Undo Ferry", "Undo Yearless")],
  ];
  for (const [form, label] of actions) {
    db.delete(undoAction).run();
    const before = await lists();
    expect((await post(form)).headers.get("location"), label).toBe("/tidy");
    expect(await lists(), label).not.toBe(before);
    expect(undoable(db).map((u) => u.label)).toEqual([label]);
    undo(db, undoable(db)[0].id);
    expect(await lists(), label).toBe(before);
  }

  // Several at once are one action.
  const { action } = await import("../app/routes/_app.tidy");
  const fd = new FormData();
  fd.set("intent", "dismiss_selected");
  for (const id of [one, two]) fd.append("releaseId", String(id));
  await (action as any)({ request: await authedRequest("http://x/tidy", { method: "POST", body: fd }) });
  expect(undoable(db).map((u) => u.label)).toEqual([labels.dismissedLabel(["Undo Fog", "Undo Salt"])]);
});

test("a find just added or matched comes with the page of its book", async () => {
  const { recentlySettled } = await import("../app/lib/releases.server");
  const db = getDb();
  const [a, b, c] = ["Paged Add", "Paged Have", "Paged Dismiss"].map((t) => seedInboxRelease(t).releaseId);
  const owned = addWork("Paged Owned");
  await post({ intent: "add", releaseId: String(a), status: "want_to_read" });
  await post({ intent: "already_have", releaseId: String(b), workId: String(owned) });
  await post({ intent: "dismiss_selected", releaseId: String(c) });
  const books = recentlySettled(db);
  expect(books[a]).toBe(db.select().from(work).where(eq(work.title, "Paged Add")).get()!.id);
  expect(books[b]).toBe(owned);
  expect(books[c]).toBeUndefined();
  db.update(release).set({ updatedAt: "2026-01-01T00:00:00.000Z" }).where(eq(release.id, a)).run();
  expect(recentlySettled(db)[a]).toBeUndefined();
});

test("render: near-identical duplicates have the differing part marked", async () => {
  const html = await render({
    duplicates: [{ key: "k", works: [{ id: 41, title: "Harbor Lights: Volume 1" }, { id: 42, title: "Harbor Lights: Volume 2" }] }],
  });
  expect(html).toMatch(/Volume <mark[^>]*>1<\/mark>/);
  expect(html).toMatch(/Volume <mark[^>]*>2<\/mark>/);
});
