import bcrypt from "bcryptjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeAll, expect, test, vi } from "vitest";

const hc = vi.hoisted(() => ({ says: false }));
vi.mock("../app/lib/collection-answer.server", () => ({ hardcoverSaysCollection: async () => hc.says }));

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

let n = 0;
async function makeWork(over: { authors?: string[]; seriesName?: string; seriesPosition?: number; year?: number; mediaType?: "book" | "movie" | "tv" | "podcast" } = {}) {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const id = ingestCandidate(db, {
    provider: "t", externalId: `RENDER${++n}`, title: `Render Book ${n}`, authors: over.authors ?? ["A"], isbns: [],
    seriesName: over.seriesName, seriesPosition: over.seriesPosition,
  }).workId;
  if (over.year) db.update(work).set({ firstPublicationYear: over.year }).where(eq(work.id, id)).run();
  if (over.mediaType) db.update(work).set({ mediaType: over.mediaType }).where(eq(work.id, id)).run();
  return id;
}

async function act(workId: number, fields: Record<string, string>) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const { action } = await import("../app/routes/_app.works.$id");
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const request = new Request(`http://x/works/${workId}`, {
    method: "POST", body: form, headers: { Cookie: (await createSessionCookie("pw"))! },
  });
  return (action as any)({ request, params: { id: String(workId) } });
}

async function render(workId: number, query = ""): Promise<string> {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const route = await import("../app/routes/_app.works.$id");
  const request = new Request(`http://x/works/${workId}${query}`, { headers: { Cookie: (await createSessionCookie("pw"))! } });
  const data = await (route.loader as any)({ request, params: { id: String(workId) } });
  const Stub = createRoutesStub([{ id: "works", path: "/works/:id", Component: route.default as any, loader: () => data }]);
  return renderToStaticMarkup(createElement(Stub, {
    initialEntries: [`/works/${workId}${query}`], hydrationData: { loaderData: { works: data } },
  }));
}

const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0] ?? "";
/** The <details …> opening tag of the section headed `heading`. */
const detailsTag = (html: string, heading: string) => {
  const at = html.indexOf(`>${heading}</h2>`);
  return at < 0 ? "" : (html.slice(at).match(/<details[^>]*>/)?.[0] ?? "");
};

test("status buttons mark the current status and rating and note show only with an entry", async () => {
  const id = await makeWork();
  await act(id, { intent: "set_status", status: "read" });
  await act(id, { intent: "set_rating", rating: "4" });
  const html = await render(id);
  expect(button(html, "Read")).toContain('aria-pressed="true"');
  expect(button(html, "Reading")).toContain('aria-pressed="false"');
  expect(html).toContain('aria-label="4 stars"');
  expect(html).toContain("Add a note…");

  const none = await render(await makeWork());
  expect(none).not.toContain('aria-pressed="true"');
  expect(none).not.toContain('aria-label="1 star"');
  expect(none).not.toContain("Add a note…");
  expect(none).toContain("Choose a status to add a rating or note.");
  expect(button(none, "Reading")).toContain('aria-pressed="false"');
});

test("excluded shows its own pressed button", async () => {
  const id = await makeWork();
  await act(id, { intent: "set_status", status: "excluded" });
  expect(button(await render(id), "Excluded")).toContain('aria-pressed="true"');

  const other = await makeWork();
  await act(other, { intent: "set_status", status: "read" });
  const html = await render(other);
  expect(button(html, "Excluded")).toBe("");
  expect(button(html, "Read")).toContain('aria-pressed="true"');
});

test("credit line and gaps read from the data", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { addCreatorToWork } = await import("../app/lib/creators.server");
  const id = await makeWork({ authors: ["Jim Butcher"], seriesName: "Render Saga Gap" });
  addCreatorToWork(getDb(), id, "Jim Butcher", "editor");
  const html = await render(id);
  for (const s of ["by", "Jim Butcher", "edited by", "#? set position", "No year"]) expect(html).toContain(s);

  const tidy = await render(await makeWork({ seriesName: "Render Saga Tidy", seriesPosition: 2, year: 2016 }));
  expect(tidy).toContain("#2");
  expect(tidy).not.toContain("#? set position");
  expect(tidy).not.toContain("No year");
});

