import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { expect, test } from "vitest";
import { SeriesComparison } from "../app/components/SeriesComparison";
import type { LibraryWork } from "../app/lib/series-compare";
import type { GroupedMember } from "../app/lib/series-groups";
import type { GroupedComparison } from "../app/lib/series-standing";

const member = (id: string, title: string, over: Partial<GroupedMember>): GroupedMember => ({
  externalId: id, title, authors: ["A"], position: null, releaseDate: null, releaseYear: null,
  group: "other", groupName: null, groupPosition: null, tags: [], compilation: false, anthology: false, ...over,
});
const work = (workId: number, title: string, position: number | null): LibraryWork => ({
  workId, title, author: "A", position, status: "read", linkedBookId: null, isbnBookId: null, inHardcoverList: false,
});

function render(compare: GroupedComparison): string {
  const Stub = createRoutesStub([{ path: "/", Component: () => createElement(SeriesComparison, { compare, followed: false }) }]);
  return renderToStaticMarkup(createElement(Stub));
}

const base = { extras: [], inList: [], hidden: [], trackMode: "volumes" as const, contents: {}, stories: {} };

test("a row rescued from hidden into Other gets no Link and no Use, while a visible Other row keeps its Link", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "other", name: null, read: 2, total: 3, rows: [
        { kind: "assumed", via: "title", member: member("V", "Visible Side Book", {}), work: work(1, "Visible Side Book", null) },
        { kind: "assumed", via: "isbn", member: member("B", "Saga Omnibus", { tags: ["box set"], rescued: true }), work: work(2, "Saga Omnibus", null) },
        // Its member position was 3 before the rescue, so 2a would offer "Use 3".
        { kind: "owned", via: "link", positionDiffers: true, member: member("T", "Big Anthology", { tags: ["anthology"], rescued: true }),
          work: work(3, "Big Anthology", 7) },
      ],
    }],
  });
  expect(html).toContain('aria-label="Link Visible Side Book"');
  expect(html).not.toContain('aria-label="Link Saga Omnibus"');
  expect(html).toContain('aria-label="Remove Saga Omnibus from series"');
  expect(html).toContain('aria-label="Position of Saga Omnibus"');
  expect(html).not.toContain("Use ");
  expect(html).not.toContain("position 7");
  expect(html).toContain('aria-label="Remove Big Anthology from series"');
  expect(html).toContain("box set");
  expect(html).toContain("Other books in this world");
});

test("a visible row tagged anthology is not rescued: it keeps its Link", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "stories", name: null, read: 1, total: 1, rows: [
        { kind: "assumed", via: "title", member: member("A", "Shadowed Souls", { group: "stories", tags: ["anthology"] }),
          work: work(5, "Shadowed Souls", null) },
      ],
    }],
  });
  expect(html).toContain('aria-label="Link Shadowed Souls"');
});

test("the Same as list numbers a story by its group position", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "stories", name: null, read: 0, total: 1, rows: [
        { kind: "missing", release: null, member: member("S", "The Warrior", { group: "stories", position: null, groupPosition: 10.3 }) },
      ],
    }],
    extras: [work(6, "Stray Novella", null)],
  });
  expect(html).toMatch(/<option value="S">10\.3(<!-- -->)? · (<!-- -->)?The Warrior<\/option>/);
});

test("the number column shows a story's group position", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "stories", name: null, read: 0, total: 1, rows: [
        { kind: "missing", release: null, member: member("S", "The Warrior", { group: "stories", position: null, groupPosition: 10.3 }) },
      ],
    }],
  });
  expect(html).toContain('<td class="py-1 pr-2 text-gray-500 dark:text-gray-400">10.3</td>');
  expect(html).toContain("Short stories &amp; novellas");
});

test("a main row with a differing position still offers Use, numbered by its group position", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 1, total: 1, rows: [
        { kind: "owned", via: "link", positionDiffers: true, member: member("M", "Main Two", { group: "main", position: 2, groupPosition: 2 }),
          work: work(4, "Main Two", 9) },
      ],
    }],
  });
  expect(html).toContain('aria-label="Use 2 for Main Two"');
  expect(html).toContain("position 9 → 2");
  expect(html).toContain("Main series");
  expect(html).toContain("1/1");
});

