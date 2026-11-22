import bcrypt from "bcryptjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeAll, expect, test } from "vitest";
import type { ReadingRow } from "../app/lib/dashboard.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

/** Renders Now with the real loader's (empty-db) data, overridden by `over`. */
async function render(over: Record<string, unknown> = {}): Promise<string> {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const route = await import("../app/routes/_app._index");
  const request = new Request("http://x/", { headers: { Cookie: (await createSessionCookie("pw"))! } });
  const data = { ...(await (route.loader as any)({ request, params: {} })), ...over };
  const Stub = createRoutesStub([{ id: "index", path: "/", Component: route.default as any, loader: () => data }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/"], hydrationData: { loaderData: { index: data } } }));
}

const reading = (workId: number, over: Partial<ReadingRow> = {}): ReadingRow => ({
  workId, title: `Reading ${workId}`, mediaType: "book", coverUrl: null,
  seriesId: null, seriesName: null, position: null, notes: null, ...over,
});

/** The markup from the h2 `heading` up to the next h2. */
const sectionOf = (html: string, heading: string) => {
  const at = html.indexOf(`>${heading}</h2>`);
  if (at < 0) return "";
  const next = html.indexOf("<h2", at);
  return html.slice(at, next < 0 ? undefined : next);
};

test("each reading row has Finished posting set_status read to its book, and a note box", async () => {
  const html = sectionOf(await render({ reading: [reading(7, { seriesId: 3, seriesName: "Saga", position: 2 })] }), "Reading");
  const form = html.match(/<form[^>]*action="\/works\/7"[^>]*>[\s\S]*?<\/form>/)?.[0] ?? "";
  expect(form).toContain('name="intent" value="set_status"');
  const finished = form.match(/<button[^>]*>Finished<\/button>/)?.[0] ?? "";
  expect(finished).toContain('name="status"');
  expect(finished).toContain('value="read"');
  expect(html).toContain('aria-label="Note"');
  expect(html).toContain('href="/series/3"');
  expect(html).toContain("#2");
});

test("with nothing in progress, Reading says so and points at Up next", async () => {
  const html = sectionOf(await render({ reading: [] }), "Reading");
  expect(html).toContain("Nothing in progress.");
  expect(html).toContain('href="#up-next"');
});

test("On your list links each book and See all to /library?status=want_to_read", async () => {
  const html = sectionOf(await render({ onYourList: [{ workId: 9, title: "Wanted", updatedAt: "2026-11-22" }] }), "On your list");
  expect(html).toContain('href="/works/9"');
  expect(html).toContain("Wanted");
  expect(html).toMatch(/href="\/library\?status=want_to_read"[^>]*>See all/);
});

test("On your list is left out when empty", async () => {
  expect(await render({ onYourList: [] })).not.toContain(">On your list</h2>");
  expect(await render({ onYourList: [{ workId: 9, title: "Wanted", updatedAt: "x" }] })).toContain(">On your list</h2>");
});

test("Recently changed shows title, status and date", async () => {
  const html = sectionOf(await render({
    recent: [{ workId: 4, title: "Dune", status: "read", change: "updated", at: "2026-11-22T10:00:00.000Z" }],
  }), "Recently changed");
  expect(html).toContain('href="/works/4"');
  expect(html).toContain("Dune");
  expect(html).toContain(">read<");
  expect(html).toContain("2026-11-22");
  expect(html).toContain("changed");
});
