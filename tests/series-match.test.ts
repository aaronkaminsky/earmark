import { expect, test } from "vitest";
import { chooseSeries, parseHardcoverSeriesRef, seriesSimilarity } from "../app/lib/series-match";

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
