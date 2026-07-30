import { expect, test } from "vitest";
import {
  isNonEnglish, languageFromIsbns, normalizeLanguageCode, pickLanguage, resolveCandidateLanguage,
} from "../app/lib/language";

test("normalizeLanguageCode maps MARC 3-letter to ISO 2-letter and passes 2-letter through", () => {
  expect(normalizeLanguageCode("eng")).toBe("en");
  expect(normalizeLanguageCode("ger")).toBe("de");
  expect(normalizeLanguageCode("GER")).toBe("de");
  expect(normalizeLanguageCode("en")).toBe("en");
  // an unmapped 3-letter code resolves to unknown, not foreign: we only classify
  // what we actually recognize, and let the rest fall through to ISBN inference.
  expect(normalizeLanguageCode("xyz")).toBeNull();
  expect(normalizeLanguageCode("")).toBeNull();
  expect(normalizeLanguageCode("english")).toBeNull();
});

test("normalizeLanguageCode recognizes genuine languages that are not the big European set", () => {
  // These were previously swallowed by the blanket "unmapped 3-letter = unknown"
  // fix and stayed visible even though they are real, determinable languages.
  expect(normalizeLanguageCode("fin")).toBe("fi"); // Finnish
  expect(normalizeLanguageCode("tur")).toBe("tr"); // Turkish
  expect(normalizeLanguageCode("hun")).toBe("hu"); // Hungarian
  expect(normalizeLanguageCode("gre")).toBe("el"); // Greek (bibliographic)
  expect(normalizeLanguageCode("heb")).toBe("he"); // Hebrew
  expect(normalizeLanguageCode("ukr")).toBe("uk"); // Ukrainian
  expect(normalizeLanguageCode("tha")).toBe("th"); // Thai
});

test("normalizeLanguageCode maps both MARC bibliographic and ISO 639-2/T variants to the same code", () => {
  expect(normalizeLanguageCode("gre")).toBe("el");
  expect(normalizeLanguageCode("ell")).toBe("el"); // Greek
  expect(normalizeLanguageCode("slo")).toBe("sk");
  expect(normalizeLanguageCode("slk")).toBe("sk"); // Slovak
  expect(normalizeLanguageCode("rum")).toBe("ro");
  expect(normalizeLanguageCode("ron")).toBe("ro"); // Romanian
  expect(normalizeLanguageCode("per")).toBe("fa");
  expect(normalizeLanguageCode("fas")).toBe("fa"); // Persian
  expect(normalizeLanguageCode("arm")).toBe("hy");
  expect(normalizeLanguageCode("hye")).toBe("hy"); // Armenian
  expect(normalizeLanguageCode("ice")).toBe("is");
  expect(normalizeLanguageCode("isl")).toBe("is"); // Icelandic
});

test("normalizeLanguageCode treats und/mul/zxx/mis as unknown, not foreign", () => {
  // "und" (undetermined), "mul" (multiple languages), "zxx" (no linguistic
  // content), and "mis" (uncoded languages) are real, high-volume provider
  // values — Open Library alone returns over 110,000 works for language:und
  // and over 45,000 for language:mul. These must never be added to MARC_TO_ISO.
  expect(normalizeLanguageCode("und")).toBeNull();
  expect(normalizeLanguageCode("mul")).toBeNull();
  expect(normalizeLanguageCode("zxx")).toBeNull();
  expect(normalizeLanguageCode("mis")).toBeNull();
});

test("pickLanguage resolves to English whenever English appears in the set", () => {
  // Open Library returns ["ita","eng"] for Adrian Tchaikovsky's "Terrible Worlds";
  // taking the first entry would hide a title that has an English edition.
  expect(pickLanguage(["ita", "eng"])).toBe("en");
  expect(pickLanguage(["eng"])).toBe("en");
  expect(pickLanguage(["ger", "fre"])).toBe("de");
  expect(pickLanguage([])).toBeNull();
  expect(pickLanguage(["nonsense"])).toBeNull();
});

test("languageFromIsbns flags the real foreign editions from the corpus", () => {
  // "Codex Alera 02. Im Schatten des Fuersten" - the dismissed row that motivated this work
  expect(languageFromIsbns(["9783442265848", "3442265843"])).toBe("de");
  // "Im Auftrag des Yeti"
  expect(languageFromIsbns(["9783867623056"])).toBe("de");
  // "Drobna przysluga" and "Akta Dresdena. Zdrajca"
  expect(languageFromIsbns(["9788374806824"])).toBe("pl");
  expect(languageFromIsbns(["9788374808293"])).toBe("pl");
});

test("languageFromIsbns leaves English and unlisted groups unknown", () => {
  expect(languageFromIsbns(["9780593199336"])).toBeNull();  // "Twelve Months", 2026
  expect(languageFromIsbns(["9781039452442"])).toBeNull();  // "Warriorborn", 978-1
  expect(languageFromIsbns(["9798379114671"])).toBeNull();  // "Instinct", 979-8 Amazon KDP
  expect(languageFromIsbns(["9789389152289"])).toBeNull();  // 978-93 India, publishes in English
  expect(languageFromIsbns([])).toBeNull();
  expect(languageFromIsbns(["not-an-isbn"])).toBeNull();
});

test("languageFromIsbns treats a work as foreign only when every ISBN is foreign", () => {
  // Open Library work records aggregate editions, so a work can carry both.
  expect(languageFromIsbns(["9783442265848", "9780593199336"])).toBeNull();
  expect(languageFromIsbns(["9783442265848", "9783867623056"])).toBe("de");
});

test("resolveCandidateLanguage prefers a declared language over the ISBN inference", () => {
  // an English edition from a German publisher stays English
  expect(resolveCandidateLanguage({ language: "en", isbns: ["9783442265848"] })).toBe("en");
  expect(resolveCandidateLanguage({ language: "eng", isbns: [] })).toBe("en");
  expect(resolveCandidateLanguage({ isbns: ["9783442265848"] })).toBe("de");
  expect(resolveCandidateLanguage({ isbns: [] })).toBeNull();
});

test("isNonEnglish treats unknown as not foreign", () => {
  expect(isNonEnglish(null)).toBe(false);
  expect(isNonEnglish(undefined)).toBe(false);
  expect(isNonEnglish("en")).toBe(false);
  expect(isNonEnglish("de")).toBe(true);
});

test("a candidate declaring 'und' with a 978-0 ISBN is not treated as foreign", () => {
  // Regression guard: a declared language beats ISBN inference, so if "und" were
  // ever misclassified as foreign it would win over the correct 978-0 unknown result
  // and hide a genuinely new English release.
  const language = resolveCandidateLanguage({ language: "und", isbns: ["9780593199336"] });
  expect(language).toBeNull();
  expect(isNonEnglish(language)).toBe(false);
});

test("a candidate declaring 'fin' is correctly treated as foreign", () => {
  // A Finnish edition should now be recognized and hidden, unlike und/mul/zxx/mis.
  const language = resolveCandidateLanguage({ language: "fin", isbns: [] });
  expect(language).toBe("fi");
  expect(isNonEnglish(language)).toBe(true);
});
