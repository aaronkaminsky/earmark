import { expect, test } from "vitest";
import { formatWhen } from "../app/lib/when";

test("formats short and full in the given zone", () => {
  // 2026-11-22 is a Sunday; 23:14 UTC is 3:14 PM in Los Angeles (PST, UTC-8).
  expect(formatWhen("2026-11-22 23:14:00", "America/Los_Angeles")).toEqual({
    iso: "2026-11-22T23:14:00.000Z", short: "Nov 22", full: "Sun, Nov 22, 2026, 3:14 PM",
  });
});

test("parses as UTC", () => {
  expect(formatWhen("2026-11-22 23:14:00", "UTC").short).toBe("Nov 22");
  expect(formatWhen("2026-11-23 01:00:00", "America/Los_Angeles").short).toBe("Nov 22");
});
