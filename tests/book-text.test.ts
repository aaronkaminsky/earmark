import { expect, test } from "vitest";
import { cleanPlot, cleanTags } from "../app/lib/book-text";

const PLOT = "Jamie's dream was to hit the big time at a tech start-up. The reality is a humiliating lay-off, then a low-wage job as a delivery driver.";

test("catalogue notes, scraps and other languages are not plots", () => {
  for (const raw of [
    "141 p. : 26 cm", "1 volume (unpaged) : 26 cm", "v. : col. ill. ; 26 cm. Collects issues first published in the magazine",
    "Great book, read it.", "", null, undefined, 7, { value: PLOT },
    "Gates Foster ha perso sua figlia, Lucy, diciassette anni fa. Da allora non ha mai smesso di cercarla. All'improvviso una pista.",
    "Gates Foster a perdu sa fille Lucy il y a dix-sept ans. Depuis, il n'a jamais cessé de la chercher, et une piste apparaît.",
  ]) expect(cleanPlot(raw), String(raw)).toBeNull();
  expect(cleanPlot(PLOT)).toBe(PLOT);
});

test("markup goes, paragraphs stay", () => {
  expect(cleanPlot("<p>***The Name of the Wind*** is the <b>story</b> of Kvothe &amp; his friends.</p><p>It&#39;s told by the man himself.<br/>Over three days.</p>"))
    .toBe("The Name of the Wind is the story of Kvothe & his friends.\n\nIt's told by the man himself.\nOver three days.");
  expect(cleanPlot("The heart of an [Atwood](https://x.test/a) tale with the visuals of a *classic* drama.\r\n\r\n\r\n\r\nA story of the empress."))
    .toBe("The heart of an Atwood tale with the visuals of a classic drama.\n\nA story of the empress.");
});

test("Open Library's trailing notes are cut", () => {
  expect(cleanPlot(`${PLOT}\n\n----------\nAlso contained in:\n- [Omnibus](https://openlibrary.org/works/OL1W)`)).toBe(PLOT);
  expect(cleanPlot(`${PLOT} ([source][1])\n\n  [1]: https://example.test/book`)).toBe(PLOT);
  expect(cleanPlot(`${PLOT}\nAlso contained in: Omnibus`)).toBe(PLOT);
});

test("tags lose their shelving words, vague ones and repeats, and stop at six", () => {
  expect(cleanTags([
    "Fiction, science fiction, general", "FICTION", "Literature", "nyt:hardcover-graphic-books=2016-03-27", "New York Times bestseller",
    "Reading list", "Science Fiction", "COMICS & GRAPHIC NOVELS / Horror", "Comics & graphic novels, crime & mystery", "Comic books, strips",
    "Time travel", "series:Dungeon Crawler Carl",
  ])).toEqual(["Science fiction", "Horror", "Crime & mystery", "Time travel"]);
  expect(cleanTags(["One", "Two", "Three", "Four", "Five", "Six", "Seven"])).toHaveLength(6);
  expect(cleanTags(["", "  ", "LitRPG"])).toEqual(["LitRPG"]);
});

test("removing one tag never leaves another behind", () => {
  expect(cleanPlot(`<<b>script>alert(1)<<i>/script>${PLOT}`)).toBe(`alert(1)${PLOT}`);
});
