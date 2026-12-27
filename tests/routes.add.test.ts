import bcrypt from "bcryptjs";
import { beforeAll, expect, test, vi } from "vitest";

vi.mock("../app/providers/index.server", () => ({
  getProviders: () => [
    {
      name: "googlebooks",
      async searchWorks() {
        const { ProviderUnavailableError } = await import("../app/providers/http.server");
        throw new ProviderUnavailableError("googlebooks", 174_000, "googlebooks cooling down");
      },
      async lookupByIsbn() { return null; },
    },
    {
      name: "openlibrary",
      async searchWorks({ title }: { title?: string }) {
        return title === "Dune"
          ? [{ provider: "openlibrary", externalId: "OL1", title: "Dune", authors: ["Frank Herbert"], isbns: [] }]
          : [];
      },
      async lookupByIsbn() { return null; },
    },
  ],
}));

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

test("action ingests candidate and redirects to work page", async () => {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const { action } = await import("../app/routes/_app.add");
  const cookie = (await createSessionCookie("pw"))!;
  const form = new FormData();
  form.set("intent", "add");
  form.set("status", "want_to_read");
  form.set("candidate", JSON.stringify({
    provider: "manual-test", externalId: "M1", title: "Ancillary Justice",
    authors: ["Ann Leckie"], isbns: ["9780316246620"],
  }));
  const res = await (action as any)({
    request: new Request("http://x/add", { method: "POST", body: form, headers: { Cookie: cookie } }),
  });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toMatch(/^\/works\/\d+$/);
});

