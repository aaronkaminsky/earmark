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

const next = (seriesId: number, over: Record<string, unknown> = {}) => ({
  seriesId, seriesName: `Saga ${seriesId}`, title: `Next ${seriesId}`, workId: null, kind: "main", groupName: null,
  bookId: null, status: null, read: 1, total: 3, newCount: 0, ...over,
});
const upNext = (rows: ReturnType<typeof next>[], total = rows.length) => ({ upNext: { rows, total } });
/** One Up next row's markup, from its series link up to the next row. */
const rowOf = (html: string, seriesId: number) => {
  const section = sectionOf(html, "Up next");
  const at = section.indexOf(`href="/series/${seriesId}"`);
  if (at < 0) return "";
  const end = section.indexOf("</li>", at);
  return section.slice(section.lastIndexOf("<li", at), end);
};

test("a library next book offers Start and Borrow; a Hardcover-only one offers Add to want to read and Borrow", async () => {
  const html = await render(upNext([next(1, { workId: 5 }), next(2, { bookId: "HC-1" })]));
  const library = rowOf(html, 1);
  expect(library).toMatch(/<form[^>]*action="\/works\/5"/);
  expect(library).toMatch(/<button[^>]*value="in_progress"[^>]*>Start<\/button>/);
  expect(library).toMatch(/<a[^>]*href="https:\/\/sjpl\.bibliocommons\.com[^"]*"[^>]*>Borrow/);
  const hardcover = rowOf(html, 2);
  expect(hardcover).toContain('name="intent" value="want_series_member"');
  expect(hardcover).toContain('name="bookId" value="HC-1"');
  expect(hardcover).toContain(">Add to want to read</button>");
  expect(hardcover).toContain("sjpl.bibliocommons.com");
  expect(hardcover).not.toContain(">Start</button>");
});

test("a next book already in progress shows Reading, not Start", async () => {
  const html = await render(upNext([next(1, { workId: 5, status: "in_progress" }), next(2, { workId: 6, status: "want_to_read" })]));
  expect(rowOf(html, 2)).toContain(">Start</button>");
  const reading = rowOf(html, 1);
  expect(reading).toContain("Reading");
  expect(reading).not.toContain(">Start</button>");
});

test("progress bar and new badge", async () => {
  const html = await render(upNext([next(1, { read: 3, total: 7, newCount: 2 }), next(2, { newCount: 0 })]));
  expect(rowOf(html, 1)).toContain('aria-label="3 of 7 read"');
  expect(rowOf(html, 1)).toContain("2 new");
  expect(rowOf(html, 2)).toContain('aria-label="1 of 3 read"');
  expect(rowOf(html, 2)).not.toContain(" new<");
});

test("See all N appears only past 5", async () => {
  const five = [1, 2, 3, 4, 5].map((i) => next(i));
  expect(sectionOf(await render(upNext(five, 7)), "Up next")).toMatch(/href="\/series\?follow=next"[^>]*>See all 7/);
  const html = sectionOf(await render(upNext(five, 5)), "Up next");
  expect(html).toContain('href="/series/5"');
  expect(html).not.toContain("See all");
});

test("with no followed series next, Up next says so", async () => {
  const html = sectionOf(await render(upNext([])), "Up next");
  expect(html).toContain("No followed series with something next.");
  expect(html).toContain('href="/series"');
});
