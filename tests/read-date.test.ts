import { expect, test } from "vitest";
import { formatReadDate, localDay, parseReadDate, readDay } from "../app/lib/read-date";

const TODAY = "2026-12-24";

test.each([
  ["2024", "2024"], ["2024-03", "2024-03"], ["Mar 2024", "2024-03"], ["march 2024", "2024-03"], ["2024-03-12", "2024-03-12"],
  ["Mar 12, 2024", "2024-03-12"], ["March 12 2024", "2024-03-12"], ["12 Mar 2024", "2024-03-12"], ["3/12/2024", "2024-03-12"],
  [" Sept 2020 ", "2020-09"], ["2026-12-24", TODAY], ["2026-12", "2026-12"], ["2026", "2026"],
])("%s is read as %s", (raw, date) => {
  expect(parseReadDate(raw, TODAY)).toEqual({ date });
});

test.each(["soon", "", "2024-13", "Feb 30, 2024", "Marvel 2024", "13/40/2024", "1899"])("%s is not a date", (raw) => {
  expect(parseReadDate(raw, TODAY)).toEqual({ error: "Enter a year, month or day, like 2024, Mar 2024 or Mar 12, 2024." });
});

test.each(["2027", "2027-01", "2026-12-25"])("%s is refused as still to come", (raw) => {
  expect(parseReadDate(raw, TODAY)).toEqual({ error: "That date hasn't happened yet." });
});

test("a date shows only as precisely as it was given", () => {
  expect(["2024", "2024-03", "2024-03-12"].map(formatReadDate)).toEqual(["2024", "Mar 2024", "Mar 12, 2024"]);
});

test("today, and a stored timestamp, are the computer's own day", () => {
  const lateEvening = new Date(2026, 11, 24, 23, 30);
  const early = new Date(2026, 11, 24, 0, 30);
  expect([localDay(lateEvening), localDay(early)]).toEqual([TODAY, TODAY]);
  expect([readDay(lateEvening.toISOString()), readDay(early.toISOString())]).toEqual([TODAY, TODAY]);
  expect(["2024", "2024-03", "2024-03-12"].map(readDay)).toEqual(["2024", "2024-03", "2024-03-12"]);
});
