import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { expect, test } from "vitest";
import { ReleasesInbox } from "../app/components/ReleasesInbox";
import type { MediaType } from "../app/lib/media";
import type { InboxGroup } from "../app/lib/releases.server";

const row = (id: number, g: Pick<InboxGroup, "followId" | "targetType" | "targetId" | "targetName">) => ({
  id, title: `Release ${id}`, publicationDate: null, provider: "hardcover", mediaType: "book" as MediaType, language: null, state: "new" as const, author: "Writer", plot: null as string | null, plotTags: [] as string[], plotChecked: true, ...g,
});
function render(groups: InboxGroup[]) {
  const Stub = createRoutesStub([{ path: "/releases", Component: () => createElement(ReleasesInbox, { groups, looking: false, books: {} }) }]);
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

test("a release shows its plot outside the row's label, so reading on doesn't tick the row", () => {
  const g = { followId: 1, targetType: "series" as const, targetId: 10, targetName: "Saga" };
  const html = rowHtml(render([{ ...g, rows: [{ ...row(8, g), plot: "A ship leaves a dying world. ".repeat(10), plotTags: ["Space"] }] }]), 8);
  expect(html).toContain('aria-label="More about Release 8"');
  expect(html.match(/<label[\s\S]*?<\/label>/)![0]).not.toContain("A ship leaves");
});

test("a season is added to its own show in watching words; a film keeps the choice of series", () => {
  const g = { followId: 1, targetType: "series" as const, targetId: 10, targetName: "Harbor Lights" };
  const html = render([{ ...g, rows: [{ ...row(5, g), mediaType: "tv", provider: "tmdb_season" }, { ...row(6, g), mediaType: "movie", provider: "tmdb_movie" }, row(7, g)] }]);
  const [season, film, book] = [5, 6, 7].map((id) => rowHtml(html, id));
  expect(season).toMatch(/value="add"[^>]*>Add</);
  for (const word of ["Library only", "Other series", "Add to series", "want to read", "tmdb_season"]) expect(season).not.toContain(word);
  expect(season).toContain(">want to watch</option>");
  expect(season).toContain("TMDB");
  for (const word of ["Library only", "Other series", "Add to series", ">watched</option>"]) expect(film).toContain(word);
  expect(book).toContain(">want to read</option>");
});

test("a book can be marked as one already owned; a season or film can't", () => {
  const g = { followId: 1, targetType: "series" as const, targetId: 10, targetName: "Harbor Lights" };
  const html = render([{ ...g, rows: [row(5, g), { ...row(6, g), mediaType: "tv" }, { ...row(7, g), mediaType: "movie" }] }]);
  expect(rowHtml(html, 5)).toMatch(/<button[^>]*type="button"[^>]*>Already have it…<\/button>/);
  for (const id of [6, 7]) {
    expect(rowHtml(html, id)).toContain(`Release ${id}`);
    expect(rowHtml(html, id)).not.toContain("Already have it");
  }
});
