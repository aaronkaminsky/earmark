import { expect, test } from "vitest";
import { cleanIsbn, matchKey, normalizeCreatorName, parseSjplSeries, parseSjplTitle } from "../app/lib/normalize";

test("parseSjplTitle strips responsibility statement", () => {
  expect(parseSjplTitle("The incrementalists / Steven Brust and Skyler White.")).toBe("The incrementalists");
  expect(parseSjplTitle("Dune.")).toBe("Dune");
  expect(parseSjplTitle("1/2 a king / X.")).toBe("1/2 a king");
});

test("normalizeCreatorName flips comma form and strips dates", () => {
  expect(normalizeCreatorName("Brust, Steven, 1955-")).toBe("Steven Brust");
  expect(normalizeCreatorName("White, Skyler.")).toBe("Skyler White");
  expect(normalizeCreatorName("Le Guin, Ursula K., 1929-2018.")).toBe("Ursula K. Le Guin");
});

test("cleanIsbn validates and strips", () => {
  expect(cleanIsbn("9780765334220.")).toBe("9780765334220");
  expect(cleanIsbn("0765334224 (hbk.)")).toBe("0765334224");
  expect(cleanIsbn("123")).toBeNull();
});

test("matchKey is case/article/punctuation insensitive", () => {
  expect(matchKey("The Incrementalists", "Steven Brust")).toBe(matchKey("incrementalists!", "steven brust"));
  expect(matchKey("Dune")).not.toBe(matchKey("Dune Messiah"));
});

test("parseSjplSeries extracts name and position", () => {
  expect(parseSjplSeries("Dune chronicles ; bk. 1.")).toEqual({ name: "Dune chronicles", position: 1 });
  expect(parseSjplSeries("Incrementalists.")).toEqual({ name: "Incrementalists", position: null });
  expect(parseSjplSeries("Wheel of time ; v. 4.")).toEqual({ name: "Wheel of time", position: 4 });
  expect(parseSjplSeries("")).toBeNull();
});
