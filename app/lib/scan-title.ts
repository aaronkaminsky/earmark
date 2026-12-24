import { normalizeSeriesName } from "./normalize";

const VOLUME_WORD = String.raw`(?:vol(?:ume)?\.?|book|part|no\.?|#)`;
const VOLUME_END = new RegExp(String.raw`^(.*?[^\s,:-])[\s,:-]+${VOLUME_WORD}?\s*#?0*(\d{1,3})$`, "i");

export const mainTitle = (title: string): string => title.split(/:\s/)[0].trim();

/** "Morning Glories 3", "Saga: Volume 3" and "Saga, Vol. 3: Subtitle" as series name and number; null for other titles. */
export function volumeOf(title: string): { base: string; number: number } | null {
  for (const t of [title.trim(), mainTitle(title)]) {
    const m = VOLUME_END.exec(t);
    // "Vol. 3-5" is a range, not volume 5.
    if (m && !/\d\s*-\s*\d+$/.test(t)) return { base: m[1], number: Number(m[2]) };
  }
  return null;
}

/** The same title, or the same number of the same series however each writes it. */
export function sameTitle(a: string, b: string): boolean {
  if (normalizeSeriesName(a) === normalizeSeriesName(b)) return true;
  const [va, vb] = [volumeOf(a), volumeOf(b)];
  return !!va && !!vb && va.number === vb.number && normalizeSeriesName(va.base) === normalizeSeriesName(vb.base);
}

/** A spine often prints only a surname: every word of the printed name must appear in the full one. */
export function nameFits(printed: string, full: string): boolean {
  const words = normalizeSeriesName(printed).split(" ").filter(Boolean);
  const have = new Set(normalizeSeriesName(full).split(" "));
  return words.length > 0 && words.every((w) => have.has(w));
}

export const withoutHonorific = (name: string): string =>
  name.replace(/^(?:(?:dr|prof|professor|sir|dame|rev)\.?\s+)+(?=\S)/i, "");

export type LooseSearch = { title: string; author: string | undefined; fits: (title: string) => boolean };

/**
 * Other ways to ask for a book the source didn't know as printed, most exact first. `fits` keeps a wider
 * search from offering its neighbours: a numbered volume only ever matches the same number.
 */
export function looseSearches(title: string, author: string | undefined): LooseSearch[] {
  const name = author && withoutHonorific(author);
  const searches: LooseSearch[] = [];
  if (name !== author) searches.push({ title, author: name, fits: () => true });
  const volume = volumeOf(title);
  const main = mainTitle(title);
  if (volume) {
    searches.push({ title: volume.base, author: name, fits: (t) => sameTitle(t, `${volume.base} ${volume.number}`) });
  } else if (main && main !== title) {
    searches.push({ title: main, author: name, fits: (t) => normalizeSeriesName(mainTitle(t)) === normalizeSeriesName(main) });
  }
  return searches;
}
