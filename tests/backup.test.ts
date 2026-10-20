import { expect, test } from "vitest";
import { selectKeep, snapshotName } from "../app/lib/backup.server";

const n = (ymd: string) => `app-${ymd}-030000.db`;

test("snapshotName formats local time, zero-padded", () => {
  expect(snapshotName(new Date(2026, 0, 5, 4, 7, 9))).toBe("app-20260105-040709.db");
});

test("daily keeps the newest N regardless of input order", () => {
  const names = [n("20261001"), n("20261003"), n("20261002")];
  expect(selectKeep(names, { daily: 2, monthly: 0 })).toEqual(new Set([n("20261002"), n("20261003")]));
});

test("monthly keeps each month's earliest snapshot, across a year boundary", () => {
  const names = [n("20261215"), n("20261203"), n("20270102"), n("20270120"), n("20261130")];
  expect(selectKeep(names, { daily: 0, monthly: 2 })).toEqual(new Set([n("20261203"), n("20270102")]));
});

test("a month with no snapshot is skipped, not counted against the monthly limit", () => {
  // Nothing in 2026-08: if the gap consumed a slot, 20260705 would be dropped.
  const names = [n("20260705"), n("20260910"), n("20261001"), n("20261002")];
  expect(selectKeep(names, { daily: 1, monthly: 3 })).toEqual(
    new Set([n("20260705"), n("20260910"), n("20261001"), n("20261002")]),
  );
});

test("the tiers are a union: a snapshot both daily and monthly is kept once", () => {
  const names = [n("20260930"), n("20261001"), n("20261002")];
  expect(selectKeep(names, { daily: 2, monthly: 1 })).toEqual(new Set([n("20261001"), n("20261002")]));
});

test("fewer snapshots than the limits keeps them all, and non-snapshot names are never selected", () => {
  const names = [n("20261001"), "notes.bak", "app-20261002-030000.db.partial", "backup.log"];
  expect(selectKeep(names, { daily: 14, monthly: 12 })).toEqual(new Set([n("20261001")]));
});

test.each([
  { daily: 0, monthly: 0 },
  { daily: -1, monthly: 12 },
  { daily: 14, monthly: 1.5 },
])("selectKeep rejects retention %o", (retention) => {
  expect(() => selectKeep([n("20261001")], retention)).toThrow(/retention/);
});
