import { SMALL_WORDS, wordsIn } from "./normalize";

export type TitlePart = { text: string; differs: boolean };

/** Which of `words` are also in `other`, in the same order (the longest common subsequence). */
function shared(words: string[], other: string[]): boolean[] {
  const best = Array.from({ length: words.length + 1 }, () => new Array<number>(other.length + 1).fill(0));
  for (let i = words.length - 1; i >= 0; i--) {
    for (let j = other.length - 1; j >= 0; j--) {
      best[i][j] = words[i] === other[j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
    }
  }
  const out = words.map(() => false);
  for (let i = 0, j = 0; i < words.length && j < other.length;) {
    if (words[i] === other[j]) { out[i] = true; i++; j++; }
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  return out;
}

const telling = (words: string[]) => words.filter((w) => !SMALL_WORDS.has(w)).length;

/**
 * A title in parts, with the words that set it apart from titles much like it. Case, accents and punctuation don't
 * count, and a title sharing under half of its telling words is too different to compare.
 */
export function titleDiff(title: string, others: string[]): TitlePart[] {
  const found = wordsIn(title);
  const words = found.map((w) => w.word);
  const differs = words.map(() => false);
  for (const other of others) {
    const otherWords = wordsIn(other).map((w) => w.word);
    const same = shared(words, otherWords);
    const alike = telling(words.filter((_, i) => same[i]));
    if (!alike || alike * 2 < Math.min(telling(words), telling(otherWords))) continue;
    same.forEach((s, i) => { if (!s) differs[i] = true; });
  }
  const parts: TitlePart[] = [];
  let at = 0;
  for (let i = 0; i < found.length; i++) {
    if (!differs[i]) continue;
    const from = found[i].start;
    while (differs[i + 1]) i++;
    if (from > at) parts.push({ text: title.slice(at, from), differs: false });
    parts.push({ text: title.slice(from, found[i].end), differs: true });
    at = found[i].end;
  }
  if (at < title.length) parts.push({ text: title.slice(at), differs: false });
  return parts;
}
