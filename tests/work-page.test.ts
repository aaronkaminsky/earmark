import { expect, test } from "vitest";
import { borrowLink, creditGroups, externalLinks, joinNames, STATUS_BUTTONS } from "../app/lib/work-page";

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

const BIBLIO = "https://lib.bibliocommons.com/v2/search?query={query}&searchType=keyword";
/** The search a BiblioCommons link asks for, decoded. */
const asked = (title: string, creator?: string) => {
  const url = new URL(borrowLink(title, creator, BIBLIO));
  expect(url.origin + url.pathname).toBe("https://lib.bibliocommons.com/v2/search");
  expect(url.searchParams.get("searchType")).toBe("bl");
  return url.searchParams.get("query");
};

test("a BiblioCommons library is searched by title and author fields", () => {
  expect(asked("Night Ferry", "Ada Quill")).toBe("title:(night ferry) contributor:(ada quill)");
  expect(asked("Night Ferry")).toBe("title:(night ferry)");
  expect(externalLinks("Night Ferry", "Ada Quill", BIBLIO)[2].href).toBe(borrowLink("Night Ferry", "Ada Quill", BIBLIO));
});

test("the title searched for leaves out volume labels, subtitles and asides", () => {
  for (const title of [
    "Salt Roads, Vol. 3: The Long Tide", "Salt Roads Vol. 3", "Salt Roads Volume 7: Part Three", "Salt Roads: The Long Tide",
    "Salt Roads (Harbor Lights)", "Salt Roads #4", "Salt Roads, Book 2",
  ]) expect(asked(title), title).toBe("title:(salt roads)");
  expect(asked("Volume Control")).toBe("title:(volume control)");
  expect(asked("The Book of Fog")).toBe("title:(the book of fog)");
});

test("characters that mean something to the search can't break it, and nothing is left empty", () => {
  expect(asked("Fog + One OR Two - Three", "Ren Ito (伊藤蓮)")).toBe("title:(fog one or two three) contributor:(ren ito)");
  expect(asked("Harbor's Half-Light")).toBe("title:(harbor's half-light)");
  expect(asked("Vol. 1: Fog")).toBe("title:(vol 1 fog)");
  expect(asked("(Fog)")).toBe("title:(fog)");
  expect(asked("???", "Ada Quill")).toBe("contributor:(ada quill)");
});

test("STATUS_BUTTONS lists the four chooseable statuses", () => {
  expect(STATUS_BUTTONS.map((b) => b.label)).toEqual(["Want to read", "Reading", "Read", "Abandoned"]);
  expect(STATUS_BUTTONS.map((b) => b.status)).not.toContain("excluded");
  expect(STATUS_BUTTONS.map((b) => b.status)).toContain("abandoned");
});
