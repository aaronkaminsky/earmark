import { expect, test } from "vitest";
import { matchKey } from "../app/lib/normalize";
import { compareSeries, inListLink, type LibraryWork, type ReleaseRef } from "../app/lib/series-compare";
import type { SeriesMember } from "../app/providers/types";

const m = (pos: number | null, title: string, id = `B${pos ?? title}`): SeriesMember =>
  ({ externalId: id, title, authors: ["Ann Author"], position: pos, releaseDate: null, releaseYear: 2000 });
let nextId = 1;
const w = (title: string, o: Partial<LibraryWork> = {}): LibraryWork =>
  ({ workId: nextId++, title, author: "Ann Author", position: null, status: "read", linkedBookId: null, isbnBookId: null, inHardcoverList: false, collection: false, kind: null, ...o });
const shape = (c: ReturnType<typeof compareSeries>) =>
  c.rows.map((r) => [r.member.title, r.kind, "via" in r ? r.via : null]);
const rel = (title: string, state: ReleaseRef["state"], id: number): ReleaseRef =>
  ({ id, matchKey: matchKey(title, "Ann Author"), state });

test("owned via link, with positionDiffers only when the positions differ", () => {
  const c = compareSeries([m(1, "One"), m(2, "Two")],
    [w("One", { linkedBookId: "B1", position: 1 }), w("Two", { linkedBookId: "B2", position: 3 })], []);
  expect(c.rows).toMatchObject([{ kind: "owned", positionDiffers: false }, { kind: "owned", positionDiffers: true }]);
});

test("assumed via isbn, title, stripped title and position; a positive control stays missing", () => {
  const c = compareSeries([m(1, "One"), m(2, "Two"), m(3, "Three"), m(4, "Four"), m(5, "Five")], [
    w("Anything", { isbnBookId: "B1" }), w("Two"), w("Three (Deluxe)"), w("Volume Four", { position: 4 }),
  ], []);
  expect(shape(c)).toEqual([
    ["One", "assumed", "isbn"], ["Two", "assumed", "title"], ["Three", "assumed", "title"],
    ["Four", "assumed", "position"], ["Five", "missing", null],
  ]);
});

test("a work with an identity never pairs by position, so it cannot hide a missing book", () => {
  const c = compareSeries([m(4, "Four"), m(5, "Five")], [w("Book Four", { linkedBookId: "B4", position: 5 })], []);
  expect(shape(c)).toEqual([["Four", "owned", "link"], ["Five", "missing", null]]);
});

test("a link beats an ISBN that points at another member", () => {
  const c = compareSeries([m(1, "One"), m(2, "Two")], [w("X", { linkedBookId: "B2", isbnBookId: "B1" })], []);
  expect(shape(c)).toEqual([["One", "missing", null], ["Two", "owned", "link"]]);
});

test("two works on one member are a duplicate, by any mix of routes", () => {
  const c = compareSeries([m(1, "One"), m(2, "Two")],
    [w("One", { linkedBookId: "B1" }), w("One Omnibus", { isbnBookId: "B1" }), w("Two")], []);
  expect(c.rows[0]).toMatchObject({ kind: "duplicate" });
  expect(c.rows[0].kind === "duplicate" && c.rows[0].works.map((x) => x.title)).toEqual(["One", "One Omnibus"]);
  expect(c.rows[1]).toMatchObject({ kind: "assumed", via: "title" });
});

test("missing carries a pending release; dismissed is its own kind; an added release is not a pending one", () => {
  const c = compareSeries([m(1, "One"), m(2, "Two"), m(3, "Three"), m(4, "Four")], [],
    [rel("One", "new", 10), rel("Two", "dismissed", 11), rel("Three", "added", 12)]);
  expect(c.rows).toMatchObject([
    { kind: "missing", release: { id: 10 } }, { kind: "dismissed", release: { id: 11 } },
    { kind: "missing", release: null }, { kind: "missing", release: null },
  ]);
});