test("the hidden list renders only when something is hidden", () => {
  const groups: GroupedComparison["groups"] = [{
    kind: "main", name: null, read: 0, total: 1, rows: [
      { kind: "missing", release: null, member: member("M1", "Main One", { group: "main", position: 1, groupPosition: 1 }) },
    ],
  }];
  const shown = render({ ...base, groups, hidden: [{ bookId: "9", title: "Translated One", reason: "other edition" }] });
  expect(shown).toContain("Show 1 hidden");
  expect(shown).toContain("Translated One — other edition");
  const none = render({ ...base, groups });
  expect(none).toContain("Main One");
  expect(none).not.toContain("Show ");
});

const menuSlices = (html: string) => html.match(/<details data-row-menu[\s\S]*?<\/details>/g) ?? [];

test("an owned row shows one title, linked to its work, with no second title when they match", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 2, total: 2, rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("A", "Same Title", { group: "main", position: 1, groupPosition: 1 }),
          work: work(11, "  same title ", 1) },
        { kind: "owned", via: "link", positionDiffers: false, member: member("B", "Small Favor", { group: "main", position: 2, groupPosition: 2 }),
          work: work(12, "Small Favor (Dresden Files, #10)", 2) },
      ],
    }],
  });
  expect(html.match(/href="\/works\/11"/g)).toHaveLength(1);
  expect(html).toContain(">Same Title</a>");
  expect(html).not.toContain("· same title");
  expect(html).not.toContain("· <!-- -->same title");
  expect(html).toMatch(/· (<!-- -->)?Small Favor \(Dresden Files, #10\)/);
  expect(html).toContain(">Small Favor</a>");
});

test("row actions live in the row menu, once each", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 1, total: 2, rows: [
        { kind: "owned", via: "link", positionDiffers: true, member: member("M", "Main Two", { group: "main", position: 2, groupPosition: 2 }),
          work: work(4, "Main Two", 9) },
        { kind: "missing", release: null, member: member("N", "Main Three", { group: "main", position: 3, groupPosition: 3 }) },
      ],
    }],
  });
  const slices = menuSlices(html);
  expect(slices).toHaveLength(2);
  const labels = ["Use 2 for Main Two", "Position of Main Two", "Set position of Main Two", "Remove Main Two from series", "Add Main Three", "Status for Main Three"];
  for (const l of labels) {
    expect(html.split(`aria-label="${l}"`)).toHaveLength(2);
    expect(slices.filter((s) => s.includes(`aria-label="${l}"`))).toHaveLength(1);
  }
  expect(slices[0]).toContain('aria-label="Actions for Main Two"');
  expect(slices[1]).toContain('aria-label="Actions for Main Three"');
  expect(slices[1]).not.toContain("Remove Main Two");
});

test("a missing row has no link, an owned row in the same render has one", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 1, total: 2, rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("A", "Owned One", { group: "main", position: 1, groupPosition: 1 }), work: work(21, "Owned One", 1) },
        { kind: "missing", release: null, member: member("B", "Missing Two", { group: "main", position: 2, groupPosition: 2 }) },
      ],
    }],
  });
  expect(html.match(/<a /g)).toHaveLength(1);
  expect(html).toContain('href="/works/21"');
  expect(html).toContain("Missing Two");
  expect(html).toContain("— missing");
});

test("a nested contained row has no menu, an owned row in the same group does", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "stories", name: null, read: 2, total: 2, rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("C", "Tales Collected", { group: "stories", compilation: true }), work: work(30, "Tales Collected", null) },
        { kind: "contained", nested: true, member: member("D", "Tale Alpha", { group: "stories" }), collection: work(30, "Tales Collected", null) },
      ],
    }],
  });
  const slices = menuSlices(html);
  expect(slices).toHaveLength(1);
  expect(slices[0]).toContain('aria-label="Actions for Tales Collected"');
  expect(html).not.toContain("Actions for Tale Alpha");
  expect(html).toContain("border-l-2 border-orange-300 pl-2");
  expect(html).toContain("Tale Alpha");
});

test("a non-nested contained row in the main group has no menu, an owned row in the same render does", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 2, total: 2, rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("A", "Owned One", { group: "main", position: 1, groupPosition: 1 }), work: work(40, "Owned One", 1) },
        { kind: "contained", nested: false, member: member("B", "Held Two", { group: "main", position: 2, groupPosition: 2 }), collection: work(41, "Big Box", null) },
      ],
    }],
  });
  const slices = menuSlices(html);
  expect(slices).toHaveLength(1);
  expect(slices[0]).toContain('aria-label="Actions for Owned One"');
  expect(html.match(/data-row-menu/g)).toHaveLength(1);
  expect(html).toContain("Held Two");
});
