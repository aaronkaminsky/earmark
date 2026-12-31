import type { LibraryStatus } from "./import.server";
import { WORK_CREATOR_ROLES } from "./roles";

/** Client-safe helpers for the book page. `import.server` is referenced for its type only. */

export type Credit = { id: number; name: string; role: string };
export type CreditGroup = { role: string; phrase: string; creators: { id: number; name: string }[] };

const PHRASES: Record<string, string> = {
  author: "by",
  illustrator: "illustrated by",
  artist: "art by",
  colorist: "colors by",
  letterer: "letters by",
  translator: "translated by",
  editor: "edited by",
};

export function creditGroups(creators: Credit[]): CreditGroup[] {
  const order = (role: string) => {
    const i = (WORK_CREATOR_ROLES as readonly string[]).indexOf(role);
    return i < 0 ? WORK_CREATOR_ROLES.length : i;
  };
  const byRole = new Map<string, CreditGroup>();
  for (const c of creators) {
    const g = byRole.get(c.role) ?? { role: c.role, phrase: PHRASES[c.role] ?? `${c.role} by`, creators: [] };
    g.creators.push({ id: c.id, name: c.name });
    byRole.set(c.role, g);
  }
  return [...byRole.values()].sort((a, b) => order(a.role) - order(b.role));
}

export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

export type ExternalLink = { label: "Wikipedia" | "Goodreads" | "Borrow" | "Buy" | "TMDB"; href: string };

/** Words only, in lower case: brackets, colons, "+", " - " and capital AND/OR/NOT all mean something in a BiblioCommons search. */
const plainWords = (text: string) => text.replace(/[^\p{L}\p{M}\p{N}'’-]+/gu, " ").replace(/(^|\s)-+(?=\s|$)/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
const withoutAsides = (text: string) => text.replace(/\([^)]*\)/g, " ");

/** The title without a subtitle, volume label or bracketed aside, which a library often words differently. */
function mainTitle(title: string): string {
  const main = withoutAsides(title).split(":")[0].replace(/[\s,]*(\b(vol|volume|book)\b\.?\s*|#)\d.*$/i, "");
  return plainWords(main) || plainWords(title);
}

/** The library catalogue's search for a book. A BiblioCommons library gets its title-and-author search, which finds far fewer strays. */
export function borrowLink(title: string, creator: string | undefined, template: string): string {
  const site = template.match(/^https:\/\/[^/]+\.bibliocommons\.com(?=\/)/)?.[0];
  if (!site) return template.replaceAll("{query}", encodeURIComponent([title, creator].filter(Boolean).join(" ")));
  const by = creator ? plainWords(withoutAsides(creator)) || plainWords(creator) : "";
  const wanted = mainTitle(title);
  const query = [wanted && `title:(${wanted})`, by && `contributor:(${by})`].filter(Boolean).join(" ");
  return `${site}/v2/search?query=${encodeURIComponent(query)}&searchType=bl`;
}

export function externalLinks(title: string, firstCreator: string | undefined, borrowUrl: string): ExternalLink[] {
  // Title plus one creator: enough to disambiguate a catalogue search without over-constraining it.
  const q = encodeURIComponent([title, firstCreator].filter(Boolean).join(" "));
  return [
    { label: "Wikipedia", href: `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(title)}` },
    { label: "Goodreads", href: `https://www.goodreads.com/search?q=${q}` },
    { label: "Borrow", href: borrowLink(title, firstCreator, borrowUrl) },
    { label: "Buy", href: `https://www.google.com/search?tbm=bks&q=${q}` },
  ];
}

/** Where else to read about a film or season. */
export const screenLinks = (title: string, tmdb: string | null): ExternalLink[] => [
  ...externalLinks(title, undefined, "").slice(0, 1),
  ...(tmdb ? [{ label: "TMDB" as const, href: tmdb }] : []),
];

export const STATUS_BUTTONS: readonly { status: LibraryStatus; label: string }[] = [
  { status: "want_to_read", label: "Want to read" },
  { status: "in_progress", label: "Reading" },
  { status: "read", label: "Read" },
  { status: "abandoned", label: "Abandoned" },
];
