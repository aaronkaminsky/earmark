export function parseSjplTitle(raw: string): string {
  const cut = raw.split(" / ")[0];
  return cut.replace(/[\s./]+$/u, "").trim();
}

export function normalizeCreatorName(raw: string): string {
  const parts = raw
    .replace(/[.,\s]+$/u, "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p && !/^\d{4}\s*-?\s*(\d{4})?\.?$/.test(p));
  const [last, first] = parts;
  if (!first) return last ?? "";
  return `${first} ${last}`.replace(/\s+/g, " ").trim();
}

/** The same ISBN in its other length (ISBN-10 <-> 978-prefixed ISBN-13), or null when there is none. */
export function otherIsbnForm(isbn: string): string | null {
  if (isbn.length === 10) {
    const body = `978${isbn.slice(0, 9)}`;
    const sum = [...body].reduce((acc, d, i) => acc + Number(d) * (i % 2 ? 3 : 1), 0);
    return body + ((10 - (sum % 10)) % 10);
  }
  if (isbn.length === 13 && isbn.startsWith("978")) {
    const body = isbn.slice(3, 12);
    const sum = [...body].reduce((acc, d, i) => acc + Number(d) * (10 - i), 0);
    const check = (11 - (sum % 11)) % 11;
    return body + (check === 10 ? "X" : String(check));
  }
  return null;
}

export function cleanIsbn(raw: string): string | null {
  const digits = raw.replace(/[^0-9Xx]/g, "");
  if (digits.length === 13 || digits.length === 10) return digits.toUpperCase();
  return null;
}

/** Check digit of a cleanIsbn result: ISBN-10 weights 10..1 mod 11 (X = 10), ISBN-13 weights 1,3 mod 10. */
export function isValidIsbn(isbn: string): boolean {
  if (/^\d{9}[\dX]$/.test(isbn)) {
    const sum = [...isbn].reduce((acc, ch, i) => acc + (ch === "X" ? 10 : Number(ch)) * (10 - i), 0);
    return sum % 11 === 0;
  }
  if (/^\d{13}$/.test(isbn)) {
    const sum = [...isbn].reduce((acc, d, i) => acc + Number(d) * (i % 2 ? 3 : 1), 0);
    return sum % 10 === 0;
  }
  return false;
}

const seriesPositionRe = /(?:bk|book|v|vol|volume|no)\.?\s*(\d+(?:\.\d+)?)/i;

export function parseSjplSeries(raw: string): { name: string; position: number | null } | null {
  const segments = raw.split(";");
  const name = segments[0].replace(/[\s./]+$/u, "").trim();
  if (!name) return null;
  let position: number | null = null;
  for (const segment of segments.slice(1)) {
    const match = segment.match(seriesPositionRe);
    if (match) {
      position = Number(match[1]);
      break;
    }
  }
  return { name, position };
}

export function normalizeSeriesName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^(the|a|an)\s+/u, "")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchKey(title: string, author?: string): string {
  return author
    ? `${normalizeSeriesName(title)}|${normalizeSeriesName(author)}`
    : `${normalizeSeriesName(title)}|`;
}

export function stripParentheticals(title: string): string {
  return title.replace(/\s*[([][^)\]]*[)\]]/g, " ").replace(/\s+/g, " ").trim();
}

function stripSeriesSuffix(title: string): string {
  return title.replace(/:\s*.+\s\d+(?:\.\d+)?\s*$/u, "").trim();
}

/**
 * A looser variant of matchKey used only for *suggesting* possible duplicate works for
 * human review (never for automatic matching at ingest time). It additionally strips a
 * trailing ": <series/subtitle> <n>" suffix, so e.g. "Salute the Dark: Shadows of the
 * Apt 4" suggests as a duplicate of "Salute the dark". This is deliberately NOT part of
 * matchKey(): the same stripping also collapses genuinely different, sequentially
 * numbered titles that share a common prefix (e.g. "John Wick" / "John Wick: Chapter 2",
 * or "Kill Bill: Volume 1" / "Kill Bill: Volume 2") -- fine for a suggestion a human
 * confirms before merging, unsafe for silent automatic ingest-time deduplication.
 */
export function looseDuplicateKey(title: string, author?: string): string {
  return matchKey(stripSeriesSuffix(title), author);
}

/** Words that say nothing about which book a title is. */
export const SMALL_WORDS = new Set(["the", "a", "an", "of", "and", "in", "to"]);

/** A word as it is compared: no case, accents or apostrophes, and "&" is "and". */
export function foldWord(word: string): string {
  return word === "&" ? "and" : word.normalize("NFD").replace(/[\p{M}'’]/gu, "").toLowerCase();
}

/** Each word of a text, with where it starts. */
export function wordsIn(text: string): { word: string; start: number; end: number }[] {
  return [...text.matchAll(/&|[\p{L}\p{N}][\p{L}\p{N}\p{M}'’]*/gu)]
    .map((m) => ({ word: foldWord(m[0]), start: m.index, end: m.index + m[0].length }));
}
