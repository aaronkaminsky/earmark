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

export function externalLinks(title: string, firstCreator: string | undefined, borrowUrl: string): ExternalLink[] {
  // Title plus one creator: enough to disambiguate a catalogue search without over-constraining it.
  const q = encodeURIComponent([title, firstCreator].filter(Boolean).join(" "));
  return [
    { label: "Wikipedia", href: `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(title)}` },
    { label: "Goodreads", href: `https://www.goodreads.com/search?q=${q}` },
    { label: "Borrow", href: borrowUrl.replaceAll("{query}", q) },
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
