import { expect, test } from "vitest";
import type { ReadingRow } from "../app/lib/dashboard.server";
import { keepFinished } from "../app/lib/now";

const row = (workId: number, over: Partial<ReadingRow> = {}): ReadingRow => ({
  workId, title: `Book ${workId}`, mediaType: "book", coverUrl: null,
  seriesId: null, seriesName: null, position: null, notes: null, ...over,
});

test("keepFinished keeps a row that left in-progress, marked finished, in place", () => {
  const out = keepFinished([row(1), row(2)], [row(2)]);
  expect(out.map((r) => [r.workId, r.finished])).toEqual([[1, true], [2, false]]);
});

test("keepFinished appends a newly started book", () => {
  const out = keepFinished([row(1)], [row(1), row(3)]);
  expect(out.map((r) => [r.workId, r.finished])).toEqual([[1, false], [3, false]]);
});

test("keepFinished takes fresh fields from current", () => {
  const out = keepFinished([row(2, { notes: "old" })], [row(2, { notes: "new" })]);
  expect(out[0].notes).toBe("new");
});
