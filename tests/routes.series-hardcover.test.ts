import { readFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { externalId, series, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { CANON_ISBN, GROUP_ISBN, TALES_ISBN } from "../app/providers/fixture.server";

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

function seedSeries(name: string, isbn: string): number {
  ingestCandidate(getDb(), { provider: "t", externalId: `${name}-1`, title: `${name} One`, authors: ["A"],
    isbns: [isbn], seriesName: name, seriesPosition: 1 });
  return getDb().select().from(series).all().find((s) => s.name === name)!.id;
}

async function act(id: number, fields: Record<string, string>): Promise<Response> {
  const { action } = await import("../app/routes/_app.series_.$id");
  return (action as any)({
    request: await authedRequest(`http://x/series/${id}`, { method: "POST", body: new URLSearchParams(fields) }),
    params: { id: String(id) },
  });
}

async function load(id: number, query = "") {
  const { loader } = await import("../app/routes/_app.series_.$id");
  return (loader as any)({ request: await authedRequest(`http://x/series/${id}${query}`), params: { id: String(id) } });
}

function setHardcover(id: number, status: "matched" | "manual") {
  getDb().update(series).set({ hardcoverSeriesId: 9001, hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga",
    hardcoverStatus: status }).where(eq(series.id, id)).run();
}

const row = (id: number) => getDb().select().from(series).where(eq(series.id, id)).get()!;

/** The series page and the sections it is made of. */
const pageSource = () => ["routes/_app.series_.$id", "components/SeriesHardcover", "components/SeriesBooks", "components/SeriesCandidates", "components/SeriesMaintenance"]
  .map((f) => readFileSync(new URL(`../app/${f}.tsx`, import.meta.url), "utf8")).join("\n");

test("the loader exposes a fresh series' Hardcover state, and hides it with no source", async () => {
  const id = seedSeries("Loader Saga", "9780000000202");
  expect((await load(id)).hardcover).toEqual({ status: null, name: null, slug: null });
  const token = process.env.HARDCOVER_API_TOKEN;
  delete process.env.FIXTURE_PROVIDERS;
  delete process.env.HARDCOVER_API_TOKEN;
  try {
    expect((await load(id)).hardcover).toBeNull();
  } finally {
    process.env.FIXTURE_PROVIDERS = "1";
    if (token !== undefined) process.env.HARDCOVER_API_TOKEN = token;
  }
});

test("hardcover_set with a Hardcover URL sets the series manually", async () => {
  const id = seedSeries("Set Saga", "9780000000203");
  const res = await act(id, { intent: "hardcover_set", ref: "https://hardcover.app/series/canon-saga" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(row(id)).toMatchObject({ hardcoverStatus: "manual", hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga" });
});

test("hardcover_set with a foreign URL reports the error and changes nothing", async () => {
  const id = seedSeries("Bad Ref Saga", "9780000000204");
  const res = await act(id, { intent: "hardcover_set", ref: "https://example.com/x" });
  expect(decodeURIComponent(res.headers.get("Location")!)).toMatch(/hardcoverError=.*URL or id/);
  expect(row(id).hardcoverStatus).toBeNull();
});

test("hardcover_unlink marks the series unlinked", async () => {
  const id = seedSeries("Unlink Saga", "9780000000205");
  setHardcover(id, "matched");
  await act(id, { intent: "hardcover_unlink" });
  expect(row(id)).toMatchObject({ hardcoverStatus: "unlinked", hardcoverName: null, hardcoverSlug: null });
});

test("hardcover_match resolves by ISBN and name", async () => {
  const id = seedSeries("Canon Saga Match", CANON_ISBN);
  const res = await act(id, { intent: "hardcover_match" });
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(row(id)).toMatchObject({ hardcoverStatus: "matched", hardcoverName: "Canon Saga" });
});

test("hardcover_match clears a previous match before resolving", async () => {
  const id = seedSeries("Rematch Saga", "9780000000206");
  setHardcover(id, "manual");
  await act(id, { intent: "hardcover_match" });
  expect(row(id)).toMatchObject({
    hardcoverStatus: "unmatched", hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null,
  });
});

test("set_track_mode sets the series' track mode and redirects back", async () => {
  const id = seedSeries("Track Saga", "9780000000208");
  expect(row(id).trackMode).toBe("volumes");
  const res = await act(id, { intent: "set_track_mode", mode: "issues" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(row(id).trackMode).toBe("issues");
});

test("set_track_mode changes only its own series; an unknown series is a 404", async () => {
  const id = seedSeries("Own Track Saga", "9780000000211");
  const other = seedSeries("Bystander Track Saga", "9780000000212");
  await act(id, { intent: "set_track_mode", mode: "issues" });
  expect(row(id).trackMode).toBe("issues");
  expect(row(other).trackMode).toBe("volumes");
  await expect(act(987654, { intent: "set_track_mode", mode: "issues" })).rejects.toMatchObject({ status: 404 });
});

test("set_track_mode with an unknown mode is a 400 and changes nothing", async () => {
  const id = seedSeries("Bogus Track Saga", "9780000000209");
  expect(row(id).trackMode).toBe("volumes");
  await expect(act(id, { intent: "set_track_mode", mode: "bogus" })).rejects.toMatchObject({ status: 400 });
  expect(row(id).trackMode).toBe("volumes");
});

async function renderPage(id: number, query = "", override: Record<string, unknown> = {}): Promise<string> {
  const route = await import("../app/routes/_app.series_.$id");
  const data = { ...(await load(id, query)), ...override };
  const Stub = createRoutesStub([{ id: "series", path: "/series/:id", Component: route.default as any, loader: () => data }]);
  return renderToStaticMarkup(createElement(Stub, {
    initialEntries: [`/series/${id}${query}`], hydrationData: { loaderData: { series: data } },
  }));
}

const CARD_NEXT_UP = '<strong class="font-semibold">Next up:</strong>';

test("with a Hardcover comparison loaded, the card's Next up comes from it, once", async () => {
  ingestCandidate(getDb(), { provider: "t", externalId: "group-1", title: "Group Dawn", authors: ["Group Testauthor"],
    isbns: [GROUP_ISBN], seriesName: "Group Saga", seriesPosition: 1 });
  const id = getDb().select().from(series).all().find((s) => s.name === "Group Saga")!.id;
  await act(id, { intent: "hardcover_match" });
  await act(id, { intent: "compare_load" });
  const html = await renderPage(id);
  expect(html).toContain("Read up to:");
  expect(html).toContain('aria-label="Compared with Hardcover"');
  // React separates the literal text and the title with a comment in static markup.
  expect(html.replaceAll("<!-- -->", "")).toMatch(new RegExp(`${CARD_NEXT_UP} Group \\w+</p>`));
  expect(html.match(/Next up:/g)).toHaveLength(1);
});

test("with the main series all read, the page names the next unread book in another group", async () => {
  const db = getDb();
  const dawn = ingestCandidate(db, { provider: "t", externalId: "group-1", title: "Group Dawn", authors: ["Group Testauthor"],
    isbns: [GROUP_ISBN], seriesName: "Group Saga", seriesPosition: 1 }).workId;
  const rising = ingestCandidate(db, { provider: "t", externalId: "group-2", title: "Group Rising", authors: ["Group Testauthor"],
    isbns: [], seriesName: "Group Saga", seriesPosition: 2 }).workId;
  upsertLibraryEntry(db, dawn, { status: "read" });
  upsertLibraryEntry(db, rising, { status: "read" });
  const id = db.select().from(series).all().find((s) => s.name === "Group Saga")!.id;
  await act(id, { intent: "hardcover_match" });
  await act(id, { intent: "compare_load" });
  // React separates literal text and expressions with comments in static markup.
  const html = (await renderPage(id)).replaceAll("<!-- -->", "");
  expect(html).toContain(`${CARD_NEXT_UP} Group Side One (Spinoff: Group Side Stories)</p>`);
  expect(html).toContain("Read up to:</strong> Group Rising</p>");
});

test("with no comparison (an unmatched series), the card keeps its Next up line", async () => {
  const id = seedSeries("Unmatched Card Saga", "9780000000210");
  const html = await renderPage(id);
  expect(html).toContain("Read up to:");
  expect(html).toContain(CARD_NEXT_UP);
});

test("with only an unpublished book left, the card says what it is waiting for", async () => {
  const db = getDb();
  const one = ingestCandidate(db, { provider: "t", externalId: "wait-1", title: "Wait One", authors: ["A"], isbns: [], seriesName: "Wait Saga", seriesPosition: 1 }).workId;
  const two = ingestCandidate(db, { provider: "t", externalId: "wait-2", title: "Wait Two", authors: ["A"], isbns: [], seriesName: "Wait Saga", seriesPosition: 2 }).workId;
  upsertLibraryEntry(db, one, { status: "read" });
  db.update(work).set({ unpublished: true }).where(eq(work.id, two)).run();
  const id = db.select().from(series).all().find((s) => s.name === "Wait Saga")!.id;
  const card = async () => (await renderPage(id)).replaceAll("<!-- -->", "");
  expect(await card()).toContain(`${CARD_NEXT_UP} nothing to read yet. Waiting for Wait Two</p>`);
  db.update(work).set({ unpublished: false }).where(eq(work.id, two)).run();
  expect(await card()).toContain(`${CARD_NEXT_UP} Wait Two</p>`);
});

test("a Hardcover intent on an unknown series is a 404", async () => {
  await expect(act(987654, { intent: "hardcover_unlink" })).rejects.toMatchObject({ status: 404 });
});

test("a Hardcover intent with no series source is a 400", async () => {
  const id = seedSeries("No Source Saga", "9780000000207");
  const token = process.env.HARDCOVER_API_TOKEN;
  delete process.env.FIXTURE_PROVIDERS;
  delete process.env.HARDCOVER_API_TOKEN;
  try {
    await expect(act(id, { intent: "hardcover_unlink" })).rejects.toMatchObject({ status: 400 });
  } finally {
    process.env.FIXTURE_PROVIDERS = "1";
    if (token !== undefined) process.env.HARDCOVER_API_TOKEN = token;
  }
});

function between(html: string, startMarker: string, endMarker: string): string {
  const s = html.indexOf(startMarker);
  return s < 0 ? "" : html.slice(s, html.indexOf(endMarker, s));
}
const menu = (html: string) => between(html, 'aria-label="Series actions"', "</details>");

test("an unfollowed series offers Follow in the title row and whole-series actions in the menu", async () => {
  const id = seedSeries("Menu Saga", "9780000000311");
  const html = await renderPage(id);
  const m = menu(html);
  expect(m).toContain("Series actions");
  for (const label of [">Find missing books<", ">Rename…<", ">Merge into another series…<", ">Delete series…<"]) expect(m).toContain(label);
  expect(m).not.toContain(">Archive<");
  expect(m).not.toContain(">Resume watching<");
  expect(html).toContain(">Follow<");
  expect(m).not.toContain(">Follow<");
  expect(html.indexOf(">Follow<")).toBeLessThan(html.indexOf('aria-label="Series actions"'));
  expect(m).toContain('href="/series/' + id + '?manage=rename#series-maintenance"');
  expect(m).toContain('href="/series/' + id + '?manage=merge#series-maintenance"');
  // no rename input by default; paired with the presence under ?manage=rename below
  expect(html).not.toContain('name="name"');
});

test("a followed series offers Archive in the menu, an archived one Resume watching, and neither shows Follow", async () => {
  const id = seedSeries("Follow Menu Saga", "9780000000312");
  await act(id, { intent: "follow", status: "active" });
  const active = await renderPage(id);
  expect(menu(active)).toContain(">Archive<");
  expect(menu(active)).not.toContain(">Resume watching<");
  expect(active).not.toContain(">Follow<");
  await act(id, { intent: "follow", status: "archived" });
  const archived = await renderPage(id);
  expect(menu(archived)).toContain(">Resume watching<");
  expect(menu(archived)).not.toContain(">Archive<");
  expect(archived).not.toContain(">Follow<");
});

test("Series maintenance appears only when asked for, with the right form open", async () => {
  const id = seedSeries("Maint Saga", "9780000000313");
  seedSeries("Zed Other Saga", "9780000000316");
  const none = await renderPage(id);
  expect(none).not.toContain('id="series-maintenance"');

  const rename = await renderPage(id, "?manage=rename");
  const rSection = between(rename, 'id="series-maintenance"', "</section>");
  expect(rSection).toContain('aria-label="Series maintenance"');
  expect(rSection).toContain('name="name"');
  expect(rSection).toMatch(/<details open=""[^>]*><summary[^>]*>Rename…/);
  expect(rSection).not.toMatch(/<details open=""[^>]*><summary[^>]*>Merge into another series…/);

  const merge = await renderPage(id, "?manage=merge");
  const mSection = between(merge, 'id="series-maintenance"', "</section>");
  expect(mSection).toMatch(/<details open=""[^>]*><summary[^>]*>Merge into another series…/);
  expect(mSection).not.toMatch(/<details open=""[^>]*><summary[^>]*>Rename…/);
  expect(mSection).toContain('name="targetId"');
  expect(mSection).toMatch(/<input type="hidden" name="manage" value="merge"/);

  const q = await renderPage(id, "?mergeQ=zed");
  const qSection = between(q, 'id="series-maintenance"', "</section>");
  expect(qSection).toMatch(/<details open=""[^>]*><summary[^>]*>Merge into another series…/);
  expect(qSection).toContain("Zed Other Saga");
});

test("Delete series… keeps its confirmation text", async () => {
  const id = seedSeries("Delete Menu Saga", "9780000000314");
  expect(menu(await renderPage(id))).toContain('value="delete_series"');
  const src = pageSource();
  expect(src).toContain("Its books will stay in your library, just no longer grouped into this series.");
});

test("Find missing books and Rename keep the scroll position", () => {
  const src = pageSource();
  for (const intent of ["find_missing", "rename"]) {
    const forms = [...src.matchAll(new RegExp(`<Form\\b[^>]*>\\s*<input type="hidden" name="intent" value="${intent}"`, "g"))];
    expect(forms.length).toBe(1);
    expect(forms[0][0]).toMatch(/<Form\b[^>]*\bpreventScrollReset\b/);
  }
});

const section = (html: string, id: string) => between(html, `id="${id}-heading"`, "</section>");
const isOpen = (html: string, id: string) => /<details open=""/.test(section(html, id));
const matched = { status: "matched", name: "Sections", slug: "sections" };
const unmatched = { status: "unmatched", name: null, slug: null };

test("there is no Manage series panel; Books and Hardcover are sections with Edit", async () => {
  const id = seedSeries("Sections Saga", "9780000000321");
  const html = await renderPage(id, "", { hardcover: matched, compareLoadable: true });
  expect(html).not.toContain('id="manage-series"');
  expect(html).not.toContain("Manage series");
  expect(html).toContain('aria-label="Edit Books"');
  expect(html).toContain('aria-label="Edit Hardcover"');
  expect(section(html, "hardcover")).toContain(">Load Hardcover comparison<");
  expect(isOpen(html, "books")).toBe(false);
  expect(isOpen(html, "hardcover")).toBe(false);
});

test("the Books read view has no inputs; positions and Remove sit in its edit body", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "nopos-1", title: "Positionless Tale", authors: ["A"],
    isbns: ["9780000000322"], seriesName: "Nopos Saga" });
  const id = db.select().from(series).all().find((s) => s.name === "Nopos Saga")!.id;
  const html = await renderPage(id);
  const books = section(html, "books");
  const edit = between(books, "<details", "</details>");
  const read = books.slice(books.indexOf("</details>"));
  expect(edit).toContain('aria-label="Position of Positionless Tale"');
  expect(edit).toContain(">Remove<");
  expect(read).toContain("Positionless Tale");
  expect(read).toContain("#? set position");
  expect(read).not.toContain('name="position"');
  expect(read).not.toContain("<input");
  expect(read).not.toContain(">Remove<");
});

test("the Books edit opens when addAuthor is set, and not otherwise", async () => {
  const id = seedSeries("Books Open Saga", "9780000000323");
  expect(isOpen(await renderPage(id), "books")).toBe(false);
  expect(isOpen(await renderPage(id, "?addAuthor=zed"), "books")).toBe(true);
  expect(isOpen(await renderPage(id, "?mergeQ=zed"), "books")).toBe(false);
});

test("a Hardcover error opens the Hardcover edit and shows above the section", async () => {
  const id = seedSeries("Hc Error Saga", "9780000000324");
  const html = await renderPage(id, "?hardcoverError=Boom%20failed", { hardcover: unmatched });
  expect(isOpen(html, "hardcover")).toBe(true);
  expect(html).toContain("Boom failed");
  expect(html.indexOf("Boom failed")).toBeLessThan(html.indexOf('id="hardcover-heading"'));
  expect(isOpen(await renderPage(id, "", { hardcover: unmatched }), "hardcover")).toBe(false);
});

test("no Hardcover section without a token or with a rejected token, but the notice and status still show", async () => {
  const id = seedSeries("Notice Saga", "9780000000304");
  const NOTICE = "Hardcover rejected the API token";
  expect(await renderPage(id, "", { hardcover: unmatched })).toContain('id="hardcover-heading"');
  expect(await renderPage(id, "", { hardcover: null })).not.toContain('id="hardcover-heading"');
  const rejected = await renderPage(id, "", { hardcoverAuthRejected: true, hardcover: unmatched });
  expect(rejected).toContain(NOTICE);
  expect(rejected).not.toContain('id="hardcover-heading"');
  const ok = await renderPage(id, "", { hardcoverAuthRejected: false, hardcover: unmatched });
  expect(ok).not.toContain(NOTICE);
  expect(ok).toContain("Not matched on Hardcover");
  expect(ok).toContain('id="hardcover-heading"');
  expect(section(ok, "hardcover")).toContain(">Match now<");
});

test("with a rejected token and a saved comparison, Volumes or Issues can still be chosen, and nothing that has to ask Hardcover", async () => {
  ingestCandidate(getDb(), { provider: "t", externalId: "group-1", title: "Group Dawn", authors: ["Group Testauthor"],
    isbns: [GROUP_ISBN], seriesName: "Group Saga", seriesPosition: 1 });
  const id = getDb().select().from(series).all().find((s) => s.name === "Group Saga")!.id;
  await act(id, { intent: "hardcover_match" });
  await act(id, { intent: "compare_load" });
  const asking = [">Unlink<", "Use a different series", 'value="hardcover_set"'];
  const ok = section(await renderPage(id), "hardcover");
  for (const s of asking) expect(ok).toContain(s);
  const rejected = section(await renderPage(id, "", { hardcoverAuthRejected: true }), "hardcover");
  expect(rejected).toMatch(/<button[^>]*value="volumes"[^>]*>Volumes</);
  expect(rejected).toMatch(/<button[^>]*value="issues"[^>]*>Issues</);
  for (const s of asking) expect(rejected).not.toContain(s);
});

test("Hardcover and Books forms that redirect back keep the scroll position", () => {
  const src = pageSource();
  const intents = ["compare_load", "hardcover_unlink", "hardcover_match", "hardcover_set", "set_track_mode",
    "set_position", "remove_work", "add_works"];
  for (const intent of intents) {
    const forms = [...src.matchAll(new RegExp(`<Form\\b[^>]*>\\s*<input type="hidden" name="intent" value="${intent}"`, "g"))];
    expect(forms.length, intent).toBe(1);
    expect(forms[0][0], intent).toMatch(/<Form\b[^>]*\bpreventScrollReset\b/);
  }
});

test("the Books search and merge Filter GET forms keep the scroll position", () => {
  const src = pageSource();
  for (const label of ["Search works by author or title", "Filter merge targets by name"]) {
    const m = src.match(new RegExp(`<Form\\b[^>]*>(?:(?!</Form>)[\\s\\S])*aria-label="${label}"`));
    expect(m, label).not.toBeNull();
    expect(m![0], label).toMatch(/^<Form\b[^>]*\bmethod="get"/);
    expect(m![0], label).toMatch(/^<Form\b[^>]*\bpreventScrollReset\b/);
  }
});

test("the Books read view shows a positioned work's #position, and keeps the gap for an unpositioned one", async () => {
  const db = getDb();
  ingestCandidate(db, { provider: "t", externalId: "pos2-1", title: "Second Tale", authors: ["A"],
    isbns: ["9780000000331"], seriesName: "Pos Saga", seriesPosition: 2 });
  ingestCandidate(db, { provider: "t", externalId: "pos2-2", title: "Loose Tale", authors: ["A"],
    isbns: ["9780000000332"], seriesName: "Pos Saga" });
  const id = db.select().from(series).all().find((s) => s.name === "Pos Saga")!.id;
  const books = section(await renderPage(id), "books");
  const read = books.slice(books.indexOf("</details>"));
  expect(read).toMatch(/Second Tale<\/a>[\s\S]{0,200}#2/);
  expect(read).toContain("#? set position");
  expect(read.match(/#\? set position/g)).toHaveLength(1);
});

test("a collection's own page can list what it holds: ticked books and typed stories, by number", async () => {
  const { collectionListing } = await import("../app/lib/collection-listing.server");
  const { getSeriesSource } = await import("../app/providers/index.server");
  const db = getDb();
  const add = (title: string, isbn: string[], pos: number) => ingestCandidate(db, { provider: "t", externalId: `list-${title}`, title,
    authors: ["Tales Testauthor"], isbns: isbn, seriesName: "Tales Saga", seriesPosition: pos }).workId;
  const c = add("Tales Collected", [TALES_ISBN], 2.5);
  const s = db.select().from(series).all().find((x) => x.name === "Tales Saga")!;
  const list = () => collectionListing(db, getSeriesSource(db), c);
  const lists = [{ seriesId: s.id, seriesName: "Tales Saga" }];
  // Not matched yet, and nothing ticked: nothing to say.
  expect(await list()).toEqual({ stories: [], unlisted: 0, lists: [] });
  await act(s.id, { intent: "hardcover_match" });
  await act(s.id, { intent: "compare_load" });
  expect(await list()).toEqual({ stories: [], unlisted: 0, lists });

  const rows = (await load(s.id)).compare.groups.flatMap((g: any) => g.rows);
  const id = (title: string) => rows.find((r: any) => r.member.title === title).member.externalId;
  const body = new URLSearchParams({ intent: "compare_contents", workId: String(c), storyTitle: "Tale Typed", storyPosition: "0.1" });
  for (const t of ["Tale Gamma", "Tale Alpha"]) body.append("bookId", id(t));
  const { action } = await import("../app/routes/_app.series_.$id");
  await (action as any)({ request: await authedRequest(`http://x/series/${s.id}`, { method: "POST", body }), params: { id: String(s.id) } });
  expect((await list()).stories.map((b) => b.title)).toEqual(["Tale Typed", "Tale Alpha", "Tale Gamma"]);

  // A held book that is in the library goes by the user's title and links to its page.
  const alpha = add("Tale Alpha", [], 1.5);
  db.update(work).set({ title: "My Alpha" }).where(eq(work.id, alpha)).run();
  db.insert(externalId).values({ entityType: "work", entityId: alpha, provider: "hardcover", value: id("Tale Alpha") }).run();
  expect((await list()).stories.find((b) => b.title === "My Alpha")?.workId).toBe(alpha);
  // Without a source, only the typed stories and the library's own books are known.
  const bare = await collectionListing(db, null, c);
  expect(bare.stories.map((b) => [b.title, b.number])).toEqual([["Tale Typed", 0.1], ["My Alpha", 1.5]]);
  expect([bare.unlisted, bare.lists]).toEqual([1, []]);
});

test("a book finds the collections that hold it, by its Hardcover link or, for a backlist row, by title and author", async () => {
  const { collectionsHolding, collectionsForRows } = await import("../app/lib/collected-in.server");
  const { getSeriesSource } = await import("../app/providers/index.server");
  // Follows on from the test above: Tales Collected holds Alpha (in the library as My Alpha), Gamma and a typed story.
  const db = getDb();
  const source = getSeriesSource(db);
  const workId = (title: string) => db.select().from(work).all().find((w) => w.title === title)!.id;
  const [c, alpha] = [workId("Tales Collected"), workId("My Alpha")];
  upsertLibraryEntry(db, c, { status: "read" });
  const held = { workId: c, title: "Tales Collected", status: "read" };
  expect(await collectionsHolding(db, source, alpha)).toEqual([held]);
  expect(await collectionsHolding(db, source, c)).toEqual([]);

  const row = (id: number, title: string, author: string) => ({ id, title, authors: [author] });
  const rows = [
    row(1, "Tale Gamma", "Tales Testauthor"), row(2, "tale typed (a story)", "Tales Testauthor"),
    row(3, "Tale Beta", "Tales Testauthor"), row(4, "Tale Gamma", "Someone Else"),
  ];
  expect(await collectionsForRows(db, source, rows)).toEqual({ 1: [held], 2: [held] });
  // Without the Hardcover list only the typed story has a title to match.
  expect(await collectionsForRows(db, null, rows)).toEqual({ 2: [held] });

  // Told it isn't a collection, it holds nothing, though its ticks are kept.
  db.update(work).set({ isCollection: false }).where(eq(work.id, c)).run();
  expect(await collectionsHolding(db, source, alpha)).toEqual([]);
  expect(await collectionsForRows(db, source, rows)).toEqual({});
  db.update(work).set({ isCollection: null }).where(eq(work.id, c)).run();
  expect(await collectionsHolding(db, source, alpha)).toEqual([held]);
});