test("edit sections are closed by default and a filter query opens its own section", async () => {
  const id = await makeWork();
  const closed = await render(id);
  for (const h of ["Creators", "Series", "Details"]) {
    expect(detailsTag(closed, h)).not.toBe("");
    expect(detailsTag(closed, h)).not.toContain("open");
  }
  const creatorsAt = closed.indexOf(">Creators</h2>");
  expect(closed.slice(creatorsAt, closed.indexOf(">Series</h2>"))).toContain('name="role"');

  const byCreator = await render(id, "?creatorQ=x");
  expect(detailsTag(byCreator, "Creators")).toContain('open=""');
  expect(detailsTag(byCreator, "Details")).not.toContain("open");
  expect(detailsTag(await render(id, "?seriesQ=x"), "Series")).toContain('open=""');
});

test("links out show for a read book", async () => {
  const id = await makeWork();
  await act(id, { intent: "set_status", status: "read" });
  const html = await render(id);
  for (const label of ["Wikipedia", "Goodreads", "Borrow", "Buy"]) expect(html).toMatch(new RegExp(`<a [^>]*target="_blank"[^>]*>(?:(?!</a>).)*${label}</a>`));
});

test("maintenance renders only when opened from the menu", async () => {
  const id = await makeWork();
  const plain = await render(id);
  expect(plain).not.toContain('id="library-maintenance"');
  expect(plain).toContain("?manage=remove");

  const opened = await render(id, "?manage=remove");
  expect(opened).toContain('id="library-maintenance"');
  const removeAt = opened.indexOf("Remove from library…</summary>");
  expect(opened.slice(0, removeAt).match(/<details[^>]*>(?!.*<details)/s)?.[0]).toContain("open");
});

test("the book page offers Change cover", async () => {
  const html = await render(await makeWork());
  expect(html).toContain(">Change cover</summary>");
  expect(html).toMatch(/name="intent" value="set_cover_upload"/);
  expect(html).toMatch(/name="intent" value="set_cover_link"/);
  expect(html).toMatch(/<input[^>]*type="url"[^>]*name="url"|<input[^>]*name="url"[^>]*type="url"/);
  expect(html).toMatch(/<input[^>]*type="file"/);
});

test("Remove my cover shows only for a user cover", async () => {
  const plain = await makeWork();
  expect(await render(plain)).not.toContain("Remove my cover");
  const hc = await makeWork();
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  getDb().update(work).set({ hardcoverCoverUrl: "https://hc/x.jpg" }).where(eq(work.id, hc)).run();
  expect(await render(hc)).not.toContain("Remove my cover");
  const mine = await makeWork();
  await act(mine, { intent: "set_cover_link", url: "https://mine/x.jpg" });
  const html = await render(mine);
  expect(html).toContain(">Remove my cover</button>");
  expect(html).toMatch(/name="intent" value="remove_cover"/);
});

test("a movie with no creators says so plainly; a book with none keeps the gap hint", async () => {
  const { GAP } = await import("../app/lib/ui");
  const gapHint = `<span class="${GAP}">No creators</span>`;
  const count = (html: string, s: string) => html.split(s).length - 1;
  const movie = await render(await makeWork({ authors: [], mediaType: "movie" }));
  expect(count(movie, "No creators")).toBe(2);
  expect(count(movie, gapHint)).toBe(0);
  const book = await render(await makeWork({ authors: [] }));
  expect(count(book, gapHint)).toBe(2);
});

