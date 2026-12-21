import { expect, test } from "vitest";
import { createLatest } from "../app/lib/latest";

test("only the most recently started call is current", () => {
  const l = createLatest();
  const a = l.next();
  expect(l.isLatest(a)).toBe(true);
  const b = l.next();
  expect(l.isLatest(a)).toBe(false);
  expect(l.isLatest(b)).toBe(true);
});
