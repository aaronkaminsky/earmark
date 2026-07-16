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

export function cleanIsbn(raw: string): string | null {
  const digits = raw.replace(/[^0-9Xx]/g, "");
  if (digits.length === 13 || digits.length === 10) return digits.toUpperCase();
  return null;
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
