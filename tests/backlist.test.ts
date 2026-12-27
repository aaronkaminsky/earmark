import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { expect, test } from "vitest";
import { Backlist } from "../app/components/Backlist";
import { createTestDb } from "../app/db/client.server";
import { creator, follow, release } from "../app/db/schema";
import { otherAuthors, splitBacklist, type BacklistRow } from "../app/lib/backlist";
import type { CollectedIn } from "../app/lib/collected-in";
import { creatorCandidates } from "../app/lib/releases.server";

const row = (id: number, title: string, authors: string[]): BacklistRow => ({ id, title, publicationDate: "2020", authors, plot: null, plotTags: [], plotChecked: true });

test("candidates carry their authors, and a row without provider data has none", () => {
  const db = createTestDb();
  const c = db.insert(creator).values({ name: "Ann Author" }).returning().get();
  const f = db.insert(follow).values({ targetType: "creator", targetId: c.id }).returning().get();
  const add = (title: string, rawData: string | null) =>
    db.insert(release).values({ followId: f.id, title, provider: "p", providerRef: title, matchKey: title, state: "seen", rawData }).run();
  add("A", JSON.stringify({ title: "A", authors: ["Ann Author", "Bo Writer"] }));
  add("B", null);
  expect(creatorCandidates(db, c.id).map((r) => [r.title, r.authors])).toEqual([["A", ["Ann Author", "Bo Writer"]], ["B", []]]);
});

test("books with another author go to the shared group; one name spelled differently does not", () => {
  const rows = [
    row(1, "Alone", ["Ann Author"]), row(2, "Shared", ["Ann Author", "Bo Writer"]), row(3, "Unknown", []),
    row(4, "Twice", ["Ann Author", "ann  author"]), row(5, "Surname First", ["Author, Ann", "Ann Author"]),
  ];
  const { own, shared } = splitBacklist(rows, "Ann Author");
  expect(own.map((r) => r.id)).toEqual([1, 3, 4, 5]);
  expect(shared.map((r) => r.id)).toEqual([2]);
});

test("other authors are named up to three, then counted", () => {
  expect(otherAuthors(["Ann Author"], "Ann Author")).toBe("");
  expect(otherAuthors(["Bo", "Ann Author"], "Ann Author")).toBe("with Bo");
  expect(otherAuthors(["Ann Author", "Bo", "Cy", "Di"], "Ann Author")).toBe("with Bo, Cy, Di");
  expect(otherAuthors(["Ann Author", "Bo", "Cy", "Di", "Ed"], "Ann Author")).toBe("with Bo, Cy, Di and 1 other");
  expect(otherAuthors(["Ann Author", "Bo", "Cy", "Di", "Ed", "Flo"], "Ann Author")).toBe("with Bo, Cy, Di and 2 others");
  // Filed under this creator, though the provider credits only someone else.
  expect(otherAuthors(["A. Penname"], "Ann Author")).toBe("by A. Penname");
});

function render(candidates: BacklistRow[], looking = false, collectedIn: Record<number, CollectedIn[]> = {}) {
  const Stub = createRoutesStub([{ path: "/", Component: () => createElement(Backlist, { candidates, backlistQ: "", creatorName: "Ann Author", looking, collectedIn }) }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/"] }));
}

test("each row starts on want to read, and shared books sit under their own heading", () => {
  const html = render([row(1, "Alone", ["Ann Author"]), row(2, "Shared", ["Ann Author", "Bo Writer"])]);
  expect(html.match(/<option value="want_to_read" selected="">/g)).toHaveLength(2);
  const split = html.indexOf("With other authors");
  expect(split).toBeGreaterThan(html.indexOf("Select Alone"));
  expect(html.indexOf("Select Shared")).toBeGreaterThan(split);
  expect(html).toContain("with Bo Writer");
});

test("with no shared books there is no second heading", () => {
  const html = render([row(1, "Alone", ["Ann Author"])]);
  expect(html).toContain("Select Alone");
  expect(html).not.toContain("With other authors");
});

test("a row shows its plot with more, at most three tags, and a Look up link", () => {
  const long = "A ship leaves a dying world. ".repeat(10).trim();
  const li = (html: string) => html.match(/<li[\s\S]*?<\/li>/)![0];
  const html = li(render([{ ...row(1, "Far Ship", ["Ann Author"]), plot: long, plotTags: ["Space", "War", "Hope", "Ships"] }]));
  expect(html).toContain(long);
  expect(html).toContain('aria-label="More about Far Ship"');
  expect(html).toContain("Space · War · Hope<");
  expect(html).toMatch(/href="https:\/\/www\.google\.com\/search\?q=Far%20Ship%20Ann%20Author"/);
  expect(li(render([{ ...row(1, "Far Ship", ["Ann Author"]), plot: "A ship leaves a dying world." }]))).not.toContain("More about");
});

test("a row waiting for its plot says so only while a lookup runs", () => {
  const waiting = { ...row(1, "Far Ship", ["Ann Author"]), plotChecked: false };
  expect(render([waiting], true)).toContain("Looking up the plot…");
  expect(render([waiting])).not.toContain("Looking up the plot…");
  expect(render([row(1, "Far Ship", ["Ann Author"])], true)).not.toContain("Looking up the plot…");
});

test("a row held by a collection names it, links to it and says what you did with it", () => {
  const rows = [row(1, "Inside", ["Ann Author"]), row(2, "Outside", ["Ann Author"])];
  const html = render(rows, false, { 1: [{ workId: 7, title: "Big Box", status: "read" }] }).replaceAll("<!-- -->", "");
  expect(html).toMatch(/Collected in <span><a[^>]*href="\/works\/7"[^>]*>Big Box<\/a> · Read/);
  expect(html.match(/Collected in/g)).toHaveLength(1);
  expect(html.indexOf("Collected in")).toBeLessThan(html.indexOf("Select Outside"));
});

test("a row's status menu reads in words and still sends its codes", () => {
  const select = render([row(1, "Alone", ["Ann Author"])]).match(/<select[^>]*aria-label="Status for Alone"[\s\S]*?<\/select>/)![0];
  expect([...select.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]])).toEqual([
    ["want_to_read", "Want to read"], ["in_progress", "In progress"], ["read", "Read"], ["abandoned", "Abandoned"], ["excluded", "Excluded"],
  ]);
});
