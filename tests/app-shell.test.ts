import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { expect, test } from "vitest";
import { AppShell } from "../app/components/AppShell";

function render(path: string, tidyCount = 0, undoCount = 0): string {
  const Stub = createRoutesStub([
    { path: "/", Component: () => createElement(AppShell, { side: "both", tidyCount, undo: { count: undoCount, latest: null } }), children: [{ path: "*", Component: () => null }] },
  ]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: [path] }));
}

/** The markup of the first element whose opening tag matches `open`, up to its matching close tag. */
function section(html: string, open: RegExp, tag: string): string {
  const start = html.search(open);
  if (start < 0) return "";
  let depth = 0;
  const re = new RegExp(`<${tag}[\\s>]|</${tag}>`, "g");
  re.lastIndex = start;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index + m[0].length);
  }
  return html.slice(start);
}
const mainNav = (html: string) => section(html, /<nav aria-label="Main"/, "nav");
const moreMenu = (html: string) => section(html, /<details data-row-menu[^>]*>(?=<summary aria-label="More")/, "details");

test("sidebar nav links every section and marks only the current one", () => {
  const nav = mainNav(render("/series"));
  for (const href of ["/", "/tidy", "/library", "/series", "/creators"]) {
    expect(nav).toContain(`href="${href}"`);
  }
  expect(nav).not.toContain('href="/follows"');
  expect(nav).not.toContain('href="/releases"');
  expect(nav).toMatch(/<a [^>]*aria-current="page"[^>]*href="\/series"|<a [^>]*href="\/series"[^>]*aria-current="page"/);
  expect(nav).not.toMatch(/<a [^>]*aria-current="page"[^>]*href="\/"|<a [^>]*href="\/"[^>]*aria-current="page"/);
});

test("Tidy up badge shows the count only when above zero", () => {
  expect(mainNav(render("/", 55))).toContain(">55<");
  const none = mainNav(render("/", 0));
  expect(none).toContain('href="/tidy"');
  expect(none).not.toContain(">0<");
});

test("the More menu holds Scan, Import, a downloading Export and Log out, and the main nav does not", () => {
  const html = render("/");
  const more = moreMenu(html);
  expect(more).toContain('href="/scan"');
  expect(more).toContain('href="/import"');
  expect(more).toContain('<a href="/export?format=json"');
  expect(more).toContain('action="/logout"');
  const nav = mainNav(html);
  expect(nav).toContain('href="/series"');
  for (const s of ['href="/scan"', 'href="/import"', "/export", 'action="/logout"']) expect(nav).not.toContain(s);
});

test("Undo shows in the sidebar and the phone's top bar only while there is something to undo", () => {
  const some = render("/", 0, 2);
  expect(section(some, /<aside/, "aside")).toMatch(/href="\/undo"[^>]*>.*?Undo \(2\)/);
  expect(some.match(/href="\/undo"/g)).toHaveLength(2);
  expect(render("/", 0, 0)).not.toContain('href="/undo"');
});

test("the shell adds no h1, ol, or Search/Add button", () => {
  const html = render("/");
  expect(html).not.toContain("<h1");
  expect(html).not.toContain("<ol");
  expect(html).not.toContain(">Search</button>");
  expect(html).not.toContain(">Add</button>");
  expect(html).toContain('href="/add"');
});

const tabsNav = (html: string) => section(html, /<nav aria-label="Tabs"/, "nav");
const phoneMenu = (html: string) => section(html, /<details data-row-menu[^>]*>(?=<summary aria-label="Menu")/, "details");

test("the tab bar links exactly Now, Tidy up, Search and Scan", () => {
  const tabs = tabsNav(render("/", 3));
  expect([...tabs.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(["/", "/tidy", "/library", "/scan"]);
  expect(tabs.match(/<a /g)).toHaveLength(4);
  expect(tabs).toMatch(/>Now<.*>Tidy up<.*>Search<.*>Scan</s);
  expect(tabs).toContain(">3<");
});

test("the phone Search tab is never marked current, even on /library", () => {
  const tabs = tabsNav(render("/library"));
  expect(tabs).toContain('href="/library"');
  expect(current(tabs, "/library")).toBe(false);
});

test("Library moves into the phone menu", () => {
  const menu = phoneMenu(render("/"));
  expect(menu).toMatch(/href="\/library"[^>]*>(<[^>]*>)*Library/);
  for (const s of ['href="/series"', 'href="/creators"', 'href="/import"']) expect(menu).toContain(s);
});

test("the phone menu holds the rest and is not a nav", () => {
  const html = render("/");
  const menu = phoneMenu(html);
  for (const s of ['href="/series"', 'href="/creators"', 'href="/add"', 'href="/import"', "/export?format=json", 'action="/logout"']) {
    expect(menu).toContain(s);
  }
  expect(menu).not.toContain('href="/follows"');
  expect(html.match(/<nav[\s>]/g)?.length).toBe(2);
});

const current = (nav: string, href: string) =>
  new RegExp(`<a [^>]*aria-current="page"[^>]*href="${href}"|<a [^>]*href="${href}"[^>]*aria-current="page"`).test(nav);

test("Now is current only on /, and Library only on /library", () => {
  const onNow = mainNav(render("/"));
  expect(onNow).toMatch(/href="\/"[^>]*>(<[^>]*>)*Now/);
  expect(current(onNow, "/")).toBe(true);
  expect(current(onNow, "/library")).toBe(false);
  const onLibrary = mainNav(render("/library"));
  expect(current(onLibrary, "/library")).toBe(true);
  expect(current(onLibrary, "/")).toBe(false);
});

test("the sidebar search box is a link to /library showing ⌘K, and the old searchbox is gone", () => {
  const aside = section(render("/"), /<aside/, "aside");
  expect(aside).toMatch(/<a [^>]*href="\/library"[^>]*>(<[^>]*>)*Search….*<kbd[^>]*>⌘K<\/kbd>/);
  expect(aside).not.toContain('name="q"');
  expect(aside).not.toContain('role="search"');
});
