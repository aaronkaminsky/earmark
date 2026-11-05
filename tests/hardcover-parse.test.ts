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
