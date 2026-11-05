import { expect, test } from "vitest";
import {
  canonicalMembers, chooseSeries, parseHardcoverSeriesRef, seriesSimilarity, type RawSeriesEntry,
} from "../app/lib/series-match";

let nextId = 1;
const e = (position: number | null, title: string, usersCount: number, compilation = false): RawSeriesEntry => ({
  position,
  book: { id: nextId++, title, releaseYear: 2020, releaseDate: null, compilation, usersCount, authors: ["A"], memberships: [] },
});

test("the most-read book wins each position, so translations drop out", () => {
  const out = canonicalMembers([
    e(1, "Morderców tropimy w czwartki", 2), e(1, "The Thursday Murder Club", 3384), e(1, "TMC (Vietnamese)", 1),
    e(2, "The Man Who Died Twice", 1437), e(2, "Le Jeudi suivant", 0),
  ]);
  expect(out.map((m) => [m.position, m.title])).toEqual([[1, "The Thursday Murder Club"], [2, "The Man Who Died Twice"]]);
});

test("a compilation never wins, even with the most readers", () => {
  const out = canonicalMembers([e(1, "Books 1-3 Box Set", 9000, true), e(1, "Book One", 50)]);
  expect(out.map((m) => m.title)).toEqual(["Book One"]);
});

test("fractional positions need 100 readers; whole numbers need none", () => {
  const out = canonicalMembers([
    e(1, "Whole With Three Readers", 3), e(1.5, "Novella At 100", 100), e(2.5, "Novella At 99", 99),
  ]);
  expect(out.map((m) => m.title)).toEqual(["Whole With Three Readers", "Novella At 100"]);
});

test("at a fractional position the most-read book is chosen before the minimum applies", () => {
  const out = canonicalMembers([e(0.5, "Chasm City part 1", 3), e(0.5, "Chasm City", 631)]);
  expect(out.map((m) => m.title)).toEqual(["Chasm City"]);
});

test("a series with no positions at all keeps every non-compilation book, unpositioned", () => {
  const out = canonicalMembers([e(null, "Jhereg", 104), e(null, "Yendi", 90), e(null, "Omnibus", 500, true)]);
  expect(out.map((m) => [m.position, m.title])).toEqual([[null, "Jhereg"], [null, "Yendi"]]);
});

test("in a series with positions, an unpositioned entry is dropped even with many readers", () => {
  const out = canonicalMembers([e(1, "One", 10), e(2, "Two", 10), e(null, "Stray", 9999)]);
  expect(out.map((m) => m.title)).toEqual(["One", "Two"]);
});

test("members come back in position order whatever the input order", () => {
  const out = canonicalMembers([e(3, "Three", 10), e(1, "One", 10), e(2, "Two", 10)]);
  expect(out.map((m) => m.position)).toEqual([1, 2, 3]);
});

test("unpositioned members come back alphabetically whatever the input order", () => {
  const out = canonicalMembers([e(null, "Yendi", 90), e(null, "Jhereg", 104)]);
  expect(out.map((m) => m.title)).toEqual(["Jhereg", "Yendi"]);
});

test("members carry the source's id, authors and dates", () => {
  const [m] = canonicalMembers([{
    position: 4, book: { id: 77, title: "T", releaseYear: 2027, releaseDate: "2027-05-04", compilation: false, usersCount: 5, authors: ["X"], memberships: [] },
  }]);
  expect(m).toEqual({ externalId: "77", title: "T", authors: ["X"], position: 4, releaseDate: "2027-05-04", releaseYear: 2027 });
});

const v = (name: string, votes = 1) => ({ externalId: name, name, slug: name.toLowerCase(), votes });

test("chooseSeries: the main series beats a spin-off that shares an ISBN, even outvoted", () => {
  expect(chooseSeries("The Dresden Files", [v("The Dresden Files Graphic Novels", 3), v("The Dresden Files", 2)])?.name)
    .toBe("The Dresden Files");
});

test("chooseSeries: an umbrella series with no shared words never wins", () => {
  expect(chooseSeries("The Age of Madness", [v("First Law World", 4), v("The Age of Madness", 1)])?.name).toBe("The Age of Madness");
  expect(chooseSeries("Runaways", [
    v("Marvel's Mightiest Heroes Graphic Novel Collection", 3), v("Runaways (2003-2009) (Collected Editions)", 1),
  ])?.name).toBe("Runaways (2003-2009) (Collected Editions)");
});

test("chooseSeries: an alias with no overlap is null, and so is no votes", () => {
  expect(chooseSeries("Bioforms", [v("Dogs of War", 2)])).toBeNull();
  expect(chooseSeries("Anything", [])).toBeNull();
});

test("chooseSeries: stopwords and short words are ignored", () => {
  expect(chooseSeries("A Thursday Murder Club mystery", [v("Thursday Murder Club")])?.name).toBe("Thursday Murder Club");
  expect(chooseSeries("The Silo trilogy", [v("Silo")])?.name).toBe("Silo");
});

test("seriesSimilarity: a trailing stopword does not lower the overlap", () => {
  expect(seriesSimilarity("The Silo trilogy", "Silo")).toBe(1);
  expect(seriesSimilarity("A Thursday Murder Club mystery", "Thursday Murder Club")).toBe(1);
});

test("chooseSeries: a stopword-only overlap does not outrank a real word overlap", () => {
  expect(chooseSeries("The Murderbot Diaries", [v("The Diaries", 5), v("Murderbot Series", 1)])?.name)
    .toBe("Murderbot Series");
});

test.each([
  ["1525", { id: 1525 }],
  [" 1525 ", { id: 1525 }],
  ["https://hardcover.app/series/thursday-murder-club", { slug: "thursday-murder-club" }],
  ["https://www.hardcover.app/series/thursday-murder-club/", { slug: "thursday-murder-club" }],
  ["https://hardcover.app/series/thursday-murder-club?tab=books#x", { slug: "thursday-murder-club" }],
  ["hardcover.app/series/silo", { slug: "silo" }],
  ["thursday-murder-club", { slug: "thursday-murder-club" }],
])("parseHardcoverSeriesRef(%j)", (input, expected) => {
  expect(parseHardcoverSeriesRef(input)).toEqual(expected);
});

test.each(["", "0", "-5", "99999999999999999999", "https://example.com/series/silo", "https://hardcover.app/books/silo", "Two Words"])(
  "parseHardcoverSeriesRef rejects %j", (input) => {
    expect(parseHardcoverSeriesRef(input)).toBeNull();
  },
);
