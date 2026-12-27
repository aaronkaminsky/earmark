import { expect, test } from "vitest";
import { titleDiff } from "../app/lib/title-diff";

/** The title with the parts that stand out in brackets. */
const marked = (title: string, ...others: string[]) =>
  titleDiff(title, others).map((p) => (p.differs ? `[${p.text}]` : p.text)).join("");

test.each([
  ["Harbor Lights: Volume 1", "Harbor Lights: Volume 2", "Harbor Lights: Volume [1]"],
  ["Night Ferry: The Long Crossing 4", "Night Ferry", "Night Ferry: [The Long Crossing 4]"],
  ["Salt Roads", "Salt Years", "Salt [Roads]"],
  ["Fog 1", "Fog 2", "Fog [1]"],
  ["Fog 1.5", "Fog 1", "Fog 1.[5]"],
  ["Night Ferry Night", "Night Ferry", "Night Ferry [Night]"],
])("%s beside %s", (title, other, expected) => {
  expect(marked(title, other)).toBe(expected);
});

test.each([
  ["Night Ferry", "Night Ferry: Volume 2"],
  ["The Night Ferry", "the night ferry."],
  ["Fog & Salt", "Fog and Salt"],
  ["Harbor-Lights", "Harbor Lights"],
  ["The Pilot's Café", "The Pilots Cafe"],
])("nothing stands out in %s beside %s", (title, other) => {
  expect(titleDiff(title, [other])).toEqual([{ text: title, differs: false }]);
});

test("titles that aren't alike are left plain, small words not counting as alike", () => {
  expect(marked("The Fog", "The Harbor")).toBe("The Fog");
  expect(marked("Harbor Lights", "Night Ferry")).toBe("Harbor Lights");
  expect(marked("The Long Harbor Road", "Night Ferry Harbor Crossing")).toBe("The Long Harbor Road");
  expect(marked("A", "Harbor")).toBe("A");
  expect(marked("Harbor Lights")).toBe("Harbor Lights");
});

test("in a group, a word stands out when any other title lacks it", () => {
  expect(marked("Fog Bank 1", "Fog Bank 1", "Fog Bank 2")).toBe("Fog Bank [1]");
});
