import { expect, test } from "vitest";
import { isUnpublished, unpublishedOnSave } from "../app/lib/unpublished.server";

const now = new Date("2026-12-17T12:00:00Z");

test("saving a future year marks a book Unpublished; this year does not; the checkbox alone does", () => {
  expect(unpublishedOnSave(false, 2027, now)).toBe(true);
  expect(unpublishedOnSave(false, 2026, now)).toBe(false);
  expect(unpublishedOnSave(true, null, now)).toBe(true);
});

test("a future year reads as Unpublished even without the flag", () => {
  expect(isUnpublished({ unpublished: false, firstPublicationYear: 2027 }, now)).toBe(true);
  expect(isUnpublished({ unpublished: false, firstPublicationYear: 2026 }, now)).toBe(false);
});
