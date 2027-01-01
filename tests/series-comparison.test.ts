import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { expect, test } from "vitest";
import { compareErrorFrom, ContentsDialog } from "../app/components/ContentsDialog";
import { foldRows, SeriesComparison } from "../app/components/SeriesComparison";
import { ProblemPanel } from "../app/components/ProblemPanel";
import type { Problem } from "../app/lib/series-problems";
import type { CompareRow } from "../app/lib/series-compare";
import type { LibraryWork } from "../app/lib/series-compare";
import type { GroupedMember } from "../app/lib/series-groups";
import type { GroupedComparison } from "../app/lib/series-standing";
import type { MergePreview, WorkSnapshot } from "../app/lib/merge-entries";

const member = (id: string, title: string, over: Partial<GroupedMember>): GroupedMember => ({
  externalId: id, title, authors: ["A"], position: null, releaseDate: null, releaseYear: null,
  group: "other", groupName: null, groupPosition: null, tags: [], compilation: false, anthology: false, ...over,
});
const work = (workId: number, title: string, position: number | null): LibraryWork => ({
  workId, title, author: "A", position, status: "read", linkedBookId: null, isbnBookId: null, inHardcoverList: false, collection: null, kind: null,
});

function renderPanel(problem: Problem, subject: { row?: CompareRow; work?: LibraryWork }, pairable: GroupedMember[] = [], compare: GroupedComparison = { ...base, groups: [] }): string {
  const Stub = createRoutesStub([{ path: "/", Component: () => createElement(ProblemPanel, { problem, ...subject, compare, pairable }) }]);
  return renderToStaticMarkup(createElement(Stub));
}

function render(compare: GroupedComparison, initialOpenKey: string | null = null): string {
  const Stub = createRoutesStub([{ path: "/", Component: () => createElement(SeriesComparison, { compare, followed: false, initialOpenKey }) }]);
  return renderToStaticMarkup(createElement(Stub));
}

const base = { extras: [], inList: [], hidden: [], trackMode: "volumes" as const, contents: {}, stories: {} };

test("a row rescued from hidden into Other gets no Problem button and no Use, while a visible Other row keeps its triangle", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "other", name: null, read: 2, total: 3, unlisted: [], rows: [
        { kind: "assumed", via: "title", member: member("V", "Visible Side Book", {}), work: work(1, "Visible Side Book", null) },
        { kind: "assumed", via: "isbn", member: member("B", "Saga Omnibus", { tags: ["box set"], rescued: true }), work: work(2, "Saga Omnibus", null) },
        // Its member position was 3 before the rescue, so 2a would offer "Use 3".
        { kind: "owned", via: "link", positionDiffers: true, member: member("T", "Big Anthology", { tags: ["anthology"], rescued: true }),
          work: work(3, "Big Anthology", 7) },
      ],
    }],
  });
  expect(html).toContain('aria-label="Problem with Visible Side Book"');
  expect(html).not.toContain('aria-label="Problem with Saga Omnibus"');
  expect(html).not.toContain('aria-label="Link ');
  expect(html).toContain('aria-label="Remove Saga Omnibus from series"');
  expect(html).toContain('aria-label="Position of Saga Omnibus"');
  expect(html).not.toContain("Use ");
  expect(html).not.toContain("position 7");
  expect(html).toContain('aria-label="Remove Big Anthology from series"');
  expect(html).toContain("box set");
  expect(html).toContain("Other books in this world");
});

test("a visible row tagged anthology is not rescued: it keeps its triangle", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "stories", name: null, read: 1, total: 1, unlisted: [], rows: [
        { kind: "assumed", via: "title", member: member("A", "Shadowed Souls", { group: "stories", tags: ["anthology"] }),
          work: work(5, "Shadowed Souls", null) },
      ],
    }],
  });
  expect(html).toContain('aria-label="Problem with Shadowed Souls"');
});

test("the Pair with list numbers a story by its group position", () => {
  const stray = work(6, "Stray Novella", null);
  const panel = renderPanel({ kind: "unlisted", inList: false }, { work: stray }, [
    member("S", "The Warrior", { group: "stories", position: null, groupPosition: 10.3 }),
  ]);
  expect(panel).toMatch(/<option value="S">10\.3(<!-- -->)? · (<!-- -->)?The Warrior<\/option>/);
});

test("the number column shows a story's group position", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "stories", name: null, read: 0, total: 1, unlisted: [], rows: [
        { kind: "missing", release: null, member: member("S", "The Warrior", { group: "stories", position: null, groupPosition: 10.3 }) },
      ],
    }],
  });
  expect(html).toContain('<td class="py-1 pr-2 text-gray-500 dark:text-gray-400">10.3</td>');
  expect(html).toContain("Short stories &amp; novellas");
});

test("a main row with a differing position shows a Problem button and is numbered by its group position", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 1, total: 1, unlisted: [], rows: [
        { kind: "owned", via: "link", positionDiffers: true, member: member("M", "Main Two", { group: "main", position: 2, groupPosition: 2 }),
          work: work(4, "Main Two", 9) },
      ],
    }],
  });
  expect(html).toContain('aria-label="Problem with Main Two"');
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("Main series");
  expect(html).toContain("1/1");
});