test("the Series section has one form per series with its number and kind, and the summary names a non-main kind", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { series, seriesWork } = await import("../app/db/schema");
  const db = getDb();
  const id = await makeWork();
  const [a] = db.insert(series).values({ name: "Kind Saga Side", mediaType: "book" }).returning().all();
  const [b] = db.insert(series).values({ name: "Kind Saga Main", mediaType: "book" }).returning().all();
  db.insert(seriesWork).values({ seriesId: a.id, workId: id, position: 4, kind: "spinoff" }).run();
  db.insert(seriesWork).values({ seriesId: b.id, workId: id, position: 1, kind: "main" }).run();
  const html = await render(id);
  expect(html.match(/value="set_series_membership"/g)).toHaveLength(2);
  expect(html).toContain('aria-label="Position in Kind Saga Side"');
  expect(html).toContain('aria-label="Kind in Kind Saga Main"');
  expect(html).toMatch(/<select[^>]*aria-label="Kind in Kind Saga Side"[\s\S]*?<option value="spinoff" selected/);
  expect(html).toContain("Kind Saga Side</a> #4 · Side story");
  expect(html).not.toContain("Kind Saga Main</a> · ");
  expect(html).not.toContain("· Main series");
});

test("a side-story membership with no number is not a position gap", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { series, seriesWork } = await import("../app/db/schema");
  const db = getDb();
  const id = await makeWork();
  const [s] = db.insert(series).values({ name: "Kind Saga Gap", mediaType: "book" }).returning().all();
  db.insert(seriesWork).values({ seriesId: s.id, workId: id, position: null, kind: "spinoff" }).run();
  expect(await render(id)).not.toContain("#? set position");
  db.update(seriesWork).set({ kind: null }).run();
  expect(await render(id)).toContain("#? set position");
});

test("set_priority stores high, an empty value clears it, and an unknown value is a 400", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { libraryEntry } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const id = await makeWork();
  await act(id, { intent: "set_status", status: "want_to_read" });
  const priority = () => getDb().select().from(libraryEntry).where(eq(libraryEntry.workId, id)).all()[0].priority;
  await act(id, { intent: "set_priority", priority: "high" });
  expect(priority()).toBe("high");
  await act(id, { intent: "set_priority", priority: "" });
  expect(priority()).toBeNull();
  const bad = await act(id, { intent: "set_priority", priority: "urgent" });
  expect(bad.init?.status ?? bad.status).toBe(400);
});

test("the book page offers Priority chips with the current one pressed", async () => {
  const id = await makeWork();
  await act(id, { intent: "set_status", status: "want_to_read" });
  await act(id, { intent: "set_priority", priority: "snoozed" });
  const html = await render(id);
  const group = html.match(/<form[^>]*aria-label="Priority"[^>]*>[\s\S]*?<\/form>/)?.[0] ?? "";
  expect([...group.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1])).toEqual(["Normal", "High", "Low", "Snoozed"]);
  expect(group).toMatch(/<button[^>]*value="snoozed"[^>]*aria-pressed="true"[^>]*>Snoozed<\/button>/);
});

test("set_priority on a book not in the library is a 400 and adds nothing", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { libraryEntry } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const id = await makeWork();
  const res = await act(id, { intent: "set_priority", priority: "high" });
  expect(res.init?.status ?? res.status).toBe(400);
  expect(getDb().select().from(libraryEntry).where(eq(libraryEntry.workId, id)).all()).toEqual([]);
});

test("the book page says when and where a book was added, and hides an empty Editions & history", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { addBookByHand } = await import("../app/lib/catalog.server");
  const { workId } = addBookByHand(getDb(), { title: "Typed In Book", authors: ["Some Writer"], year: 2020, isbn: null, status: "want_to_read", seriesId: null, position: null });
  const html = await render(workId);
  expect(html).toMatch(/Added \d{4}-\d{2}-\d{2} by hand/);
  expect(html).not.toContain("Editions &amp; history");
});

test("Editions & history shows when the book has an edition", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { addBookByHand } = await import("../app/lib/catalog.server");
  const { workId } = addBookByHand(getDb(), { title: "Typed With ISBN", authors: [], year: null, isbn: "9780000000019", status: "want_to_read", seriesId: null, position: null });
  expect(await render(workId)).toContain("Editions &amp; history");
});

