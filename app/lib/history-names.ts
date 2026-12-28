import { normalizeSeriesName, stripParentheticals } from "./normalize";

/** A name with its spelling evened out: joining words, accents, spaces, small words and British spellings don't tell two titles apart. */
export function nameKey(name: string): string {
  const key = name.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/æ/g, "ae").replace(/œ/g, "oe").replace(/ß/g, "ss")
    .replace(/&|\sn['’]\s/g, " and ").replace(/['’]/g, "")
    .replace(/\bvol\b/g, "volume").replace(/colour/g, "color").replace(/neighbour/g, "neighbor")
    .replace(/\b(?:the|an?)\b/g, " ").replace(/[^\p{L}\p{N}]/gu, "");
  // "The A" is nothing but small words.
  return key || normalizeSeriesName(name);
}

const partsOf = (name: string) => name.split(/:\s+/).filter(Boolean);

/** The name, and the same without a note in brackets or a part said twice. */
export function namesOf(name: string): string[] {
  const once = partsOf(name).filter((p, i, all) => i === 0 || nameKey(p) !== nameKey(all[i - 1])).join(": ");
  return [...new Set([name, stripParentheticals(name), once])].filter(nameKey);
}

/**
 * What the title may be without the words Netflix adds: "Fog: IMAX", "NOVA: Salt Works", "Ann Lee's Night Ferry". The
 * likeliest first. Taking words off can also turn one title into another, so a match by these is only a guess.
 */
export function guessesOf(name: string): string[] {
  const parts = partsOf(name);
  const out = parts.length > 1 ? [[...parts.slice(1), parts[0]].join(": ")] : [];
  for (let n = parts.length - 1; n > 0; n--) out.push(parts.slice(0, n).join(": "));
  const owned = /^.{2,40}?(?:s['’]|['’]s) (.+)$/.exec(name);
  if (owned) out.push(owned[1]);
  if (parts.length > 1) out.push(parts.slice(1).join(": "));
  const sure = new Set(namesOf(name).map(nameKey));
  return [...new Set(out)].filter((n) => nameKey(n).length > 2 && !sure.has(nameKey(n)));
}