test("the hidden list renders only when something is hidden", () => {
  const groups: GroupedComparison["groups"] = [{
    kind: "main", name: null, read: 0, total: 1, unlisted: [], rows: [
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

test("an owned row shows one title, the user's, linked to its work", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 2, total: 2, unlisted: [], rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("A", "Same Title", { group: "main", position: 1, groupPosition: 1 }),
          work: work(11, "  same title ", 1) },
        { kind: "owned", via: "link", positionDiffers: false, member: member("B", "Small Favor", { group: "main", position: 2, groupPosition: 2 }),
          work: work(12, "Small Favor (Dresden Files, #10)", 2) },
      ],
    }],
  });
  expect(html.match(/href="\/works\/11"/g)).toHaveLength(1);
  expect(html).toContain(">  same title </a>");
  expect(html).not.toContain("· ");
  expect(html).toContain(">Small Favor (Dresden Files, #10)</a>");
  expect(html).not.toContain(">Small Favor<");
});

test("row actions live in the row menu, once each", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 1, total: 2, unlisted: [], rows: [
        { kind: "owned", via: "link", positionDiffers: true, member: member("M", "Main Two", { group: "main", position: 2, groupPosition: 2 }),
          work: work(4, "Main Two", 9) },
        { kind: "missing", release: null, member: member("N", "Main Three", { group: "main", position: 3, groupPosition: 3 }) },
      ],
    }],
  });
  const slices = menuSlices(html);
  expect(slices).toHaveLength(2);
  const labels = ["Position of Main Two", "Set position of Main Two", "Remove Main Two from series", "Add Main Three", "Status for Main Three"];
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
      kind: "main", name: null, read: 1, total: 2, unlisted: [], rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("A", "Owned One", { group: "main", position: 1, groupPosition: 1 }), work: work(21, "Owned One", 1) },
        { kind: "missing", release: null, member: member("B", "Missing Two", { group: "main", position: 2, groupPosition: 2 }) },
      ],
    }],
  });
  expect(html.match(/<a /g)).toHaveLength(1);
  expect(html).toContain('href="/works/21"');
  expect(html).toContain("Missing Two");
  expect(html).toContain("not in library");
  expect(html).not.toContain("— missing");
});

test("a nested contained row has no menu, an owned row in the same group does", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "stories", name: null, read: 2, total: 2, unlisted: [], rows: [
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
      kind: "main", name: null, read: 2, total: 2, unlisted: [], rows: [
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

const workWith = (workId: number, title: string, status: string | null): LibraryWork => ({ ...work(workId, title, null), status });

test("dismissed rows are listed under Show N dismissed, not in the group", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 0, total: 1, unlisted: [], rows: [
        { kind: "missing", release: null, member: member("M1", "Kept Missing", { group: "main", position: 1, groupPosition: 1 }) },
        { kind: "dismissed", release: { id: 1, matchKey: "k", state: "dismissed" }, member: member("D1", "Gone Away", { group: "main", position: 2, groupPosition: 2 }) },
      ],
    }],
  });
  expect(html).toContain("Show 1 dismissed");
  expect(html).toContain('aria-label="Put back Gone Away"');
  expect(html).toContain('value="compare_undismiss"');
  const table = html.match(/<table[\s\S]*<\/table>/)![0];
  expect(table).toContain("Kept Missing");
  expect(table).not.toContain("Gone Away");
});

test("a group whose books are all dismissed has no heading, but they can still be put back", () => {
  const html = render({
    ...base,
    groups: [
      { kind: "main", name: null, read: 0, total: 1, unlisted: [], rows: [
        { kind: "missing", release: null, member: member("M1", "Kept Missing", { group: "main", position: 1, groupPosition: 1 }) },
      ] },
      { kind: "stories", name: null, read: 0, total: 0, unlisted: [], rows: [
        { kind: "dismissed", release: { id: 1, matchKey: "k", state: "dismissed" }, member: member("D1", "Gone Away", { group: "stories", groupPosition: 7.5 }) },
      ] },
    ],
  });
  expect(html.match(/<h3/g)).toHaveLength(1);
  expect(html).toContain("Main series");
  expect(html).not.toContain("0/0");
  expect(html).toContain('aria-label="Put back Gone Away"');
});

test("a hidden entry has Put back", () => {
  const html = render({ ...base, groups: [], hidden: [{ bookId: "9", title: "Translated One", reason: "other edition" }] });
  expect(html).toContain("Show 1 hidden");
  expect(html).toContain('aria-label="Put back Translated One"');
  expect(html).toContain('value="compare_show"');
  expect(html).toContain('name="bookId" value="9"');
});

test("a shown member has Hide again; a normal row does not", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "other", name: null, read: 0, total: 2, unlisted: [], rows: [
        { kind: "missing", release: null, member: member("S1", "Shown One", { shown: true }) },
        { kind: "missing", release: null, member: member("N1", "Normal One", {}) },
      ],
    }],
  });
  expect(html).toContain('aria-label="Hide Shown One again"');
  expect(html).toContain('value="compare_unshow"');
  expect(html).toContain("Normal One");
  expect(html).not.toContain("Hide Normal One again");
});

