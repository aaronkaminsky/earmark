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
  const html = await page("?sort=title&type=book&removed=Gone");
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