test("extras are the unclaimed works, ordered by position then title, unpositioned last", () => {
  const c = compareSeries([m(1, "One")],
    [w("Zed Omnibus", { position: 9 }), w("One"), w("Gamma Extra"), w("Beta Extra", { position: 2 }), w("Alpha Extra")], []);
  expect(c.extras.map((x) => x.title)).toEqual(["Beta Extra", "Zed Omnibus", "Alpha Extra", "Gamma Extra"]);
  expect(shape(c)).toEqual([["One", "assumed", "title"]]);
});

test("a work pairs once: the first member in canonical order wins a shared title", () => {
  const c = compareSeries([m(2, "Same Title", "B2"), m(1, "Same Title", "B1")], [w("Same Title")], []);
  expect(c.rows.map((r) => [r.member.externalId, r.kind])).toEqual([["B1", "assumed"], ["B2", "missing"]]);
});

test("rows follow canonical order whatever the input order, unpositioned last", () => {
  const c = compareSeries([m(3, "Three"), m(null, "Loose"), m(1, "One"), m(2, "Two")], [], []);
  expect(c.rows.map((r) => r.member.title)).toEqual(["One", "Two", "Three", "Loose"]);
});

test("a non-member identity never claims a member by position; an unlinked work still does", () => {
  const c = compareSeries([m(5, "Five"), m(6, "Six"), m(7, "Seven")], [
    w("Other Book", { linkedBookId: "BX", position: 5 }),
    w("Six Book", { position: 6 }),
    w("Seven Book", { isbnBookId: "BY", position: 7 }),
  ], []);
  expect(shape(c)).toEqual([["Five", "missing", null], ["Six", "assumed", "position"], ["Seven", "missing", null]]);
  expect(c.extras.map((x) => x.title)).toEqual(["Other Book", "Seven Book"]);
});

test("an unclaimed work in Hardcover's list goes to inList, not extras; one not in the list stays an extra", () => {
  const c = compareSeries([m(1, "One")], [
    w("One"), w("One and Two Omnibus", { inHardcoverList: true, isbnBookId: "BX" }), w("Stray Book"),
  ], []);
  expect(c.inList.map((x) => x.title)).toEqual(["One and Two Omnibus"]);
  expect(c.extras.map((x) => x.title)).toEqual(["Stray Book"]);
  expect(shape(c)).toEqual([["One", "assumed", "title"]]);
});

test("fallback members pair by identity, and lose a title match to a visible member", () => {
  // "A Tales" sorts before "Tales" and shares its title key: only the visible member may take the title match.
  const hidden = [m(null, "A Tales", "HX"), m(null, "Box", "HBOX")];
  const c = compareSeries([m(null, "Tales", "VT")], [w("Tales"), w("My Box", { linkedBookId: "HBOX" })], [], hidden);
  expect(shape(c)).toEqual([["Tales", "assumed", "title"], ["A Tales", "missing", null], ["Box", "owned", "link"]]);
  // Positive control: with no visible member of that title, the fallback one takes it.
  expect(shape(compareSeries([], [w("Tales")], [], hidden))).toEqual([["A Tales", "assumed", "title"], ["Box", "missing", null]]);
});

test("a work linked to a hidden edition pairs with the visible row of its title first; the hidden one is not claimed", () => {
  // Dragaera: "Taltos" is linked to the hidden compilation The Book of Taltos.
  const hidden = [m(null, "The Book of Taltos", "HBOOK")];
  const c = compareSeries([m(4, "Taltos", "V4")], [w("Taltos", { linkedBookId: "HBOOK" })], [], hidden);
  expect(shape(c)).toEqual([["Taltos", "assumed", "title"], ["The Book of Taltos", "missing", null]]);
  // An ISBN pointing at the hidden edition loses the same way.
  const byIsbn = compareSeries([m(4, "Taltos", "V4")], [w("Taltos", { isbnBookId: "HBOOK" })], [], hidden);
  expect(shape(byIsbn)).toEqual([["Taltos", "assumed", "title"], ["The Book of Taltos", "missing", null]]);
  // Positive control: with a title matching nothing visible, the link still rescues the hidden member.
  const rescued = compareSeries([m(4, "Taltos", "V4")], [w("My Omnibus", { linkedBookId: "HBOOK" })], [], hidden);
  expect(shape(rescued)).toEqual([["Taltos", "missing", null], ["The Book of Taltos", "owned", "link"]]);
});