const coll = work(50, "Tales Collected", null);
const typedStories = { 50: [{ id: 7, title: "Typed Tale", position: 3 }] };
const collectionGroups = (withNested: boolean): GroupedComparison["groups"] => [{
  kind: "stories", name: null, read: 0, total: 4, unlisted: [], rows: [
    { kind: "owned", via: "link", positionDiffers: false, member: member("C", "Tales Collected", { group: "stories", compilation: true }), work: coll },
    ...(withNested ? [
      { kind: "contained", nested: true, member: member("D", "Tale Alpha", { group: "stories" }), collection: coll },
      { kind: "typed", member: member("typed:7", "Typed Tale", { group: "stories", groupPosition: 3 }), collection: coll, story: typedStories[50][0] },
    ] as GroupedComparison["groups"][number]["rows"] : []),
    { kind: "missing", release: null, member: member("E", "Candidate Tale", { group: "stories" }) },
  ],
}];

test("a typed story row shows not in Hardcover's list and a remove action", () => {
  const html = render({ ...base, groups: collectionGroups(true), stories: typedStories });
  expect(html).toContain("Typed Tale");
  expect(html).toContain("not in Hardcover&#x27;s list");
  const slices = menuSlices(html);
  const typed = slices.filter((s) => s.includes('aria-label="Remove Typed Tale from Tales Collected"'));
  expect(typed).toHaveLength(1);
  expect(typed[0]).toContain('name="storyId" value="7"');
  expect(typed[0]).toContain('value="compare_story_remove"');
  expect(slices.some((s) => s.includes('aria-label="Actions for Tale Alpha"'))).toBe(false);
});

const dialogHtml = (compare: GroupedComparison) => {
  const Stub = createRoutesStub([{
    path: "/", Component: () => createElement(ContentsDialog, { work: coll, compare, open: false, onClose: () => {} }),
  }]);
  return renderToStaticMarkup(createElement(Stub));
};

test("the Contents menu item is a button counting ticked Hardcover books and typed stories, not a details toggle", () => {
  const compare = { ...base, groups: collectionGroups(true), stories: typedStories, contents: { 50: ["D"] } };
  const slice = menuSlices(render(compare)).find((s) => s.includes('aria-label="Actions for Tales Collected"'))!;
  expect(slice).toMatch(/<button[^>]*type="button"[^>]*>Contents… \(2\)<\/button>/);
  expect(slice).not.toMatch(/<summary[^>]*>\s*Contents/);
  expect(slice.match(/<details/g)).toHaveLength(1);
  // Positive control: the count moves with the typed stories.
  const none = menuSlices(render({ ...compare, stories: {}, contents: {} })).find((s) => s.includes("Tales Collected"))!;
  expect(none).toContain("Contents… (0)");
});

test("the dialog is titled for its collection and lists a typed story ticked, at its number, with the note", () => {
  const html = dialogHtml({ ...base, groups: collectionGroups(true), stories: typedStories, contents: { 50: ["D"] } });
  expect(html).toContain("What&#x27;s in Tales Collected?");
  expect(html).toMatch(/<dialog/);
  const labels = html.match(/<label[\s\S]*?<\/label>/g)!;
  const typed = labels.find((l) => l.includes("Typed Tale"))!;
  expect(typed).toMatch(/<input type="checkbox"[^>]*checked=""/);
  expect(typed).toContain("not in Hardcover&#x27;s list");
  expect(typed).toContain(">3<");
  expect(html).not.toContain("Remove Typed Tale");
  expect(html).not.toContain('name="storyRemove"');
  // Positive controls: a Hardcover book is listed; the ticked one is checked, the other is not.
  expect(labels.find((l) => l.includes("Tale Alpha"))).toMatch(/checked=""/);
  expect(labels.find((l) => l.includes("Candidate Tale"))).not.toMatch(/checked/);
  expect(html).toContain('name="bookId" value="E"');
  expect(html).not.toContain('value="typed:7"');
  expect(html).toContain('aria-label="New story title"');
  expect(html).toContain('aria-label="New story number"');
  expect(html).toContain(">Add<");
});

test("typed stories sit among the Hardcover items by number then title, unnumbered last", () => {
  const stories = { 50: [
    { id: 1, title: "Zed Unnumbered", position: null }, { id: 2, title: "Mid Tale", position: 2 },
    { id: 3, title: "Alpha Unnumbered", position: null }, { id: 4, title: "Early Tale", position: 1 },
  ] };
  const groups: GroupedComparison["groups"] = [{
    kind: "stories", name: null, read: 0, total: 4, unlisted: [], rows: [
      { kind: "owned", via: "link", positionDiffers: false, member: member("C", "Tales Collected", { group: "stories", compilation: true }), work: coll },
      { kind: "missing", release: null, member: member("H3", "Hc Three", { group: "stories", groupPosition: 3 }) },
      { kind: "missing", release: null, member: member("H15", "Hc One Half", { group: "stories", groupPosition: 1.5 }) },
    ],
  }];
  const html = dialogHtml({ ...base, groups, stories });
  const titles = (html.match(/<label[\s\S]*?<\/label>/g) ?? []).map((l) => ["Early Tale", "Hc One Half", "Mid Tale", "Hc Three", "Alpha Unnumbered", "Zed Unnumbered"].find((t) => l.includes(t)));
  expect(titles).toEqual(["Early Tale", "Hc One Half", "Mid Tale", "Hc Three", "Alpha Unnumbered", "Zed Unnumbered"]);
});

