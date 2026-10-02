import { expect, test } from "vitest";
import { recencyFloor } from "../app/lib/recency";

test("recencyFloor is one year behind the given date", () => {
  expect(recencyFloor(new Date("2026-09-30T12:00:00Z"))).toBe(2025);
});

test("recencyFloor rolls forward at the year boundary", () => {
  expect(recencyFloor(new Date("2026-12-31T23:59:59Z"))).toBe(2025);
  expect(recencyFloor(new Date("2027-01-01T00:00:01Z"))).toBe(2026);
});
