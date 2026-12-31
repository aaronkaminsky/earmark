import bcrypt from "bcryptjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeAll, expect, test } from "vitest";

beforeAll(async () => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const db = getDb();
  for (let i = 1; i <= 230; i++) {
    const { workId } = ingestCandidate(db, {
      provider: "t", externalId: `L${i}`, title: `Shelf ${String(i).padStart(3, "0")}`, authors: ["A"], isbns: i === 1 ? ["9780765334220"] : [], coverUrl: "https://x.test/c.jpg",
    });
    upsertLibraryEntry(db, workId, { status: i <= 3 ? "abandoned" : "read" });
  }
});

async function page(query: string) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const route = await import("../app/routes/_app.library");
  const url = `/library${query}`;
  const request = new Request(`http://x${url}`, { headers: { Cookie: (await createSessionCookie("pw"))! } });
  const data = await (route.loader as any)({ request });
  const Stub = createRoutesStub([{ id: "lib", path: "/library", Component: route.default as any, loader: () => data }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: [url], hydrationData: { loaderData: { lib: data } } }));
}
const rowCount = (html: string) => html.match(/Shelf \d{3}/g)?.length ?? 0;

test("the library shows 100 books at first, says so, and links to more", async () => {
  const html = await page("?sort=title&type=book");
  expect(rowCount(html)).toBe(100);
  expect(html).toContain("Showing 100 of 230");
  expect(html).toContain('href="/library?sort=title&amp;type=book&amp;show=200"');
  expect(html).toContain('href="/library?sort=title&amp;type=book&amp;show=all"');
});

test("more is added in the same order until none are left", async () => {
  const more = await page("?sort=title&show=200");
  expect(rowCount(more)).toBe(200);
  expect(more).toContain("Shelf 200");
  expect(more).not.toContain("Shelf 201");
  const all = await page("?sort=title&show=all");
  expect(rowCount(all)).toBe(230);
  expect(all).not.toContain("Showing");
  expect(rowCount(await page("?show=nonsense"))).toBe(100);
});

test("a short list has nothing more to show", async () => {
  const html = await page("?status=abandoned");
  expect(rowCount(html)).toBe(3);
  expect(html).not.toContain("Showing");
});

test("covers load as they come into view, and the search box and filters have names", async () => {
  const html = await page("?status=abandoned");
  expect(html.match(/<img[^>]*>/g)!.every((img) => img.includes('loading="lazy"'))).toBe(true);
  for (const label of ["Search your library", "Status", "Type", "Priority"]) expect(html).toContain(`aria-label="${label}"`);
});

test("a status is written as words, in the row and in the filter, and stays on one line", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { libraryEntry, work } = await import("../app/db/schema");
  const db = getDb();
  for (const [title, mediaType, status] of [["Fog Atlas", "book", "in_progress"], ["Night Ferry", "movie", "want_to_read"]] as const) {
    const { id } = db.insert(work).values({ title, mediaType }).returning().get();
    db.insert(libraryEntry).values({ workId: id, status }).run();
  }
  const badge = async (q: string) => (await page(q)).split("<tbody")[1].match(/<span class="([^"]*rounded-full[^"]*)">([^<]*)<\/span>/)!.slice(1);
  expect((await badge("?q=atlas"))[1]).toBe("In progress");
  const [classes, text] = await badge("?q=ferry");
  expect(text).toBe("Want to watch");
  expect(classes).toContain("whitespace-nowrap");
  const html = await page("?status=in_progress");
  expect(html).toMatch(/<option value="in_progress"[^>]*>In progress<\/option>/);
  expect(html).not.toMatch(/>(in_progress|want_to_read)</);
});

test("a wanted book has a Borrow link to the library's search; a read book and a wanted season don't", async () => {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate, upsertLibraryEntry } = await import("../app/lib/catalog.server");
  const { work } = await import("../app/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = getDb();
  const add = (title: string, status: "read" | "want_to_read") => {
    const { workId } = ingestCandidate(db, { provider: "t", externalId: title, title, authors: ["Ada Quill"], isbns: [] });
    upsertLibraryEntry(db, workId, { status });
    return workId;
  };
  add("Night Ferry", "want_to_read"); add("Paper Moons", "read");
  db.update(work).set({ mediaType: "tv" }).where(eq(work.id, add("Harbor Lights", "want_to_read"))).run();
  const html = await page("?q=Quill");
  for (const title of ["Night Ferry", "Paper Moons", "Harbor Lights"]) expect(html).toContain(title);
  const links = html.match(/<a [^>]*search\.worldcat\.org[^>]*>/g) ?? [];
  expect(links).toHaveLength(1);
  expect(links[0]).toContain("q=Night%20Ferry%20Ada%20Quill");
  expect(links[0]).toContain('aria-label="Borrow Night Ferry"');
});
