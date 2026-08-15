import { expect, test } from "vitest";
import { isLibraryStatus, LIBRARY_STATUSES, SCAN_STATUSES } from "../app/lib/library-status";

test("accepts every status the schema allows", () => {
  for (const s of ["want_to_read", "in_progress", "read", "abandoned", "excluded"]) {
    expect(isLibraryStatus(s)).toBe(true);
  }
  expect(LIBRARY_STATUSES).toHaveLength(5);
});

test("rejects anything else", () => {
  expect(isLibraryStatus("readd")).toBe(false);
  expect(isLibraryStatus("")).toBe(false);
  expect(isLibraryStatus("__proto__")).toBe(false);
});

test("the scan picker omits excluded", () => {
  expect(SCAN_STATUSES).toEqual(["read", "in_progress", "want_to_read", "abandoned"]);
  for (const s of SCAN_STATUSES) expect(isLibraryStatus(s)).toBe(true);
});