async function collectionHtml(answer: boolean | null, hardcoverSays: boolean) {
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const id = await makeWork();
  getDb().update(work).set({ isCollection: answer }).where(eq(work.id, id)).run();
  hc.says = hardcoverSays;
  const html = await render(id);
  hc.says = false;
  return html;
}

async function collectionBox(answer: boolean | null, hardcoverSays: boolean) {
  const html = await collectionHtml(answer, hardcoverSays);
  return {
    checked: /<input[^>]*name="collection"[^>]*checked/.test(html),
    note: html.match(/Hardcover says so\.|You set this\. Hardcover says it (?:is|isn&#x27;t) one/)?.[0] ?? null,
    reset: /Use Hardcover(?:&#x27;|')s answer/.test(html),
    old: html.includes("(Hardcover says so)"),
    was: html.match(/name="collectionWas"[^>]*value="(\d)"|value="(\d)"[^>]*name="collectionWas"/)?.slice(1).find(Boolean),
  };
}

test("collection box: Hardcover yes with no answer is checked with a note", async () => {
  expect(await collectionBox(null, true)).toEqual({ checked: true, note: "Hardcover says so.", reset: false, old: false, was: "1" });
});

test("collection box: a no answer over Hardcover's yes is unchecked with a reset", async () => {
  expect(await collectionBox(false, true)).toEqual({ checked: false, note: "You set this. Hardcover says it is one", reset: true, old: false, was: "0" });
});

test("collection box: a yes answer over Hardcover's no is checked with a reset", async () => {
  expect(await collectionBox(true, false)).toEqual({ checked: true, note: "You set this. Hardcover says it isn&#x27;t one", reset: true, old: false, was: "1" });
});

test("collection box: no answer and Hardcover no is unchecked, bare", async () => {
  expect(await collectionBox(null, false)).toEqual({ checked: false, note: null, reset: false, old: false, was: "0" });
});

test("collection box: an answer equal to Hardcover's shows no note and no reset", async () => {
  expect(await collectionBox(true, true)).toEqual({ checked: true, note: null, reset: false, old: false, was: "1" });
  expect(await collectionBox(false, false)).toEqual({ checked: false, note: null, reset: false, old: false, was: "0" });
});

test("collection reset is a button tied to its own form by id, with no nested forms", async () => {
  const html = await collectionHtml(false, true);
  const id = html.match(/<button[^>]*form="([^"]+)"[^>]*>[^<]*Use Hardcover/)?.[1];
  expect(id).toBeTruthy();
  const own = html.match(new RegExp(`<form[^>]*id="${id}"[^>]*>[\\s\\S]*?</form>`))?.[0] ?? "";
  expect(own).toContain('name="intent"');
  expect(own).toContain('value="reset_collection"');
  expect([...own.matchAll(/name="([^"]+)"/g)].map((m) => m[1])).toEqual(["intent"]);
  for (const f of html.matchAll(/<form[\s\S]*?<\/form>/g)) expect(f[0].slice(5)).not.toContain("<form");
});

test("collection note sits after the checkbox label and before Save", async () => {
  const html = await collectionHtml(false, true);
  const label = html.indexOf("Collection of stories");
  const note = html.indexOf("You set this.");
  const save = html.indexOf(">Save</button>", label);
  expect(label).toBeGreaterThan(-1);
  expect(note).toBeGreaterThan(label);
  expect(save).toBeGreaterThan(note);
});

async function patch(id: number, v: object) {
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  getDb().update(work).set(v).where(eq(work.id, id)).run();
  return () => getDb().select().from(work).where(eq(work.id, id)).get()!;
}

test("the page shows the plot, tagline, tags, pages and a well-supported rating", async () => {
  const id = await makeWork();
  await patch(id, { description: "First part.\n\nSecond part.", headline: "A tagline.", subjects: '["Time travel","War"]', pageCount: 128, averageRating: 4.13, ratingsCount: 10, detailsCheckedAt: "2026-12-22" });
  const html = (await render(id)).replaceAll("<!-- -->", "");
  for (const text of ["First part.", "Second part.", "A tagline.", "Time travel · War", "128 pages", "Hardcover 4.1"]) expect(html).toContain(text);
  expect(html).not.toContain("No plot yet");
  await patch(id, { ratingsCount: 9 });
  expect(await render(id)).not.toContain("Hardcover 4.1");
});

test("a book with no plot says so, and a film doesn't", async () => {
  const id = await makeWork();
  await patch(id, { detailsCheckedAt: "2026-12-22" });
  expect(await render(id)).toContain("No plot yet");
  expect(await render(await makeWork({ mediaType: "movie" }))).not.toContain("No plot yet");
});

test("neighbours in the series link to their pages and show status, and this book is marked", async () => {
  const one = await makeWork({ seriesName: "Neighbour Saga", seriesPosition: 1 });
  const two = await makeWork({ seriesName: "Neighbour Saga", seriesPosition: 2 });
  const { getDb } = await import("../app/db/client.server");
  const { consumptionEvent, libraryEntry } = await import("../app/db/schema");
  getDb().insert(libraryEntry).values({ workId: one, status: "read" }).run();
  getDb().insert(consumptionEvent).values({ workId: one, source: "manual", occurredAt: "2024-03-09" }).run();
  const html = (await render(two)).replaceAll("<!-- -->", "");
  const box = html.match(/<h2[^>]*>In <a[^>]*>Neighbour Saga.*?<\/section>/s)![0];
  expect(box).toContain(`href="/works/${one}"`);
  expect(box).toContain("Read, March 2024");
  expect(box).toContain("This book");
  expect(box).not.toContain(`href="/works/${two}"`);
});

test("saving Details keeps an untouched plot automatic, marks a changed one as yours, and an emptied one is looked up again", async () => {
  const id = await makeWork();
  const read = await patch(id, { description: "Line one.\nLine two.", descriptionSource: "hardcover", detailsCheckedAt: "2026-12-22" });
  const save = (description: string) => act(id, { intent: "edit_work", title: "T", mediaType: "book", firstPublicationYear: "", description });
  // Browsers send a textarea's line breaks as CRLF.
  await save("Line one.\r\nLine two.");
  expect(read()).toMatchObject({ title: "T", description: "Line one.\nLine two.", descriptionSource: "hardcover" });
  await save("  My own words.  ");
  expect(read()).toMatchObject({ description: "My own words.", descriptionSource: "user", detailsCheckedAt: "2026-12-22" });
  await act(id, { intent: "edit_work", title: "T2", mediaType: "book", firstPublicationYear: "" });
  expect(read()).toMatchObject({ title: "T2", description: "My own words." });
  await save(" ");
  expect(read()).toMatchObject({ description: null, descriptionSource: null, detailsCheckedAt: null });
});

test("a book held by a collection says which one, with its status", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { collectionContent, externalId, work } = await import("../app/db/schema");
  const { upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const [story, box] = [await makeWork(), await makeWork()];
  expect(await render(story)).not.toContain("Collected in");
  db.insert(externalId).values({ entityType: "work", entityId: story, provider: "hardcover", value: "HELD-1" }).run();
  db.insert(collectionContent).values({ collectionWorkId: box, hardcoverBookId: "HELD-1", createdAt: "2026-12-24" }).run();
  db.update(work).set({ title: "Big Box", isCollection: true }).where(eq(work.id, box)).run();
  upsertLibraryEntry(db, box, { status: "read" });
  expect((await render(story)).replaceAll("<!-- -->", "")).toMatch(new RegExp(`Collected in <span><a[^>]*href="/works/${box}"[^>]*>Big Box</a> · Read`));
  expect(await render(box)).not.toContain("Collected in");
});
