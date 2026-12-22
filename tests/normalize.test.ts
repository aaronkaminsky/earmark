import { expect, test } from "vitest";
import {
  cleanIsbn, isValidIsbn, looseDuplicateKey, matchKey, normalizeCreatorName, normalizeSeriesName,
  parseSjplSeries, parseSjplTitle,
} from "../app/lib/normalize";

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

test("matchKey does NOT strip a trailing numbered subtitle -- that's reserved for looseDuplicateKey", () => {
  // matchKey feeds ingestCandidate's automatic, unconfirmed matching at import time.
  // Stripping series-suffix numbers there would silently collapse genuinely different,
  // sequentially numbered titles (sequels) that happen to share a common prefix.
  expect(matchKey("John Wick", "Keanu Reeves")).not.toBe(matchKey("John Wick: Chapter 2", "Keanu Reeves"));
  expect(matchKey("Kill Bill: Volume 1", "Quentin Tarantino"))
    .not.toBe(matchKey("Kill Bill: Volume 2", "Quentin Tarantino"));
});

test("looseDuplicateKey strips a trailing series-suffix subtitle so the same book matches with or without one", () => {
  // Real duplicate: SJPL import returned the bare title, a later Google Books add
  // returned "<title>: <series> <n>" for the exact same physical book.
  expect(looseDuplicateKey("Salute the Dark: Shadows of the Apt 4", "Adrian Tchaikovsky"))
    .toBe(looseDuplicateKey("Salute the dark", "Adrian Tchaikovsky"));
  expect(looseDuplicateKey("Empire in Black and Gold: Shadows of the Apt 1", "Adrian Tchaikovsky"))
    .toBe(looseDuplicateKey("Empire in Black and Gold", "Adrian Tchaikovsky"));
});

test("looseDuplicateKey does not strip a colon that isn't a trailing numbered series suffix", () => {
  expect(looseDuplicateKey("2001: A Space Odyssey")).not.toBe(looseDuplicateKey("2001"));
  expect(looseDuplicateKey("Foundation: The Psychohistorians")).not.toBe(looseDuplicateKey("Foundation"));
});

test("looseDuplicateKey is deliberately imprecise: it also collapses genuinely different sequels sharing a prefix", () => {
  // Documented, accepted tradeoff -- this function is only used to *suggest* candidates
  // for human-confirmed merge, never for automatic matching (see matchKey above).
  expect(looseDuplicateKey("Kill Bill: Volume 1", "Quentin Tarantino"))
    .toBe(looseDuplicateKey("Kill Bill: Volume 2", "Quentin Tarantino"));
});

test("parseSjplSeries extracts name and position", () => {
  expect(parseSjplSeries("Dune chronicles ; bk. 1.")).toEqual({ name: "Dune chronicles", position: 1 });
  expect(parseSjplSeries("Incrementalists.")).toEqual({ name: "Incrementalists", position: null });
  expect(parseSjplSeries("Wheel of time ; v. 4.")).toEqual({ name: "Wheel of time", position: 4 });
  expect(parseSjplSeries("")).toBeNull();
});

test("normalizeSeriesName collapses casing, articles, punctuation", () => {
  expect(normalizeSeriesName("The Dresden files")).toBe("dresden files");
  expect(normalizeSeriesName("Dresden files.")).toBe("dresden files");
  expect(normalizeSeriesName("A series of unfortunate events")).toBe(
    normalizeSeriesName("Series of unfortunate events ;"),
  );
  expect(normalizeSeriesName("Who was-- ?")).toBe(normalizeSeriesName("Who was?"));
});

test("isValidIsbn checks the ISBN-10 and ISBN-13 check digits", () => {
  expect(isValidIsbn("9781250793799")).toBe(true);
  expect(isValidIsbn("1250793793")).toBe(true);
  expect(isValidIsbn("080442957X")).toBe(true);
  expect(isValidIsbn("9780765334220")).toBe(true);
  expect(isValidIsbn("9781250793792")).toBe(false);
  expect(isValidIsbn("1250793794")).toBe(false);
  expect(isValidIsbn("X804429570")).toBe(false);
  expect(isValidIsbn("12345")).toBe(false);
});
