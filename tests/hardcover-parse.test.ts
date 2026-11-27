import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parseSeriesEntries } from "../app/providers/hardcover.server";

test("parseSeriesEntries maps a captured Dragaera response, with other memberships and no self-membership", () => {
  const data = JSON.parse(readFileSync("tests/fixtures/hardcover/series-9980.json", "utf8"));
  const entries = parseSeriesEntries("9980", data)!;
  expect(entries).toHaveLength(41);
  const jhereg = entries.find((e) => e.book.title === "Jhereg")!;
  expect(jhereg.position).toBeNull();
  expect(jhereg.book.authors).toEqual(["Steven Brust"]);
  expect(jhereg.book.memberships).toEqual([{ seriesId: "2988", name: "Vlad Taltos", position: 1 }]);
  const paths = entries.find((e) => e.book.title === "The Paths of the Dead")!;
  expect(paths.book.memberships.map((m) => m.name).sort()).toEqual(["The Khaavren Romances", "The Viscount of Adrilankha"]);
  // Positive control for the self-exclusion: no entry lists Dragaera (9980) among its memberships.
  expect(entries.some((e) => e.book.memberships.some((m) => m.seriesId === "9980"))).toBe(false);
  expect(entries.some((e) => e.book.memberships.length > 0)).toBe(true);
});

test("parseSeriesEntries returns null for a missing series", () => {
  expect(parseSeriesEntries("1", { series_by_pk: null })).toBeNull();
});

const oneBook = (book: Record<string, unknown>) => ({ series_by_pk: { id: 1, book_series: [{ position: 1, book: {
  id: 7, title: "Covered", release_year: 2001, release_date: null, compilation: false, users_count: 3,
  contributions: [], book_series: [], ...book,
} }] } });

test("parseSeriesEntries maps a book's image to coverUrl", () => {
  const [e] = parseSeriesEntries("1", oneBook({ image: { url: "https://assets.hardcover.app/x.jpg" } }))!;
  expect(e.book.coverUrl).toBe("https://assets.hardcover.app/x.jpg");
});

test("an entry without an image has a null cover", () => {
  expect(parseSeriesEntries("1", oneBook({}))![0].book.coverUrl).toBeNull();
  expect(parseSeriesEntries("1", oneBook({ image: null }))![0].book.coverUrl).toBeNull();
});
