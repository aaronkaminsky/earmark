import { expect, test } from "vitest";
import type { ReadingRow, RecentRow } from "../app/lib/dashboard.server";
import { describeChange, keepFinished } from "../app/lib/now";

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

const change = (over: Partial<RecentRow>): RecentRow => ({
  workId: 1, title: "Book", status: "read", kind: "changed", fromStatus: null, rating: null, at: "2026-11-22 10:00:00", ...over,
});

test("describeChange: added", () => {
  expect(describeChange(change({ kind: "added", status: "want_to_read" }))).toEqual({ text: "added as", badge: true });
});

test("describeChange: a status change names where it came from", () => {
  expect(describeChange(change({ kind: "status", fromStatus: "in_progress", status: "read" })))
    .toEqual({ text: "In progress →", badge: true });
});

test("describeChange: rating set and cleared", () => {
  expect(describeChange(change({ kind: "rating", rating: 4 }))).toEqual({ text: "rated ★★★★", badge: false });
  expect(describeChange(change({ kind: "rating", rating: null }))).toEqual({ text: "rating cleared", badge: false });
});

test("describeChange: note", () => {
  expect(describeChange(change({ kind: "note" }))).toEqual({ text: "note edited", badge: false });
});

test("describeChange: a legacy change", () => {
  expect(describeChange(change({ kind: "changed" }))).toEqual({ text: "changed, now", badge: true });
});
