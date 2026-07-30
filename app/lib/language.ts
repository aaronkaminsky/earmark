import { cleanIsbn } from "./normalize";

// Note: "und" (undetermined), "mul" (multiple languages), "zxx" (no linguistic
// content), and "mis" (uncoded languages) are deliberately absent from this map.
// They are not real languages, so normalizeLanguageCode must keep resolving them
// to null (unknown), which stays visible — see the comment there for why. Do not
// "helpfully" add them here.
const MARC_TO_ISO: Record<string, string> = {
  eng: "en", ger: "de", deu: "de", fre: "fr", fra: "fr", spa: "es", ita: "it",
  jpn: "ja", rus: "ru", chi: "zh", zho: "zh", pol: "pl", dut: "nl", nld: "nl",
  por: "pt", swe: "sv", nor: "no", dan: "da", cze: "cs", ces: "cs", kor: "ko",
  fin: "fi", tur: "tr", hun: "hu", heb: "he", ukr: "uk", tha: "th",
  gre: "el", ell: "el", slo: "sk", slk: "sk", rum: "ro", ron: "ro",
  per: "fa", fas: "fa", arm: "hy", hye: "hy", ice: "is", isl: "is",
  ara: "ar", vie: "vi", ind: "id", hin: "hi", ben: "bn",
  bul: "bg", hrv: "hr", srp: "sr", est: "et", lav: "lv", lit: "lt",
  slv: "sl", cat: "ca",
};

/**
 * ISBN registration groups that are reliably non-English, as full ISBN-13 prefixes.
 * A denylist rather than an allowlist of English groups: 978-93 (India) and 978-9971
 * (Singapore) publish heavily in English, so an allowlist would misflag them.
 * Ordered longest-prefix-first so the two-digit groups match before the one-digit ones.
 */
const FOREIGN_PREFIXES: [string, string][] = [
  ["978972", "pt"],
  ["97910", "fr"],
  ["97880", "cs"], ["97882", "no"], ["97883", "pl"], ["97884", "es"],
  ["97885", "pt"], ["97887", "da"], ["97888", "it"], ["97889", "ko"],
  ["97890", "nl"], ["97891", "sv"], ["97894", "nl"],
  ["9782", "fr"], ["9783", "de"], ["9784", "ja"], ["9785", "ru"], ["9787", "zh"],
];

export function normalizeLanguageCode(raw: string): string | null {
  const c = raw.trim().toLowerCase();
  if (!/^[a-z]{2,3}$/.test(c)) return null;
  if (c.length === 2) return c;
  // An unmapped 3-letter code is unknown, not foreign: "und" (undetermined), "mul"
  // (multiple languages), and "zxx" (no linguistic content) are real, high-volume
  // provider values, not evidence of a non-English edition. Returning null here lets
  // the caller fall through to ISBN inference and ultimately to "unknown", which stays
  // visible — consistent with this module's denylist philosophy of only classifying
  // what we actually recognize.
  return MARC_TO_ISO[c] ?? null;
}

export function pickLanguage(codes: string[]): string | null {
  const normalized = codes
    .map(normalizeLanguageCode)
    .filter((c): c is string => c !== null);
  if (normalized.length === 0) return null;
  return normalized.includes("en") ? "en" : normalized[0];
}

/** ISBN-10 group digits match the 978-prefixed ISBN-13 form, so prepend 978 to compare. */
function groupSource(raw: string): string | null {
  const c = cleanIsbn(raw);
  if (!c) return null;
  return c.length === 10 ? `978${c}` : c;
}

function foreignLanguageForIsbn(isbn: string): string | null {
  for (const [prefix, language] of FOREIGN_PREFIXES) {
    if (isbn.startsWith(prefix)) return language;
  }
  return null;
}

export function languageFromIsbns(isbns: string[]): string | null {
  const sources = isbns.map(groupSource).filter((s): s is string => s !== null);
  if (sources.length === 0) return null;
  const languages = sources.map(foreignLanguageForIsbn);
  // Any ISBN outside a denied group means the work has a plausibly-English edition.
  if (languages.some((l) => l === null)) return null;
  return languages[0];
}

export function resolveCandidateLanguage(c: { language?: string; isbns: string[] }): string | null {
  const declared = c.language ? normalizeLanguageCode(c.language) : null;
  return declared ?? languageFromIsbns(c.isbns);
}

export function isNonEnglish(language: string | null | undefined): boolean {
  return !!language && language !== "en";
}