const keepOnlyHtml = (workStatus: string | null, collectionStatus: string | null) => {
  const held = workWith(60, "Held Story", workStatus);
  const box = workWith(61, "Big Box", collectionStatus);
  return render({
    ...base, contents: { 61: ["H"] },
    groups: [{
      kind: "main", name: null, read: 0, total: 2, unlisted: [], rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("H", "Held Story", { group: "main", position: 1, groupPosition: 1 }), work: held },
        { kind: "owned", via: "link", positionDiffers: false, member: member("B", "Big Box", { group: "main", position: 2, groupPosition: 2 }), work: box },
      ],
    }],
  });
};

test("keep only warns when the story is read and the collection is not", () => {
  const warned = keepOnlyHtml("read", "want_to_read");
  expect(warned).toContain("Keep only in Big Box…");
  expect(warned).toContain('value="compare_keep_in_collection"');
  expect(warned).toContain("Remove Held Story as a separate book? It will stay listed under Big Box.");
  expect(warned).toContain("Held Story will show as want to read, like Big Box.");
  expect(warned).not.toContain("show as want_to_read");
  expect(warned).toContain("Also delete its read history, if any");
  expect(warned).toContain('name="confirmHistory"');
  expect(warned).not.toMatch(/confirmHistory[^>]*required/);
  expect(warned).toContain("Keep only in Big Box</button>");
  const calm = keepOnlyHtml("read", "read");
  expect(calm).toContain("Keep only in Big Box…");
  expect(calm).not.toContain("will show as");
  const noHistory = keepOnlyHtml(null, "read");
  expect(noHistory).toContain("Keep only in Big Box…");
  expect(noHistory).not.toContain("confirmHistory");
});

test("a duplicate row's menu opens each copy and sets position or removes it per copy", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 0, total: 1, unlisted: [], rows: [
        { kind: "duplicate", member: member("D", "Twin Book", { group: "main", position: 1, groupPosition: 1 }), works: [workWith(70, "Twin Book", "read"), workWith(71, "Twin Book Deluxe", null)] },
      ],
    }],
  });
  expect(html).toContain("Open Twin Book<");
  expect(html).toContain("Open Twin Book Deluxe<");
  expect(html).toContain('aria-label="Set position of Twin Book"');
  expect(html).toContain('aria-label="Set position of Twin Book Deluxe"');
  expect(html).toContain('aria-label="Remove Twin Book from series"');
  expect(html).toContain('aria-label="Remove Twin Book Deluxe from series"');
  expect(html).toContain("merging comes in the next update");
});

test("a collection with nested rows has a stories toggle; one without does not", () => {
  const withRows = render({ ...base, groups: collectionGroups(true), stories: typedStories });
  expect(withRows).toContain("▾");
  expect(withRows).toContain("2 stories");
  expect(withRows).toContain('aria-expanded="true"');
  expect(withRows).toContain('aria-controls="nested-D nested-typed:7"');
  expect(withRows).toContain('id="nested-D"');
  const without = render({ ...base, groups: collectionGroups(false) });
  expect(without).toContain("Tales Collected");
  expect(without).not.toContain("aria-expanded");
  expect(without).not.toContain("stories</button>");
});

test("folding a collection drops its nested rows and nothing else", () => {
  const other = work(70, "Other Box", null);
  const rows: GroupedComparison["groups"][number]["rows"] = [
    ...collectionGroups(true)[0].rows.slice(0, 3),
    { kind: "owned", via: "link", positionDiffers: false, member: member("O", "Other Box", { group: "stories", compilation: true }), work: other },
    { kind: "contained", nested: true, member: member("P", "Other Tale", { group: "stories" }), collection: other },
  ];
  const titles = (folded: number[]) => foldRows(rows, new Set(folded)).map((r) => r.row.member.title);
  expect(titles([])).toEqual(["Tales Collected", "Tale Alpha", "Typed Tale", "Other Box", "Other Tale"]);
  expect(titles([50])).toEqual(["Tales Collected", "Other Box", "Other Tale"]);
  expect(foldRows(rows, new Set([50]))[0].fold).toMatchObject({ key: 50, count: 2, folded: true });
  expect(foldRows(rows, new Set([50]))[1].fold).toMatchObject({ key: 70, count: 1, folded: false });
});

test("a shown contained row has a menu with Hide again; an ordinary contained row has none", () => {
  const html = render({
    ...base, groups: [{
      kind: "stories", name: null, read: 0, total: 3, unlisted: [], rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("C", "Tales Collected", { group: "stories", compilation: true }), work: coll },
        { kind: "contained", nested: true, member: member("D", "Shown Tale", { group: "stories", shown: true }), collection: coll },
        { kind: "contained", nested: true, member: member("F", "Plain Tale", { group: "stories" }), collection: coll },
      ],
    }],
  });
  const slices = menuSlices(html);
  expect(slices.filter((s) => s.includes('aria-label="Hide Shown Tale again"'))).toHaveLength(1);
  expect(html).toContain("Plain Tale");
  expect(html).not.toContain("Actions for Plain Tale");
  expect(html).not.toContain("Hide Plain Tale again");
});

