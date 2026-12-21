import { expect, test } from "vitest";
import type { CompareRow, LibraryWork } from "../app/lib/series-compare";
import type { GroupedMember } from "../app/lib/series-groups";
import { isRescued, keptApplies, rowProblem, unlistedProblem } from "../app/lib/series-problems";

const work = (o: Partial<LibraryWork> = {}): LibraryWork => ({
  workId: 1, title: "Book", author: "A", position: 3, status: "read", linkedBookId: "B1", isbnBookId: null,
  inHardcoverList: false, collection: false, kind: null, ...o,
});
const member = (o: Partial<GroupedMember> = {}): GroupedMember => ({
  externalId: "B1", title: "Book", authors: ["A"], position: 3, releaseDate: null, releaseYear: 2020,
  group: "main", groupName: null, groupPosition: 3, tags: [], compilation: false, anthology: false, ...o,
});
const owned = (w: Partial<LibraryWork>, m: Partial<GroupedMember>, positionDiffers = true): CompareRow =>
  ({ kind: "owned", member: member(m), work: work(w), via: "link", positionDiffers });

test("owned with a different number is a numbers problem", () => {
  expect(rowProblem(owned({ position: 2 }, { position: 3 }))).toEqual({ kind: "numbers", yours: 2, theirs: 3 });
  expect(rowProblem(owned({ position: 3 }, { position: 3 }, false))).toBeNull();
});

test("an assumed row is a guessed problem, by how it was paired", () => {
  const row: CompareRow = { kind: "assumed", member: member(), work: work(), via: "isbn" };
  expect(rowProblem(row)).toEqual({ kind: "guessed", via: "isbn" });
});

test("a duplicate row is a duplicate problem", () => {
  const row: CompareRow = { kind: "duplicate", member: member(), works: [work(), work({ workId: 2 })] };
  expect(rowProblem(row)).toEqual({ kind: "duplicate" });
});

test("a missing row has no problem", () => {
  expect(rowProblem({ kind: "missing", member: member(), release: null })).toBeNull();
});

test("a kept number clears the numbers problem until Hardcover's number changes", () => {
  const kept = { bookId: "B1", position: 3 };
  expect(keptApplies(owned({ position: 3, kept }, { position: 3 }))).toBe(true);
  expect(rowProblem(owned({ position: 3, kept }, { position: 3 }))).toBeNull();
  expect(keptApplies(owned({ position: 3, kept }, { position: 4 }))).toBe(false);
  expect(rowProblem(owned({ position: 3, kept }, { position: 4 }))).toEqual({ kind: "numbers", yours: 3, theirs: 4 });
});

test("a kept number for another book does not apply", () => {
  expect(keptApplies(owned({ kept: { bookId: "OTHER", position: 3 } }, { position: 3 }))).toBe(false);
});

test("a rescued row is never a numbers problem", () => {
  const row = owned({ position: 2 }, { position: 3, rescued: true });
  expect(isRescued(row)).toBe(true);
  expect(isRescued(owned({ position: 2 }, { position: 3 }))).toBe(false);
  expect(rowProblem(row)).toBeNull();
});

test("an ok unlisted work has no problem; an inList one says so", () => {
  expect(unlistedProblem(work({ unlistedOk: true }))).toBeNull();
  expect(unlistedProblem(work())).toEqual({ kind: "unlisted", inList: false });
  expect(unlistedProblem(work({ inHardcoverList: true }))).toEqual({ kind: "unlisted", inList: true });
});
