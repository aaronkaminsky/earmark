import { expect, test } from "vitest";
import { formatReleaseDate, parseReleaseDate, providerReleaseDate } from "../app/lib/release-date";

test("a release date is a real calendar date or nothing", () => {
  expect(parseReleaseDate("2027-05-04")).toBe("2027-05-04");
  for (const bad of ["2027-02-31", "2027-13-01", "2027", "", null, undefined]) expect(parseReleaseDate(bad)).toBeNull();
  expect(parseReleaseDate("2030-01-01")).toBe("2030-01-01");
});

test("a provider's January 1 is a placeholder, not a date", () => {
  expect(providerReleaseDate("2030-01-01")).toBeNull();
  expect(providerReleaseDate("2030-01-02")).toBe("2030-01-02");
});

test("a release date reads as month, day and year", () => {
  expect(formatReleaseDate("2027-05-04")).toBe("May 4, 2027");
});