test("a save redirect with compareError keeps the dialog open with that message; a clean one does not", () => {
  expect(compareErrorFrom("?compareError=This%20series%20is%20not%20matched%20on%20Hardcover.")).toBe("This series is not matched on Hardcover.");
  expect(compareErrorFrom("")).toBeNull();
  expect(compareErrorFrom("?other=1")).toBeNull();
  expect(compareErrorFrom("?compareError=")).toBeNull();
});

type Rows = GroupedComparison["groups"][number]["rows"];
const plainRow = (kind: "owned" | "assumed", group: "stories" | "main", flagged: boolean | null, over: Partial<GroupedMember> = {}) => {
  const wk = { ...work(70, "Plain Book", null), collection: flagged };
  const m = member("P70", "Plain Book", { group, ...over });
  return kind === "owned"
    ? ({ kind, via: "link", positionDiffers: false, member: m, work: wk } as const)
    : ({ kind, via: "title", member: m, work: wk } as const);
};
const renderRows = (rows: Rows, kind: "stories" | "main" = "stories") =>
  render({ ...base, groups: [{ kind, name: null, read: 1, total: rows.length, unlisted: [], rows }] });
const plainMenu = (html: string) => menuSlices(html).find((s) => s.includes('aria-label="Actions for Plain Book"'))!;

test("an unflagged owned story-group book offers Treat as a collection (intent, workId, on=1) and no Contents", () => {
  const slice = plainMenu(renderRows([plainRow("owned", "stories", false)]));
  expect(slice).toContain("Treat as a collection");
  expect(slice).toContain('value="compare_collection"');
  expect(slice).toContain('name="workId" value="70"');
  expect(slice).toContain('name="on" value="1"');
  expect(slice).not.toContain("Contents…");
  expect(slice).not.toContain("Not a collection");
});

test("an assumed unflagged book offers it too; a flagged one offers Not a collection (on=0), Contents and the tag", () => {
  expect(plainMenu(renderRows([plainRow("assumed", "stories", false)]))).toContain("Treat as a collection");
  const html = renderRows([plainRow("owned", "stories", true, { tags: ["collection"] })]);
  const slice = plainMenu(html);
  expect(slice).toContain("Not a collection");
  expect(slice).toContain('name="on" value="0"');
  expect(slice).toContain("Contents… (0)");
  expect(slice).not.toContain("Treat as a collection");
  expect(html).toContain("collection</span>");
});

test("the collection toggle offers Not a collection on a Hardcover-flagged row; the control offers Treat as a collection", () => {
  const hc = plainMenu(renderRows([plainRow("owned", "stories", null, { compilation: true })]));
  expect(hc).toContain("Contents…");
  expect(hc).toContain("Not a collection");
  expect(hc).toContain('name="on" value="0"');
  expect(hc).not.toContain("Treat as a collection");
  const plain = plainMenu(renderRows([plainRow("owned", "stories", null, { compilation: false })]));
  expect(plain).toContain("Treat as a collection");
  expect(plain).toContain('name="on" value="1"');
  expect(plain).not.toContain("Not a collection");
  const forcedOn = plainMenu(renderRows([plainRow("owned", "stories", true, { compilation: false })]));
  expect(forcedOn).toContain("Not a collection");
  const forcedOff = plainMenu(renderRows([plainRow("assumed", "stories", false, { compilation: true })]));
  expect(forcedOff).toContain("Treat as a collection");
  expect(forcedOff).toContain('name="on" value="1"');
  expect(forcedOff).not.toContain("Contents…");
  const main = plainMenu(renderRows([plainRow("owned", "main", false)], "main"));
  expect(main).toContain("Remove Plain Book from series");
  expect(main).not.toContain("Treat as a collection");
  const dup = plainMenu(renderRows([{ kind: "duplicate", member: member("DUP", "Plain Book", { group: "stories" }),
    works: [{ ...work(71, "Plain Book", null), collection: null }, { ...work(72, "Plain Book", null), collection: null }] }]));
  expect(dup).toContain("Open Plain Book");
  expect(dup).not.toContain("Treat as a collection");
});

test("an unlisted book renders inside its group with a triangle and a kind select; owned rows get one too", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 0, total: 1, rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("M", "Listed Book", { group: "main", groupPosition: 1 }),
          work: { ...work(1, "Listed Book", 1), kind: "spinoff" } },
      ],
      unlisted: [{ ...work(9, "Stray Tale", null), kind: "stories" }],
    }],
  });
  expect(html).toContain("Stray Tale");
  expect(html).toContain('aria-label="Problem with Stray Tale"');
  expect(html).not.toContain('aria-label="Problem with Listed Book"');
  expect(html).not.toContain("not in Hardcover&#x27;s list");
  expect(html).toContain('aria-label="Kind of Stray Tale"');
  expect(html).toMatch(/<option value="stories" selected="">Short story or novella<\/option>/);
  expect(html).toContain('aria-label="Kind of Listed Book"');
  expect(html).toMatch(/<option value="spinoff" selected="">Side story<\/option>/);
  expect(html.indexOf("Listed Book")).toBeLessThan(html.indexOf("Stray Tale"));
});

