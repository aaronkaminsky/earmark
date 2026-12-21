import { expect, test } from "vitest";
import { statusLabel } from "../app/lib/status-label";

test("statusLabel names each status and null", () => {
  expect(statusLabel(null)).toBe("not read");
  expect(statusLabel("want_to_read")).toBe("want to read");
  expect(statusLabel("in_progress")).toBe("in progress");
  expect(statusLabel("weird")).toBe("weird");
});