test("action rejects malformed candidate JSON with 400", async () => {
  const { action } = await import("../app/routes/_app.add");
  const form = new FormData();
  form.set("intent", "add");
  form.set("status", "want_to_read");
  form.set("candidate", "{not json");
  let caught: any;
  try {
    await (action as any)({ request: await authedRequest("http://x/add", { method: "POST", body: form }) });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("action rejects a candidate missing required fields with 400", async () => {
  const { action } = await import("../app/routes/_app.add");
  const form = new FormData();
  form.set("intent", "add");
  form.set("status", "want_to_read");
  form.set("candidate", JSON.stringify({ provider: "manual-test", title: "No External Id" }));
  let caught: any;
  try {
    await (action as any)({ request: await authedRequest("http://x/add", { method: "POST", body: form }) });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("the add loader reports an unavailable provider beside the surviving results", async () => {
  const { loader } = await import("../app/routes/_app.add");
  const data = await (loader as any)({ request: await authedRequest("http://x/add?q=Dune") });
  expect(data.candidates.map((c: any) => c.title)).toEqual(["Dune"]);
  expect(data.unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 174_000 }]);
  expect(data.providerNames).toEqual(["googlebooks", "openlibrary"]);
});

test("the add loader reports the outage even when nothing came back", async () => {
  const { loader } = await import("../app/routes/_app.add");
  const data = await (loader as any)({ request: await authedRequest("http://x/add?q=Nothing+Matches") });
  expect(data.candidates).toEqual([]);
  expect(data.unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 174_000 }]);
});

test("the add loader returns an empty outage list with no query", async () => {
  const { loader } = await import("../app/routes/_app.add");
  const data = await (loader as any)({ request: await authedRequest("http://x/add") });
  expect(data).toEqual({ candidates: [], unavailable: [], providerNames: [], bookSeries: expect.any(Array), screen: null });
});

test("action rejects an invalid status with 400", async () => {
  const { action } = await import("../app/routes/_app.add");
  const form = new FormData();
  form.set("intent", "add");
  form.set("status", "not_a_status");
  form.set("candidate", JSON.stringify({
    provider: "manual-test", externalId: "M2", title: "Some Book",
    authors: ["An Author"], isbns: [],
  }));
  let caught: any;
  try {
    await (action as any)({ request: await authedRequest("http://x/add", { method: "POST", body: form }) });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("adding a book you already have never changes its status", async () => {
  const { action } = await import("../app/routes/_app.add");
  const { getDb } = await import("../app/db/client.server");
  const { libraryEntry } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const add = async (status: string) => {
    const form = new FormData();
    form.set("intent", "add");
    form.set("status", status);
    form.set("candidate", JSON.stringify({ provider: "manual-test", externalId: "M-READ", title: "Already Read", authors: ["An Author"], isbns: [] }));
    const res = await (action as any)({ request: await authedRequest("http://x/add", { method: "POST", body: form }) });
    return Number(res.headers.get("Location").split("/").pop());
  };
  const workId = await add("read");
  expect(await add("want_to_read")).toBe(workId);
  const [entry] = getDb().select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
  expect(entry.status).toBe("read");
});

test("search results keep every distinct book with the same title, and drop the same book from a second source", async () => {
  const { distinctCandidates } = await import("../app/lib/book-search.server");
  const c = (provider: string, externalId: string, year: number) =>
    ({ provider, externalId, title: "Black Science", authors: ["Rick Remender"], firstPublicationYear: year, isbns: [] });
  const out = distinctCandidates([
    [c("openlibrary", "/works/OL20022878W", 2015), c("openlibrary", "/works/OL20034049W", 2016), c("openlibrary", "/works/OL21339971W", 2016)],
    [c("googlebooks", "GB-1", 2015), c("openlibrary", "/works/OL20034049W", 2016)],
  ]);
  expect(out.map((x) => `${x.provider}:${x.externalId}`)).toEqual([
    "openlibrary:/works/OL20022878W", "openlibrary:/works/OL20034049W", "openlibrary:/works/OL21339971W",
  ]);
});

async function postHand(fields: Record<string, string>) {
  const { action } = await import("../app/routes/_app.add");
  const form = new FormData();
  form.set("intent", "add_by_hand");
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  try {
    return await (action as any)({ request: await authedRequest("http://x/add", { method: "POST", body: form }) });
  } catch (e) { return e; }
}

test("add_by_hand creates the book and redirects to it", async () => {
  const res = await postHand({ title: "Hand Made Book", authors: "Some Writer, Other Artist", year: "2019", isbn: "", status: "want_to_read", seriesId: "", position: "" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toMatch(/^\/works\/\d+$/);
});

test("add_by_hand refuses a missing title, an invalid ISBN, a bad year and an unknown series", async () => {
  for (const [fields, message] of [
    [{ title: "  " }, "Enter a title."],
    [{ title: "T", isbn: "12345" }, "That isn't a valid ISBN — check the digits."],
    [{ title: "T", isbn: "9781250793792" }, "That isn't a valid ISBN — check the digits."],
    [{ title: "T", year: "19x" }, "Enter the year as a number."],
    [{ title: "T", year: "1e3" }, "Enter the year as a number."],
    [{ title: "T", year: "-5" }, "Enter the year as a number."],
    [{ title: "T", position: "0x10" }, "Enter the series number as a number."],
    [{ title: "T", position: "-1" }, "Enter the series number as a number."],
    [{ title: "T", seriesId: "999999" }, "That series doesn't exist."],
  ] as const) {
    const res = await postHand({ authors: "", year: "", isbn: "", status: "want_to_read", seriesId: "", position: "", ...fields });
    expect(res.init?.status, message).toBe(400);
    expect(res.data, message).toEqual({ error: message });
  }
});

async function seedGerblins() {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const { workId } = ingestCandidate(getDb(), { provider: "t", externalId: "gerb", title: "Here There Be Gerblins", authors: ["A"], isbns: ["1250793793"] });
  return workId;
}
const typed = { title: "The Eleventh Hour", authors: "", year: "", isbn: "9781250793799", status: "want_to_read", seriesId: "", position: "" };

test("add_by_hand with an ISBN already on a book says so and creates nothing", async () => {
  const workId = await seedGerblins();
  const { getDb } = await import("../app/db/client.server");
  const { work } = await import("../app/db/schema");
  const count = () => getDb().select().from(work).all().length;
  const before = count();
  const res = await postHand(typed);
  expect(res.status).toBeUndefined();
  expect(res.data).toEqual({ duplicate: { workId, title: "Here There Be Gerblins" } });
  expect(count()).toBe(before);
});

test("add_by_hand with withoutIsbn adds a new book with no edition", async () => {
  await seedGerblins();
  const { getDb } = await import("../app/db/client.server");
  const { work, edition, libraryEntry } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const res = await postHand({ ...typed, withoutIsbn: "1" });
  expect(res.status).toBe(302);
  const id = Number(res.headers.get("Location")!.split("/").pop());
  expect(getDb().select().from(work).where(eq(work.id, id)).get()?.title).toBe("The Eleventh Hour");
  expect(getDb().select().from(libraryEntry).where(eq(libraryEntry.workId, id)).get()?.status).toBe("want_to_read");
  expect(getDb().select().from(edition).where(eq(edition.workId, id)).all()).toEqual([]);
});

test("the hand form shows the duplicate notice with a link and an add-anyway button", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createRoutesStub } = await import("react-router");
  const route = await import("../app/routes/_app.add");
  const request = await authedRequest("http://x/add");
  const loaderData = await (route.loader as any)({ request, params: {} });
  const actionData = { duplicate: { workId: 7, title: "Here There Be Gerblins" } };
  const Stub = createRoutesStub([{ id: "add", path: "/add", Component: route.default as any, loader: () => loaderData }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: ["/add"], hydrationData: { loaderData: { add: loaderData }, actionData: { add: actionData } } }));
  expect(html).toContain("That ISBN is already on");
  expect(html).toContain("Here There Be Gerblins");
  expect(html).toMatch(/<a[^>]*href="\/works\/7"[^>]*>Open that book<\/a>/);
  expect(html).toMatch(/<button[^>]*name="withoutIsbn"[^>]*value="1"[^>]*>Add anyway without the ISBN<\/button>|<button[^>]*value="1"[^>]*name="withoutIsbn"[^>]*>Add anyway without the ISBN<\/button>/);
  expect(html).toMatch(/<details[^>]*open/);
  expect(html.indexOf(">Add book</button>")).toBeGreaterThan(0);
  expect(html.indexOf(">Add book</button>")).toBeLessThan(html.indexOf('name="withoutIsbn"'));
});

test("both status menus read in words and still send their codes", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createRoutesStub } = await import("react-router");
  const route = await import("../app/routes/_app.add");
  const url = "/add?title=Dune&q=Dune";
  const loaderData = await (route.loader as any)({ request: await authedRequest(`http://x${url}`), params: {} });
  const Stub = createRoutesStub([{ id: "add", path: "/add", Component: route.default as any, loader: () => loaderData }]);
  const html = renderToStaticMarkup(createElement(Stub, { initialEntries: [url], hydrationData: { loaderData: { add: loaderData } } }));
  const menus = [...html.matchAll(/<select[^>]*name="status"[\s\S]*?<\/select>/g)]
    .map((m) => [...m[0].matchAll(/<option(?: value="([^"]*)")?[^>]*>([^<]*)</g)].map((o) => [o[1], o[2]]));
  const words = { read: "Read", in_progress: "In progress", want_to_read: "Want to read", abandoned: "Abandoned" };
  expect(menus.length).toBeGreaterThanOrEqual(2); // a search result's, and the hand form's
  for (const menu of menus) expect(Object.fromEntries(menu)).toEqual(words);
});
