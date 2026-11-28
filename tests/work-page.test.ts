import { expect, test } from "vitest";
import { creditGroups, externalLinks, joinNames, STATUS_BUTTONS } from "../app/lib/work-page";

test("creditGroups puts authors first and orders other roles by WORK_CREATOR_ROLES", () => {
  const groups = creditGroups([
    { id: 1, name: "Jim", role: "editor" },
    { id: 2, name: "Kerrie", role: "author" },
    { id: 3, name: "Cy", role: "colorist" },
    { id: 1, name: "Jim", role: "author" },
  ]);
  expect(groups.map((g) => g.role)).toEqual(["author", "colorist", "editor"]);
  expect(groups.map((g) => g.phrase)).toEqual(["by", "colors by", "edited by"]);
  expect(groups[0].creators.map((c) => c.name)).toEqual(["Kerrie", "Jim"]);
});

test("joinNames uses & before the last name", () => {
  expect(joinNames([])).toBe("");
  expect(joinNames(["A"])).toBe("A");
  expect(joinNames(["A", "B"])).toBe("A & B");
  expect(joinNames(["A", "B", "C"])).toBe("A, B & C");
});

test("externalLinks builds the four searches with encoded queries", () => {
  const borrow = "https://lib.example/search?query={query}&searchType=keyword";
  const links = externalLinks("Shadowed Souls", "Jim Butcher", borrow);
  expect(links.map((l) => l.label)).toEqual(["Wikipedia", "Goodreads", "Borrow", "Buy"]);
  expect(links[0].href).toBe("https://en.wikipedia.org/w/index.php?search=Shadowed%20Souls");
  expect(links[2].href).toBe("https://lib.example/search?query=Shadowed%20Souls%20Jim%20Butcher&searchType=keyword");
  expect(externalLinks("Shadowed Souls", undefined, borrow)[1].href.endsWith("q=Shadowed%20Souls")).toBe(true);
});

test("STATUS_BUTTONS lists the four chooseable statuses", () => {
  expect(STATUS_BUTTONS.map((b) => b.label)).toEqual(["Want to read", "Reading", "Read", "Abandoned"]);
  expect(STATUS_BUTTONS.map((b) => b.status)).not.toContain("excluded");
  expect(STATUS_BUTTONS.map((b) => b.status)).toContain("abandoned");
});
