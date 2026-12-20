import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { expect, test } from "vitest";
import { ReleasesInbox } from "../app/components/ReleasesInbox";
import type { InboxGroup } from "../app/lib/releases.server";

const row = (id: number, g: Pick<InboxGroup, "followId" | "targetType" | "targetId" | "targetName">) => ({
  id, title: `Release ${id}`, publicationDate: null, provider: "hardcover", language: null, state: "new" as const, author: "Writer", ...g,
});
function render(groups: InboxGroup[]) {
  const Stub = createRoutesStub([{ path: "/releases", Component: () => createElement(ReleasesInbox, { groups }) }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/releases"] }));
}
const rowHtml = (html: string, id: number) => html.match(new RegExp(`<li[^>]*>(?:(?!</li>)[\\s\\S])*value="${id}"[\\s\\S]*?</li>`))?.[0] ?? "";

test("a series follow's release offers Add to series, Library only and Other series", () => {
  const g = { followId: 1, targetType: "series" as const, targetId: 10, targetName: "Saga" };
  const html = rowHtml(render([{ ...g, rows: [row(5, g)] }]), 5);
  expect(html).toMatch(/value="add"[^>]*>Add to series</);
  expect(html).toMatch(/value="add_library"[^>]*>Library only</);
  expect(html).toMatch(/value="add_elsewhere"[^>]*>Other series…</);
});

test("a creator follow's release offers just Add (library only) and Other series", () => {
  const g = { followId: 2, targetType: "creator" as const, targetId: 20, targetName: "Writer" };
  const html = rowHtml(render([{ ...g, rows: [row(6, g)] }]), 6);
  expect(html).toMatch(/value="add_library"[^>]*>Add</);
  expect(html).not.toContain(">Add to series<");
  expect(html).not.toContain(">Library only<");
  expect(html).toMatch(/value="add_elsewhere"[^>]*>Other series…</);
});

test("each release has a visible Look up link to a web search", () => {
  const g = { followId: 1, targetType: "series" as const, targetId: 10, targetName: "Saga" };
  const html = rowHtml(render([{ ...g, rows: [row(7, g)] }]), 7);
  expect(html).toMatch(/<a[^>]*href="https:\/\/www\.google\.com\/search\?q=Release%207%20Writer"[^>]*>Look up ↗<\/a>/);
});
