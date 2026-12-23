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

// Real text from the first dry run over the library, 2026-12-22.
test("notes about the edition are not plots, but a plot that ends with one is", () => {
  for (const raw of [
    "Statements of responsibility vary on individual volumes.", "Collects The Autumnlands: Tooth & Claw #1-6.",
    '"Collects materials originally published in Jim Butcher\'s The Dresden files: War cry #1-5."',
    '"Originally published in single magazine form as Transmetropolitan 31-36"--T.p. verso.',
    "Originally issued in single magazine form as: Hellblazer #230-237.",
    '"Contains material originally published in magazine form as Runaways #1-6"--Indicia.',
  ]) expect(cleanPlot(raw), raw).toBeNull();
  const ends = `${PLOT} Collects PAPER GIRLS #11-15.`;
  expect(cleanPlot(ends)).toBe(ends);
  const starts = `Collects the stories of a city that never quite existed. ${PLOT}`;
  expect(cleanPlot(starts)).toBe(starts);
});

test("a short English plot counts even with few common words; other languages don't", () => {
  for (const raw of [
    "Graphic novel based on the author's time spent working on a garbage truck.",
    "Visionary near-future techno thriller about climate change.",
    "Show how noise produces errors in many fields, including in medicine, law, public health, economic forecasting, forensic science.",
  ]) expect(cleanPlot(raw), raw).toBe(raw);
  for (const raw of [
    "Das Ende naht ... Lukas letzte Worte gehen in den Jubelrufen der Modifizierten unter. Nur einer von ihnen hört genau hin.",
    "LUKA KANE HA PASSATO 736 GIORNI INGIUSTAMENTE IMPRIGIONATO NEL LOOP ASPETTANDO LA SUA ESECUZIONE. Il Loop è una prigione perfetta.",
    "Yarvi, el hijo menor del rey, nació con una malformación en una mano que ha llevado a todo el mundo a considerarlo.",
    "L'agent secret Jack London travaille sur l'affaire la plus passionnante de sa carrière. En parallèle, il forme son neveu Gary.",
    "Comprender la imagen hoy / Alain Renaud / - Videosferas y sujeto fractal / Jean Baudrillard / - El último vehículo",
  ]) expect(cleanPlot(raw), raw).toBeNull();
});

test("tags keep acronyms, and drop reading pace and bookshop shelves", () => {
  expect(cleanTags(["LGBTQ", "Medium-paced", "fast-paced", "Literature & Fiction", "Science Fiction & Fantasy", "HORROR", "Sci-Fi", "Science Fiction"]))
    .toEqual(["LGBTQ", "Horror", "Science Fiction"]);
});
