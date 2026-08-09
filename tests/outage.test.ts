import { expect, test } from "vitest";
import {
  encodeUnavailable, outageFailureNotice, outageNotice, parseUnavailable,
  providerLabel, providerLabels, retryHint,
} from "../app/providers/outage";

test("providerLabel maps known providers and passes others through", () => {
  expect(providerLabel("googlebooks")).toBe("Google Books");
  expect(providerLabel("openlibrary")).toBe("Open Library");
  expect(providerLabel("fixture")).toBe("fixture");
});

test("providerLabels joins with a configurable conjunction", () => {
  expect(providerLabels([])).toBe("");
  expect(providerLabels(["googlebooks"])).toBe("Google Books");
  expect(providerLabels(["openlibrary", "googlebooks"])).toBe("Open Library and Google Books");
  expect(providerLabels(["openlibrary", "googlebooks"], "or")).toBe("Open Library or Google Books");
});

test("retryHint scales from seconds to minutes", () => {
  expect(retryHint([])).toBe("shortly");
  expect(retryHint([{ provider: "a", retryAfterMs: 0 }])).toBe("shortly");
  expect(retryHint([{ provider: "a", retryAfterMs: 30_000 }])).toBe("in about 30 seconds");
  expect(retryHint([{ provider: "a", retryAfterMs: 174_000 }])).toBe("in about 3 minutes");
});

test("retryHint reports the longest wait across providers", () => {
  expect(retryHint([
    { provider: "a", retryAfterMs: 30_000 },
    { provider: "b", retryAfterMs: 300_000 },
  ])).toBe("in about 5 minutes");
});

test("outageNotice names the survivors when there are any", () => {
  expect(outageNotice(
    [{ provider: "googlebooks", retryAfterMs: 174_000 }],
    ["openlibrary", "googlebooks"],
  )).toBe(
    "Google Books is unavailable, retrying in about 3 minutes. Showing Open Library results only.",
  );
});

test("outageNotice omits the survivor clause when every provider is down", () => {
  expect(outageNotice(
    [{ provider: "googlebooks", retryAfterMs: 30_000 }, { provider: "openlibrary", retryAfterMs: 30_000 }],
    ["openlibrary", "googlebooks"],
  )).toBe("Google Books and Open Library are unavailable, retrying in about 30 seconds.");
});

test("outageFailureNotice falls back to the existing copy with no names", () => {
  expect(outageFailureNotice([])).toBe("Couldn't reach the metadata provider. Try again in a moment.");
  expect(outageFailureNotice([{ provider: "googlebooks", retryAfterMs: 174_000 }]))
    .toBe("Couldn't reach Google Books. Try again in about 3 minutes.");
});

test("encodeUnavailable and parseUnavailable round-trip", () => {
  const encoded = encodeUnavailable([
    { provider: "googlebooks", retryAfterMs: 174_000 },
    { provider: "openlibrary", retryAfterMs: 30_000 },
  ]);
  expect(encoded).toBe("googlebooks:174,openlibrary:30");
  expect(parseUnavailable(encoded)).toEqual([
    { provider: "googlebooks", retryAfterMs: 174_000 },
    { provider: "openlibrary", retryAfterMs: 30_000 },
  ]);
});

test("parseUnavailable drops anything malformed", () => {
  expect(parseUnavailable(null)).toEqual([]);
  expect(parseUnavailable("")).toEqual([]);
  expect(parseUnavailable("<script>:5")).toEqual([]);
  expect(parseUnavailable("googlebooks:notanumber")).toEqual([]);
  expect(parseUnavailable("googlebooks:99999")).toEqual([]);
  expect(parseUnavailable("googlebooks:-5")).toEqual([]);
  expect(parseUnavailable("bad,googlebooks:30")).toEqual([{ provider: "googlebooks", retryAfterMs: 30_000 }]);
});