test("a fallback member never pairs by number", () => {
  const hiddenStory = { ...m(null, "Hidden Story", "HS"), group: "stories", groupPosition: 2.5 };
  const c = compareSeries([m(1, "One")], [w("Something", { position: 2.5 })], [], [hiddenStory]);
  expect(shape(c)).toEqual([["One", "missing", null], ["Hidden Story", "missing", null]]);
  // Positive control: the same member, visible, pairs by its number.
  expect(shape(compareSeries([m(1, "One"), hiddenStory], [w("Something", { position: 2.5 })], [])))
    .toEqual([["One", "missing", null], ["Hidden Story", "assumed", "position"]]);
});

test("inListLink prefers a visible member's link, then a fallback member's, then the first", () => {
  const visible = new Set(["V"]);
  const fallback = new Set(["H"]);
  expect(inListLink(["H", "V"], visible, fallback)).toBe("V");
  expect(inListLink(["X", "H"], visible, fallback)).toBe("H");
  expect(inListLink(["X", "Y"], visible, fallback)).toBe("X");
  expect(inListLink([], visible, fallback)).toBeNull();
});

test("a story pairs by its in-between number; other unpositioned members do not", () => {
  const story = { ...m(null, "Interlude", "BS"), group: "stories", groupPosition: 2.5 };
  const spin = { ...m(null, "Side", "BO"), group: "spinoff", groupPosition: 3 };
  const c = compareSeries([m(1, "One"), story, spin], [w("Novella", { position: 2.5 }), w("Other", { position: 3 })], []);
  expect(shape(c)).toEqual([["One", "missing", null], ["Interlude", "assumed", "position"], ["Side", "missing", null]]);
  expect(c.rows[1].member.position).toBeNull();
  expect(c.extras.map((x) => x.title)).toEqual(["Other"]);
  // Positive control: at another number the story does not pair.
  expect(shape(compareSeries([story], [w("Novella", { position: 7 })], []))).toEqual([["Interlude", "missing", null]]);
});

test("a rejected entry is never paired by ISBN, title, number or as a fallback, and the work stays free", () => {
  const work = w("One", { isbnBookId: "B1", position: 1, rejected: ["B1"] });
  const c = compareSeries([m(1, "One")], [work], []);
  expect(shape(c)).toEqual([["One", "missing", null]]);
  expect(c.extras).toEqual([work]);
  const byLink = compareSeries([m(1, "One")], [w("One", { linkedBookId: "B1", rejected: ["B1"] })], []);
  expect(shape(byLink)).toEqual([["One", "missing", null]]);
  const byNumber = compareSeries([m(1, "Uno")], [w("Other", { position: 1, rejected: ["B1"] })], []);
  expect(shape(byNumber)).toEqual([["Uno", "missing", null]]);
  const asFallback = compareSeries([], [w("Hid", { linkedBookId: "H1", rejected: ["H1"] })], [], [m(null, "Hid", "H1")]);
  expect(shape(asFallback)).toEqual([["Hid", "missing", null]]);
});

test("a work that rejected one entry still pairs with another by title", () => {
  const c = compareSeries([m(1, "Alpha"), m(2, "Beta")], [w("Beta", { rejected: ["B1"] })], []);
  expect(shape(c)).toEqual([["Alpha", "missing", null], ["Beta", "assumed", "title"]]);
});
