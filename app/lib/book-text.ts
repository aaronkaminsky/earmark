// Turns what the book sources call a description or a subject into text worth reading.

const MIN_PLOT = 40;
const MAX_TAGS = 6;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "—", ndash: "–", hellip: "…" };
const decode = (s: string) => s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
  if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? whole;
  const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
});

/** Repeats until nothing is left to remove: taking out one tag can join the pieces of another. */
function stripTags(s: string): string {
  let before: string;
  do {
    before = s;
    s = s.replace(/<\/?[a-z][^>]*>/gi, "");
  } while (s !== before);
  return s;
}

const ENGLISH = new Set(("the of and to is with for that from his her their an by who are was when this it its a in on as about how"
  + " has have but be not they she he you into will can").split(" "));
/** Everyday words of the other languages seen in the sources: German, French, Italian, Spanish. */
const FOREIGN = new Set(("der das und den von mit ist ein eine einer dem nicht im le les des du et une est dans pour qui sur que son sa"
  + " il di che della del per non una ha è sua nel el los las y en con por su al la un").split(" "));
/** English when its everyday words outnumber the other languages'. Some, like "in", belong to several; the rest decide. */
function isEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const count = (set: Set<string>) => words.filter((w) => set.has(w)).length;
  return count(ENGLISH) > count(FOREIGN);
}

/** "Collects Saga #1-6.", "Originally published in single magazine form as…": a whole text that is only about the edition. */
const EDITION_NOTE = /^\W*(collects|(originally|previously) (published|issued)|contains material|statements? of responsibility)\b/i;
const MAX_NOTE = 150;

/** "141 p. : 26 cm", "1 volume (unpaged)", "v. : col. ill. ; 26 cm". */
const CATALOGUE_NOTE = /^\s*(\d+\s*)?(p|pages|v|vol|volumes?)\b\.?\s*(\(|:|;|,|$)/i;

/** Readable plain text with its paragraphs, or null when it isn't a plot worth showing. */
export function cleanPlot(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = decode(stripTags(
    raw.replace(/\r\n?/g, "\n")
      .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n\n"),
  ))
    // Open Library: everything after a rule, a link list or "Also contained in" is about the record, not the book.
    .replace(/\n\s*-{4,}[\s\S]*$/, "").replace(/\n\W*(also )?contained in\b[\s\S]*$/i, "").replace(/\n\s*\[\d+\]:[\s\S]*$/, "")
    .replace(/\(\[source\]\[\d+\]\)/gi, "")
    .replace(/\[([^\]\n]+)\](\([^)\s]*\)|\[\d+\])/g, "$1")
    .replace(/(\*{1,3}|_{2,3})(?=\S)([^*\n]+?)\1/g, "$2")
    .replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length < MIN_PLOT || CATALOGUE_NOTE.test(text) || (text.length < MAX_NOTE && EDITION_NOTE.test(text)) || !isEnglish(text)) return null;
  return text;
}

const SHELF = /^(juvenile |young adult )?fiction$|^(comics|comic books)( & graphic novels)?$|^comic books, strips.*$|^graphic novels?$|^literature$|^english literature$|^general$|^books?$|^novels?$|^reading list$|bestseller|new york times|^nonfiction$|-paced$|^literature & fiction$|^science fiction & fantasy$/i;

/** The sources' many names for comics: "Comics", "Comics & graphic novels, fantasy", "Pirates -- Comic books, strips, etc". */
const COMIC = /(?<![\w-])(comics?|graphic novels?|manga)\b/i;
export const hasComicLabel = (labels: readonly string[]): boolean => labels.some((l) => COMIC.test(l));

/** At most six short tags. "Fiction, science fiction, general" and "COMICS / Horror" become the part that says something. */
export function cleanTags(raw: string[]): string[] {
  const out = new Map<string, string>();
  for (const r of raw) {
    if (/[:=]/.test(r)) continue; // "nyt:…=2016-03-27", "series:…"
    if (SHELF.test(r.trim())) continue;
    let tag = r.split("/").pop()!.trim()
      .replace(/^(juvenile fiction|young adult fiction|fiction|comics & graphic novels), */i, "").replace(/, *general$/i, "").replace(/^sci-fi$/i, "Science Fiction").trim();
    if (!tag || SHELF.test(tag)) continue;
    if (tag === tag.toUpperCase() && tag.length > 5) tag = tag.toLowerCase();
    tag = tag[0].toUpperCase() + tag.slice(1);
    if (!out.has(tag.toLowerCase())) out.set(tag.toLowerCase(), tag);
  }
  return [...out.values()].slice(0, MAX_TAGS);
}