test("the # column shows the user's number for a book they placed, and books Hardcover doesn't list sit in number order", () => {
  const placed = { ...work(6, "Black Science Volume 6", 6), kind: "main" as const };
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 2, total: 4, rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("B4", "Vol. 4", { group: "main", position: 4, groupPosition: 4 }), work: work(4, "Vol. 4", 4) },
        // Hardcover files the linked French edition as #26 in another group; the user set it to main, number 6.
        { kind: "owned", via: "link", positionDiffers: false, member: member("T6", "Tome 6 (French)", { group: "spinoff", groupPosition: 26 }), work: placed },
        { kind: "owned", via: "link", positionDiffers: false, member: member("B9", "Vol. 9", { group: "main", position: 9, groupPosition: 9 }), work: work(9, "Vol. 9", 9) },
      ],
      unlisted: [{ ...work(7, "Black Science Volume 7", 7), kind: "main" }],
    }],
  });
  const cells = [...html.matchAll(/<tr[^>]*>\s*<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
  expect(cells).toEqual(["4", "6", "7", "9"]);
  expect(html.indexOf("Black Science Volume 7")).toBeLessThan(html.indexOf("Vol. 9"));
  expect(html).not.toContain(">26<");
});

const mainTwo = member("M", "Main Two", { group: "main", position: 2, groupPosition: 2, releaseYear: 2011 });
const ownedRow = (positionDiffers: boolean, w = { ...work(4, "Main Two", 9), linkedBookId: "M", isbn: "9780000000001", alsoIn: [{ seriesId: 5, name: "Other Saga", position: 3 }] }): CompareRow =>
  ({ kind: "owned", via: "link", positionDiffers, member: mainTwo, work: w });
const oneGroup = (rows: CompareRow[], unlisted: LibraryWork[] = []): GroupedComparison =>
  ({ ...base, groups: [{ kind: "main", name: null, read: 1, total: 1, unlisted, rows }] });

test("a clean owned row shows no inline diagnostics", () => {
  const html = render(oneGroup([
    { kind: "owned", via: "link", positionDiffers: false, member: mainTwo, work: work(4, "Main Two (Saga, #2)", 2) },
    { kind: "owned", via: "link", positionDiffers: true, member: member("N", "Main Three", { group: "main", position: 3, groupPosition: 3 }), work: work(5, "Main Three Deluxe", 8) },
  ]));
  expect(html).toContain(">Main Two (Saga, #2)</a>");
  expect(html).toContain(">Main Three Deluxe</a>");
  expect(html).not.toContain("→");
  expect(html).not.toContain("matched by");
  expect(html).not.toContain("⚠");
  expect(html).not.toContain("✓ ");
  expect(html).not.toContain("· ");
  expect(html).not.toContain(">Main Three<");
  expect(html).not.toContain(">Main Two<");
});

test("a guessed row has a Problem button and no matched-by text", () => {
  const html = render(oneGroup([{ kind: "assumed", via: "title", member: mainTwo, work: work(4, "Main Two", 2) }]));
  expect(html).toContain('aria-label="Problem with Main Two"');
  expect(html).toContain("▲");
  expect(html).not.toContain("matched by");
});

