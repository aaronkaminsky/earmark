import bcrypt from "bcryptjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeAll, expect, test, vi } from "vitest";

const hc = vi.hoisted(() => ({ says: false }));
vi.mock("../app/lib/collection-answer.server", () => ({ hardcoverSaysCollection: async () => hc.says }));

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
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
  const answer = await (route.loader as any)({ request, params: { id: String(workId) } });
  // While editing, the page's data comes wrapped with the cookie that remembers it.
  const data = answer.init ? answer.data : answer;
  const Stub = createRoutesStub([{ id: "works", path: "/works/:id", Component: route.default as any, loader: () => data }]);
  return renderToStaticMarkup(createElement(Stub, {
    initialEntries: [`/works/${workId}${query}`], hydrationData: { loaderData: { works: data } },
  }));
}

const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0] ?? "";
const EDIT = "?edit=1";
/** The opening tag of the field labelled `label`. */
const fieldTag = (html: string, label: string) => html.match(new RegExp(`<(?:input|textarea|select)[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "";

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

test("the reading view has the credits and series, and no fields or gaps to fill", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { addCreatorToWork } = await import("../app/lib/creators.server");
  const id = await makeWork({ authors: ["Jim Butcher"], seriesName: "Render Saga Gap" });
  addCreatorToWork(getDb(), id, "Jim Butcher", "editor");
  const html = await render(id);
  for (const s of ["by", "Jim Butcher", "edited by", "Render Saga Gap", ">Edit</a>"]) expect(html).toContain(s);
  for (const label of ["Title", "Published", "Type", "Plot", "Add a creator", "Number in Render Saga Gap"]) expect(fieldTag(html, label)).toBe("");
  for (const s of ["No creators", "No year", "set position", "No cover"]) expect(html).not.toContain(s);
  expect(await render(await makeWork({ seriesName: "Render Saga Tidy", seriesPosition: 2 }))).toContain("Render Saga Tidy</a> #2");
});

test("Edit turns the same page into fields, and names stay links", async () => {
  const id = await makeWork({ authors: ["Jim Butcher"], seriesName: "Render Saga Edit", seriesPosition: 2, year: 2016 });
  await act(id, { intent: "set_status", status: "want_to_read" });
  const html = await render(id, EDIT);
  for (const label of ["Title", "Published", "Type", "Plot", "Role of Jim Butcher", "Number in Render Saga Edit", "Kind in Render Saga Edit", "Add a creator", "Add to a series"]) {
    expect([label, fieldTag(html, label)]).not.toEqual([label, ""]);
  }
  expect(fieldTag(html, "Published")).toContain('value="2016"');
  expect(html).toMatch(/<a [^>]*href="\/creators\/\d+"[^>]*>Jim Butcher<\/a>/);
  expect(html).toMatch(/<a [^>]*href="\/series\/\d+"[^>]*>Render Saga Edit<\/a>/);
  // Your own things work in both views.
  expect(html).toContain('aria-label="Priority"');
  expect(html).toContain("Add a note…");
  expect(html).toMatch(/<a [^>]*href="[^"]*\?edit=0"[^>]*>Done<\/a>/);
  for (const f of html.matchAll(/<form[\s\S]*?<\/form>/g)) expect(f[0].slice(5)).not.toContain("<form");
});

test("only gaps worth filling are marked: no creators, year or plot, and no number in a main series", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { series, seriesWork } = await import("../app/db/schema");
  const db = getDb();
  const marked = (html: string, label: string) => fieldTag(html, label).includes("border-orange-300!");
  const bare = await makeWork({ authors: [] });
  const [main] = db.insert(series).values({ name: "Gap Main", mediaType: "book" }).returning().all();
  const [side] = db.insert(series).values({ name: "Gap Side", mediaType: "book" }).returning().all();
  db.insert(seriesWork).values([{ seriesId: main.id, workId: bare }, { seriesId: side.id, workId: bare, kind: "spinoff" }]).run();
  const html = await render(bare, EDIT);
  expect(["Add a creator", "Published", "Plot", "Number in Gap Main", "Number in Gap Side"].map((l) => marked(html, l))).toEqual([true, true, true, true, false]);
  expect(html).toContain(">No cover</span>");

  const full = await makeWork({ year: 2001 });
  await patch(full, { description: "A plot." });
  const filled = await render(full, EDIT);
  expect(["Add a creator", "Published", "Plot"].map((l) => marked(filled, l))).toEqual([false, false, false]);
  // Films often have no credits or plot here, so those aren't gaps.
  const film = await render(await makeWork({ authors: [], mediaType: "movie" }), EDIT);
  expect(["Add a creator", "Published", "Plot"].map((l) => marked(film, l))).toEqual([false, true, false]);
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
  expect(html).toMatch(/<summary[^>]*aria-label="Change cover"/);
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

test("the series line names a kind that isn't main", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { series, seriesWork } = await import("../app/db/schema");
  const db = getDb();
  const id = await makeWork();
  const [a] = db.insert(series).values({ name: "Kind Saga Side", mediaType: "book" }).returning().all();
  const [b] = db.insert(series).values({ name: "Kind Saga Main", mediaType: "book" }).returning().all();
  db.insert(seriesWork).values({ seriesId: a.id, workId: id, position: 4, kind: "spinoff" }).run();
  db.insert(seriesWork).values({ seriesId: b.id, workId: id, position: 1, kind: "main" }).run();
  const html = (await render(id)).replaceAll("<!-- -->", "");
  expect(html).toContain("Kind Saga Side</a> #4 · Side story");
  expect(html).not.toContain("Kind Saga Main</a> #1 · ");
  expect(await render(id, EDIT)).toMatch(/<select[^>]*aria-label="Kind in Kind Saga Side"[\s\S]*?<option value="spinoff" selected/);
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

const strip = (html: string) => html.replaceAll("<!-- -->", "");
/** The value shown for a fact in the margin, tags removed; null when the fact isn't listed. */
const fact = (html: string, label: string) =>
  strip(html).match(new RegExp(`<dt[^>]*>${label}</dt><dd[^>]*>(.*?)</dd>`))?.[1].replace(/<[^>]*>/g, "|").replace(/\|+/g, "|").replace(/^\||\|$/g, "") ?? null;

test("the margin lists what is known about a book, and leaves out what isn't", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { addBookByHand } = await import("../app/lib/catalog.server");
  const { edition } = await import("../app/db/schema");
  const db = getDb();
  const { workId } = addBookByHand(db, { title: "Typed With ISBN", authors: [], year: 2020, isbn: "9780000000019", status: "want_to_read", seriesId: null, position: null });
  await patch(workId, { pageCount: 90 });
  const html = await render(workId);
  expect([fact(html, "Published"), fact(html, "Pages"), fact(html, "Type"), fact(html, "Format"), fact(html, "ISBN")])
    .toEqual(["2020", "90", "Book", "Print", "9780000000019"]);
  expect(fact(html, "Added")).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}\|by hand$/);
  expect(fact(html, "Hardcover")).toBeNull();
  expect(html).not.toContain("Editions &amp; history");

  for (const isbn13 of ["9780000000026", "9780000000033"]) db.insert(edition).values({ workId, isbn13 }).run();
  expect(fact(await render(workId), "ISBN")).toBe("9780000000019|2 more");

  const bare = await render(await makeWork({ mediaType: "movie" }));
  expect([fact(bare, "Type"), fact(bare, "Published"), fact(bare, "Pages"), fact(bare, "Format"), fact(bare, "ISBN")]).toEqual(["Movie", null, null, null, null]);
});

test("up to five names show; more show four and a count", async () => {
  const names = ["Ann", "Bob", "Cy", "Di", "Ed", "Flo"].map((x) => `${x} Credit`);
  const line = (html: string) => strip(html).match(/<p data-credits[^>]*>(.*?)<\/p>/s)?.[1].split(/<[^>]*>/).join("").replaceAll("&amp;", "&") ?? null;
  expect(line(await render(await makeWork({ authors: names.slice(0, 5) })))).toBe("by Ann Credit, Bob Credit, Cy Credit, Di Credit & Ed Credit");
  expect(line(await render(await makeWork({ authors: names })))).toBe("by Ann Credit, Bob Credit, Cy Credit, Di Credit and 2 others");
  expect(line(await render(await makeWork({ authors: [] })))).toBeNull();
});

test("a read book offers a date, then shows its dates; other statuses show neither", async () => {
  const id = await makeWork();
  await act(id, { intent: "set_status", status: "want_to_read" });
  let html = strip(await render(id));
  expect(html).toContain('aria-label="Priority"');
  expect(html).not.toContain("Read today");
  const other = await makeWork();
  await act(other, { intent: "set_status", status: "read" });
  html = strip(await render(other));
  expect(html).not.toContain('aria-label="Priority"');
  for (const t of ["Add a read date", "Read today"]) expect(html).toContain(t);
  expect(html).not.toContain("Read again");

  await act(other, { intent: "add_reading", date: "Mar 2019" });
  await act(other, { intent: "add_reading", date: "2024" });
  html = strip(await render(other));
  expect(html.indexOf(">Mar 2019</summary>")).toBeGreaterThan(-1);
  expect(html.indexOf(">2024</summary>")).toBeGreaterThan(html.indexOf(">Mar 2019</summary>"));
  expect(html).toContain("Read again");
  for (const t of ["Add a read date", "Read today"]) expect(html).not.toContain(t);
  // Each button names its own action: a hidden field beside them would win over Remove.
  const box = html.match(/<form(?:(?!<\/form>).)*When you read it.*?<\/form>/s)![0];
  expect([...box.matchAll(/<[^>]*name="intent"[^>]*>/g)].map((m) => m[0].match(/value="(\w+)"/)?.[1])).toEqual(["set_reading", "remove_reading"]);
});

test("read dates are added, corrected and removed, and bad ones refused", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { readingsOf } = await import("../app/lib/read-dates.server");
  const { localDay } = await import("../app/lib/read-date");
  const id = await makeWork();
  const dates = () => readingsOf(getDb(), id).map((x) => x.date);
  const error = (res: any) => [res.init.status, res.data.error];
  expect(error(await act(id, { intent: "add_reading" }))).toEqual([400, "Mark the book Read first."]);
  await act(id, { intent: "set_status", status: "read" });
  expect(await act(id, { intent: "add_reading" })).toEqual({ ok: true });
  expect(dates()).toEqual([localDay()]);
  const eventId = String(readingsOf(getDb(), id)[0].id);
  expect(error(await act(id, { intent: "set_reading", eventId, date: "soon" }))[0]).toBe(400);
  expect(error(await act(id, { intent: "add_reading", date: "" }))[0]).toBe(400);
  expect(await act(id, { intent: "set_reading", eventId, date: "2021" })).toEqual({ ok: true });
  expect(dates()).toEqual(["2021"]);
  const other = await makeWork();
  await act(other, { intent: "set_status", status: "read" });
  for (const intent of ["set_reading", "remove_reading"]) {
    expect(error(await act(other, { intent, eventId, date: "2022" }))).toEqual([400, "That reading is no longer here. Reload the page."]);
  }
  expect(dates()).toEqual(["2021"]);
  expect(await act(id, { intent: "remove_reading", eventId })).toEqual({ ok: true });
  expect(dates()).toEqual([]);
});

async function collectionHtml(answer: boolean | null, hardcoverSays: boolean) {
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const id = await makeWork();
  getDb().update(work).set({ isCollection: answer }).where(eq(work.id, id)).run();
  hc.says = hardcoverSays;
  const html = await render(id, EDIT);
  hc.says = false;
  return html;
}

test("the collection box shows your answer or Hardcover's, and offers to go back to Hardcover's only when they differ", async () => {
  const box = async (answer: boolean | null, says: boolean) => {
    const html = (await collectionHtml(answer, says)).replaceAll("<!-- -->", "");
    return [html.match(/<button[^>]*name="collection"[^>]*>/)?.[0].match(/aria-checked="(\w+)"/)?.[1],
      html.match(/Hardcover says so\.|You set this\. Hardcover says it (?:is|isn&#x27;t) one/)?.[0] ?? null, /Use Hardcover&#x27;s answer/.test(html)];
  };
  expect(await box(null, true)).toEqual(["true", "Hardcover says so.", false]);
  expect(await box(false, true)).toEqual(["false", "You set this. Hardcover says it is one", true]);
  expect(await box(true, false)).toEqual(["true", "You set this. Hardcover says it isn&#x27;t one", true]);
  expect(await box(null, false)).toEqual(["false", null, false]);
  expect(await box(true, true)).toEqual(["true", null, false]);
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
  for (const text of ["First part.", "Second part.", "A tagline.", "Time travel · War", "<dd>128</dd>", "4.1 of 5"]) expect(html).toContain(text);
  expect(html).not.toContain("No plot yet");
  await patch(id, { ratingsCount: 9 });
  expect(await render(id)).not.toContain("4.1 of 5");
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
  expect(box).toContain("Read, Mar 2024");
  expect(box).toContain("This book");
  expect(box).not.toContain(`href="/works/${two}"`);
});

test("the plot box says where the text came from", async () => {
  const id = await makeWork();
  await patch(id, { description: "Text.", descriptionSource: "hardcover" });
  expect(await render(id, EDIT)).toContain("From Hardcover. If you change it, your version stays.");
  await patch(id, { descriptionSource: "user" });
  expect(await render(id, EDIT)).toContain("Your own text. Empty the box to look the plot up again.");
  expect(await render(id)).not.toContain("Your own text.");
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

test("a collection lists its stories with their state, changeable in Edit, and a story read as part of it says so", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { collectionItem, work } = await import("../app/db/schema");
  const { upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const [story, box] = [await makeWork({ authors: ["Bo Writer"] }), await makeWork()];
  db.update(work).set({ title: "Held Story" }).where(eq(work.id, story)).run();
  db.update(work).set({ title: "Story Box", isCollection: true }).where(eq(work.id, box)).run();
  const empty = await render(box);
  expect(empty).toContain("Nothing listed yet.");
  expect(empty).toContain('href="/works/' + box + '?edit=1#field-contents"');
  upsertLibraryEntry(db, box, { status: "in_progress" });
  upsertLibraryEntry(db, story, { status: "want_to_read" });
  db.insert(collectionItem).values([
    { collectionWorkId: box, title: "Held Story", workId: story, position: 1, createdAt: "x" }, { collectionWorkId: box, title: "Loose Tale", position: 2, createdAt: "x" },
  ]).run();
  const html = (await render(box)).replaceAll("<!-- -->", "");
  const list = html.slice(html.indexOf("What&#x27;s in it"));
  expect(list).toContain("2 stories · 1 also in your library");
  expect(list).toMatch(new RegExp(`#1</span>.*?href="/works/${story}"[^>]*>Held Story</a>.*?Bo Writer.*?Want to read.*?#2</span>.*?Loose Tale`));
  expect(list).not.toContain("Take Loose Tale off the list");
  const edit = await render(box, EDIT);
  for (const label of ["Take Held Story off the list", "Take Loose Tale off the list", "Add Loose Tale to library"]) expect(edit, label).toContain(`aria-label="${label}"`);
  expect(edit).not.toContain("Add Held Story to library");
  expect(fieldTag(edit, "Add a story or book")).toContain('id="field-contents"');

  const res = await act(box, { intent: "set_status", status: "read" });
  expect(res).toMatchObject({ ok: true, saved: "Marked Read, with 1 story in it" });
  const readIn = (h: string) => /Read in <span><a[^>]*>Story Box</.test(h.replaceAll("<!-- -->", ""));
  expect(readIn(await render(story))).toBe(true);
  expect(readIn(await render(box))).toBe(false);
  await act(story, { intent: "add_reading", date: "2024" });
  expect(readIn(await render(story))).toBe(false);
});

