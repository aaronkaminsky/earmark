import bcrypt from "bcryptjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeAll, expect, test } from "vitest";
import type { ReadingRow } from "../app/lib/dashboard.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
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

test("Now has no On your list section", async () => {
  expect(await render({})).not.toContain(">On your list</h2>");
});

const recent = (workId: number, over: Record<string, unknown> = {}) => ({
  workId, title: `Changed ${workId}`, status: "in_progress", kind: "changed", fromStatus: null, rating: null,
  at: "2026-11-22 23:14:00", ...over,
});
/** One Recently changed row's markup, from its title link to the end of its li. */
const recentRowOf = (html: string, workId: number) => {
  const section = sectionOf(html, "Recently changed");
  const at = section.indexOf(`href="/works/${workId}"`);
  if (at < 0) return "";
  return section.slice(section.lastIndexOf("<li", at), section.indexOf("</li>", at));
};

test("Recently changed says a status change in words", async () => {
  const html = sectionOf(await render({
    recent: [recent(4, { title: "Dune", kind: "status", fromStatus: "want_to_read" })],
  }), "Recently changed");
  expect(html).toContain('href="/works/4"');
  expect(html).toContain("Dune");
  expect(html).toContain("Want to read →");
  expect(html).toContain(">In progress<");
  expect(html).toMatch(/<time[^>]*datetime="2026-11-22T23:14:00.000Z"/i);
  expect(html).toMatch(/<time[^>]*title="[^"]*2026[^"]*"/);
});

test("Recently changed rating and note rows have no badge", async () => {
  const html = await render({ recent: [recent(1, { kind: "rating", rating: 3 }), recent(2, { kind: "note" })] });
  expect(recentRowOf(html, 1)).toContain("rated ★★★");
  expect(recentRowOf(html, 1)).not.toContain(">In progress<");
  expect(recentRowOf(html, 2)).toContain("note edited");
  expect(recentRowOf(html, 2)).not.toContain(">In progress<");
});

const next = (seriesId: number, over: Record<string, unknown> = {}) => ({
  seriesId, seriesName: `Saga ${seriesId}`, title: `Next ${seriesId}`, workId: null, kind: "main", groupName: null,
  bookId: null, status: null, read: 1, total: 3, coverUrl: null, newCount: 0, band: "default", priority: null, ...over,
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
  expect(library).toMatch(/<a[^>]*href="https:\/\/search\.worldcat\.org\/search\?q=[^"]*"[^>]*>Borrow/);
  const hardcover = rowOf(html, 2);
  expect(hardcover).toContain('name="intent" value="want_series_member"');
  expect(hardcover).toContain('name="bookId" value="HC-1"');
  expect(hardcover).toContain(">Add to want to read</button>");
  expect(hardcover).toContain("search.worldcat.org");
  expect(hardcover).not.toContain(">Start</button>");
});

test("Up next's Borrow link names the author", async () => {
  const html = await render(upNext([next(1, { workId: 5, creator: "Ada Quill" })]));
  expect(rowOf(html, 1)).toContain("q=Next%201%20Ada%20Quill");
});

test("an Up next row puts the title first and its actions right under it", async () => {
  const row = rowOf(await render(upNext([next(1, { workId: 5 })])), 1);
  const title = row.indexOf("Next 1");
  const series = row.indexOf('href="/series/1"');
  const start = row.indexOf(">Start</button>");
  expect(title).toBeGreaterThan(-1);
  expect(title).toBeLessThan(series);
  expect(series).toBeLessThan(start);
  expect(row).not.toContain("Next:");
});

test("an Up next row shows the library cover, else the placeholder", async () => {
  const html = await render(upNext([next(1, { workId: 5, coverUrl: "https://img/x.jpg" }), next(2, { bookId: "HC-1" })]));
  expect(rowOf(html, 1)).toContain('src="https://img/x.jpg"');
  expect(rowOf(html, 2)).not.toContain("<img");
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

test("Up next shows 5 rows, and Show all N reveals the rest in place", async () => {
  const seven = [1, 2, 3, 4, 5, 6, 7].map((i) => next(i));
  const html = sectionOf(await render(upNext(seven)), "Up next");
  const more = html.slice(html.indexOf("<details"));
  expect(more).toMatch(/<summary[^>]*>Show all 7<\/summary>/);
  expect(more).toContain('href="/series/6"');
  expect(html.slice(0, html.indexOf("<details"))).toContain('href="/series/5"');
  expect(html.slice(0, html.indexOf("<details"))).not.toContain('href="/series/6"');
  expect(html).not.toContain("/series?follow=next");
  const five = sectionOf(await render(upNext(seven.slice(0, 5))), "Up next");
  expect(five).not.toContain("Show all");
});

test("a row with a library book has a Priority menu offering High, Low, Snooze and Clear", async () => {
  const row = rowOf(await render(upNext([next(1, { workId: 5, status: "want_to_read", priority: "high", band: "high" })])), 1);
  expect(row).toContain('aria-label="Priority for Next 1"');
  for (const [value, label] of [["high", "High"], ["low", "Low"], ["snoozed", "Snooze"], ["", "Clear"]]) {
    const button = row.match(new RegExp(`<button[^>]*value="${value}"[^>]*>${label}</button>`))?.[0] ?? "";
    expect(button, label).toContain('name="priority"');
  }
  expect(row).toMatch(/<form[^>]*action="\/works\/5"[^>]*>\s*<input type="hidden" name="intent" value="set_priority"/);
});

test("a High row says High and a just-released row says New", async () => {
  const html = await render(upNext([next(1, { workId: 5, band: "high", priority: "high" }), next(2, { workId: 6, band: "new" })]));
  expect(rowOf(html, 1)).toMatch(/>High</);
  expect(rowOf(html, 2)).toMatch(/>New</);
});

test("a row outside a followed series shows no series link or progress", async () => {
  const html = sectionOf(await render(upNext([next(0, { seriesId: null, seriesName: null, title: "Solo Pick", workId: 9, read: 0, total: 0, band: "high", priority: "high" })])), "Up next");
  expect(html).toContain("Solo Pick");
  expect(html).not.toContain('href="/series/');
  expect(html).not.toContain("of 0 read");
});

test("with no followed series next, Up next says so", async () => {
  const html = sectionOf(await render(upNext([])), "Up next");
  expect(html).toContain("No followed series with something next.");
  expect(html).toContain('href="/series"');
});

test("a row whose book has no status yet offers no Priority menu", async () => {
  const html = await render(upNext([next(1, { workId: 5, status: null }), next(2, { workId: 6, status: "want_to_read" })]));
  expect(rowOf(html, 1)).not.toContain("Priority for");
  expect(rowOf(html, 2)).toContain('aria-label="Priority for Next 2"');
});