test("a row with no problem has no Problem button, a flagged row in the same render does", () => {
  const html = render(oneGroup([
    ownedRow(true),
    { kind: "owned", via: "link", positionDiffers: false, member: member("N", "Main Three", { group: "main", position: 3, groupPosition: 3 }), work: work(5, "Main Three", 3) },
  ]));
  expect(html.match(/aria-label="Problem with /g)).toHaveLength(1);
  expect(html).toContain('aria-label="Problem with Main Two"');
});

test("a numbers panel offers Use, Keep, Pair with and Not this book, with both columns", () => {
  const html = renderPanel({ kind: "numbers", yours: 9, theirs: 2 }, { row: ownedRow(true) }, [member("P", "Main Five", { position: 5 })]);
  expect(html).toContain("You have this at #9; Hardcover numbers it #2.");
  expect(html).toContain(">Use #2<");
  expect(html).toContain(">Keep #9<");
  expect(html).toContain(">Not this book<");
  expect(html).toContain('aria-label="Hardcover book that Main Two is"');
  expect(html).toContain(">Pair<");
  expect(html).toContain(">Hardcover<");
  expect(html).toContain(">Your library<");
  expect(html).toContain("9780000000001");
  expect(html).toContain("your link");
  expect(html).toContain("Other Saga");
  expect(html).toContain("2011");
  expect(html).toContain('name="intent" value="compare_position"');
  expect(html).toContain('name="intent" value="compare_keep_position"');
  expect(html).toContain('name="intent" value="compare_reject"');
  expect(html).toContain('name="bookId" value="M"');
  expect(html).not.toContain("Yes, same book");
  expect(html).not.toContain('href="https://');
  expect(html.match(/href="\/works\/4"/g)).toHaveLength(1);
});

test("a guessed row's panel offers Yes, same book, and says how it was paired", () => {
  const row: CompareRow = { kind: "assumed", via: "isbn", member: mainTwo, work: work(4, "Main Two", 2) };
  const html = renderPanel({ kind: "guessed", via: "isbn" }, { row });
  expect(html).toContain("Paired by ISBN only, not confirmed.");
  expect(html).toContain(">Yes, same book<");
  expect(html).toContain('name="intent" value="compare_link"');
  expect(html).toContain(">Not this book<");
  expect(html).toContain("ISBN (a guess)");
  expect(html).not.toContain(">Use #");
  expect(html).not.toContain(">Keep #");
});

test("a duplicate row's panel has one column and one Not this book per work", () => {
  const row: CompareRow = { kind: "duplicate", member: mainTwo, works: [work(4, "Main Two", 2), work(5, "Main Two Again", 2)] };
  const html = renderPanel({ kind: "duplicate" }, { row }, [member("P", "Main Five", { position: 5 })]);
  expect(html).toContain(">Your book A<");
  expect(html).toContain(">Your book B<");
  expect(html.match(/>Not this book</g)).toHaveLength(2);
  expect(html.match(/>Pair</g)).toHaveLength(2);
});

test("a duplicate row's panel offers a merge for each copy beside the first, naming the books as the panel does", () => {
  const copies = [work(4, "Main Two", 2), work(5, "Main Two Again", 2), work(6, "Main Two Once More", 2)];
  const snap = (w: LibraryWork): WorkSnapshot => ({
    id: w.workId, title: w.title, mediaType: "book", firstPublicationYear: null, authors: [`Author ${w.workId}`], isbns: [], editionCount: 0,
    entry: null, eventCount: 0, lastReadAt: null, series: [], links: [],
  });
  const outcome = { entry: null, eventCount: 0, series: [], authors: ["Author 4", "Author 5", "Author 6"], isbns: [], links: [] };
  const preview = (a: LibraryWork, b: LibraryWork): MergePreview =>
    ({ current: snap(a), other: snap(b), defaultKeepId: a.workId, outcomes: { [a.workId]: outcome, [b.workId]: outcome } });
  const row: CompareRow = { kind: "duplicate", member: mainTwo, works: copies };
  const elsewhere = preview(work(8, "Another Pair", 3), work(9, "Another Pair Again", 3));
  const Stub = createRoutesStub([{ path: "/", Component: () => createElement(ProblemPanel, {
    problem: { kind: "duplicate" }, row, compare: { ...base, groups: [] }, pairable: [],
    merges: [preview(copies[0], copies[1]), preview(copies[0], copies[2]), elsewhere],
  }) }]);
  const html = renderToStaticMarkup(createElement(Stub));
  expect([...html.matchAll(/<summary[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(["Merge A and B…", "Merge A and C…"]);
  expect(html).toContain('aria-label="Book A"');
  expect(html).toContain('aria-label="Book C"');
  expect(html).toContain("(from book B)");
  expect(html).not.toMatch(/Keep this book|from this book/);
  expect(html).not.toContain("Another Pair");
  // Two previews can be open at once, so their choices must not share a name.
  expect(new Set([...html.matchAll(/type="radio" name="([^"]*)"/g)].map((m) => m[1])).size).toBe(2);
});

test("an unlisted book is in the main list with a triangle, and its panel has It's fine", () => {
  const html = render(oneGroup([ownedRow(false)], [work(7, "Stray Book", 4)]));
  expect(html).toContain('aria-label="Problem with Stray Book"');
  expect(html).toContain('aria-label="Actions for Stray Book"');
  expect(html).toContain('href="/works/7"');
  const panel = renderPanel({ kind: "unlisted", inList: false }, { work: work(7, "Stray Book", 4) }, [member("P", "Main Five", { position: 5 })]);
  expect(panel).toContain("This book is in your series but not in Hardcover&#x27;s list for it.");
  expect(panel).toContain(">It&#x27;s fine, keep it<");
  expect(panel).toContain(">Remove from this series<");
  expect(panel).toContain(">Pair<");
  expect(panel).toContain('name="intent" value="remove_work"');
  expect(panel).toContain('name="intent" value="compare_unlisted_ok"');
});

test("the menu on a numbers row no longer offers Use, and a guessed row's no longer offers Link", () => {
  const html = render(oneGroup([ownedRow(true), { kind: "assumed", via: "title", member: member("N", "Main Three", { group: "main", position: 3, groupPosition: 3 }), work: work(5, "Main Three", 3) }]));
  const slices = menuSlices(html);
  expect(slices).toHaveLength(2);
  expect(slices[0]).toContain('aria-label="Remove Main Two from series"');
  expect(slices[1]).toContain('aria-label="Remove Main Three from series"');
  expect(html).not.toContain('aria-label="Use ');
  expect(html).not.toContain('aria-label="Link ');
});

test("the two unpaired-book sections are gone", () => {
  const html = render({ ...oneGroup([ownedRow(false)]), extras: [work(8, "Extra Book", null)], inList: [work(9, "Listed Book", null)] });
  expect(html).toContain(">Main Two</a>");
  expect(html).not.toContain("Not in Hardcover&#x27;s list");
  expect(html).not.toContain("not a numbered entry");
});

test("a rescued row gets no Problem button", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "other", name: null, read: 1, total: 1, unlisted: [], rows: [
        { kind: "assumed", via: "isbn", member: member("B", "Saga Omnibus", { tags: ["box set"], rescued: true }), work: work(2, "Saga Omnibus", null) },
        { kind: "assumed", via: "title", member: member("V", "Visible Side Book", {}), work: work(1, "Visible Side Book", null) },
      ],
    }],
  });
  expect(html).toContain('aria-label="Problem with Visible Side Book"');
  expect(html).not.toContain('aria-label="Problem with Saga Omnibus"');
});

test("an open panel is one row spanning every column, and only the opened row's panel renders", () => {
  const two: CompareRow = { kind: "owned", via: "link", positionDiffers: true, member: member("N", "Main Three", { group: "main", position: 3, groupPosition: 3 }), work: work(5, "Main Three", 8) };
  const compare = oneGroup([ownedRow(true), two], [work(7, "Stray Book", 4)]);
  const closed = render(compare);
  expect(closed).not.toContain('id="panel-');
  const open = render(compare, "row:M");
  const headers = open.match(/<th /g)!.length;
  expect(headers).toBeGreaterThan(0);
  expect(open.match(/<tr id="panel-/g)).toHaveLength(1);
  expect(open).toContain('<tr id="panel-row:M"><td colSpan="' + headers + '"');
  expect(open).toContain("You have this at #9; Hardcover numbers it #2.");
  expect(open).toContain('aria-expanded="true"');
  expect(open.match(/aria-expanded="false"/g)).toHaveLength(2);
  expect(open.match(/aria-controls="panel-row:M"/g)).toHaveLength(1);
  const unlisted = render(compare, "unlisted:7");
  expect(unlisted.match(/<tr id="panel-/g)).toHaveLength(1);
  expect(unlisted).toContain("not in Hardcover&#x27;s list for it");
});

test("a stale open key that is not flagged opens nothing", () => {
  const html = render(oneGroup([ownedRow(false)]), "row:M");
  expect(html).not.toContain('id="panel-');
  expect(html).toContain(">Main Two</a>");
});

test("the unlisted row's menu offers Pair with, so a book marked fine can still be paired", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 0, total: 1, unlisted: [work(9, "Stray Book", 4)], rows: [
        { kind: "missing", release: null, member: member("N", "Main Five", { group: "main", position: 5, groupPosition: 5 }) },
      ],
    }],
  });
  const slice = menuSlices(html).find((s) => s.includes('aria-label="Actions for Stray Book"'))!;
  expect(slice).toContain('value="compare_pair"');
  expect(slice).toContain('aria-label="Pair Stray Book"');
});

test("Not this book is in the menu of owned and assumed rows, not rescued or missing ones", () => {
  const html = render({
    ...base,
    groups: [{
      kind: "main", name: null, read: 1, total: 4, unlisted: [], rows: [
        { kind: "owned", via: "link", positionDiffers: false, member: member("O", "Owned One", { group: "main", position: 1, groupPosition: 1 }), work: work(1, "Owned One", 1) },
        { kind: "assumed", via: "title", member: member("A", "Assumed Two", { group: "main", position: 2, groupPosition: 2 }), work: work(2, "Assumed Two", 2) },
        { kind: "assumed", via: "isbn", member: member("R", "Rescued Box", { tags: ["box set"], rescued: true }), work: work(3, "Rescued Box", null) },
        { kind: "missing", release: null, member: member("M", "Missing Four", { group: "main", position: 4, groupPosition: 4 }) },
      ],
    }],
  });
  const slices = menuSlices(html);
  const of = (t: string) => slices.find((s) => s.includes(`aria-label="Actions for ${t}"`))!;
  for (const [t, id, w] of [["Owned One", "O", 1], ["Assumed Two", "A", 2]] as const) {
    expect(of(t)).toContain('value="compare_reject"');
    expect(of(t)).toContain(`name="bookId" value="${id}"`);
    expect(of(t)).toContain(`name="workId" value="${w}"`);
    expect(of(t)).toContain("Not this book");
  }
  expect(of("Rescued Box")).toBeDefined();
  expect(of("Rescued Box")).not.toContain("compare_reject");
  expect(of("Missing Four")).toBeDefined();
  expect(of("Missing Four")).not.toContain("compare_reject");
});

test("the Contents dialog opens the main series when the collection sits there, and leaves it folded otherwise", () => {
  const main = (rows: GroupedComparison["groups"][number]["rows"]): GroupedComparison["groups"][number] =>
    ({ kind: "main", name: null, read: 0, total: 1, unlisted: [], rows });
  const vol: CompareRow = { kind: "missing", release: null, member: member("V1", "Volume 1", { group: "main", groupPosition: 1 }) };
  const inMain = dialogHtml({ ...base, groups: [main([...collectionGroups(false)[0].rows, vol])] });
  expect(inMain).toMatch(/<details[^>]*open=""[^>]*><summary[^>]*>Main series/);
  const outside = dialogHtml({ ...base, groups: [main([vol]), ...collectionGroups(false)] });
  expect(outside).toMatch(/<details><summary[^>]*>Main series/);
});

test("a row you own goes by your title; one you don't keeps Hardcover's", () => {
  const html = render({ ...base, groups: [{ kind: "main", name: null, read: 1, total: 2, unlisted: [], rows: [
    { kind: "owned", via: "link", positionDiffers: false, member: member("A", "Morning Glories, Vol. 5: Tests", { group: "main" }), work: work(9, "Morning Glories Volume 5", 5) },
    { kind: "missing", release: null, member: member("B", "Morning Glories, Vol. 6", { group: "main" }) },
  ] }] });
  expect(html).toContain(">Morning Glories Volume 5</a>");
  expect(html).toContain('aria-label="Actions for Morning Glories Volume 5"');
  expect(html).not.toContain("Vol. 5: Tests");
  expect(html).toContain("Morning Glories, Vol. 6");
});