test("a book's tagline, tags, pages, ISBNs and Hardcover match are fields in Edit, and plain while reading", async () => {
  process.env.FIXTURE_PROVIDERS = "1";
  try {
    const { getDb } = await import("../app/db/client.server");
    const { edition, externalId, work } = await import("../app/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = getDb();
    const id = await makeWork();
    db.update(work).set({ headline: "A line", subjects: '["Dresden, Harry"]', pageCount: 212, averageRating: 4.2, ratingsCount: 40, detailsCheckedAt: "x" }).where(eq(work.id, id)).run();
    db.insert(edition).values({ workId: id, isbn13: "9780441013593", format: "ebook" }).run();
    db.insert(externalId).values({ entityType: "work", entityId: id, provider: "hardcover", value: "HC-PL-2" }).run();

    const read = await render(id);
    for (const label of ["Tagline", "Add a tag", "Pages", "ISBN 9780441013593"]) expect(fieldTag(read, label), label).toBe("");
    expect(read).not.toContain("Matched to");
    expect(read).toMatch(new RegExp(`href="/works/${id}/hardcover"[^>]*>4.2 of 5<`));

    const edit = await render(id, EDIT);
    expect(fieldTag(edit, "Pages")).toContain('value="212"');
    expect(fieldTag(edit, "ISBN 9780441013593")).toContain('value="9780441013593"');
    expect(edit).toMatch(/aria-label="Tagline"[^>]*>A line</);
    expect(edit).toContain('aria-label="Remove tag Dresden, Harry"');
    expect(edit).toMatch(/aria-label="Format of 9780441013593"[\s\S]*?<option value="ebook" selected/);
    expect(edit).toContain("Plot Keeper: Annotated");
    expect(edit).toContain(`hcQ=Render+Book+${n}+A#field-hardcover`);
    expect(edit).not.toContain("Match on Hardcover");

    const finding = await render(id, "?edit=1&hcQ=plot+keeper");
    expect(finding).toContain('aria-label="Match to Plot Keeper, 2019"');
    expect(finding).toContain("This book&#x27;s match");
    expect(await render(id, "?hcQ=plot+keeper")).not.toContain("Match on Hardcover");
  } finally {
    delete process.env.FIXTURE_PROVIDERS;
  }
});

test("without a Hardcover token, Edit says matching isn't available and offers nothing", async () => {
  const id = await makeWork();
  const html = await render(id, "?edit=1&hcQ=x");
  expect(html).toContain("Matching needs a Hardcover token.");
  expect(html).not.toContain("Find a match");
  expect(html).not.toContain("Match on Hardcover");
});

test("films have no pages, ISBN or Hardcover fields", async () => {
  const html = await render(await makeWork({ mediaType: "movie" }), EDIT);
  expect([fieldTag(html, "Pages"), fieldTag(html, "Add an ISBN"), html.includes("Not matched")]).toEqual(["", "", false]);
});

test("a season in a show offers Not watched, pressed while it has no status; a book, a film and a loose season don't", async () => {
  const season = await makeWork({ mediaType: "tv", seriesName: "Clearable Show" });
  expect(button(await render(season), "Not watched")).toContain('aria-pressed="true"');
  await act(season, { intent: "set_status", status: "abandoned" });
  expect(button(await render(season), "Not watched")).toContain('aria-pressed="false"');
  for (const over of [{ seriesName: "Clearable Books" }, { seriesName: "Clearable Films", mediaType: "movie" as const }, { mediaType: "tv" as const }]) {
    const html = await render(await makeWork(over));
    expect(button(html, "Abandoned")).not.toBe("");
    expect(html).not.toMatch(/>Not (watched|read)</);
  }
});
