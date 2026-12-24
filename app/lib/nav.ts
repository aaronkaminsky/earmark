import { Camera, House, Layers, Library, ListChecks, Search, Upload, Users, type LucideIcon } from "lucide-react";

/** Client-safe navigation config, shared by the desktop sidebar and the phone bars. */
export type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean; badge?: "tidy"; palette?: true };

const NOW: NavItem = { to: "/", label: "Now", icon: House, end: true };
const LIBRARY: NavItem = { to: "/library", label: "Library", icon: Library };
const SERIES: NavItem = { to: "/series", label: "Series", icon: Layers };
const CREATORS: NavItem = { to: "/creators", label: "Creators", icon: Users };
const TIDY: NavItem = { to: "/tidy", label: "Tidy up", icon: ListChecks, badge: "tidy" };
const SEARCH: NavItem = { to: "/library", label: "Search", icon: Search, palette: true };
const SCAN: NavItem = { to: "/scan", label: "Scan", icon: Camera };
const IMPORT: NavItem = { to: "/import", label: "Import", icon: Upload };

export const SIDEBAR_ITEMS: readonly NavItem[] = [NOW, TIDY, LIBRARY, SERIES, CREATORS];
export const TAB_ITEMS: readonly NavItem[] = [NOW, TIDY, SEARCH, SCAN];
/** Export and Log out are not links, so the shell renders them itself after these. */
export const MENU_ITEMS: readonly NavItem[] = [SCAN, IMPORT];
/** The phone ☰ menu: everything the tab bar leaves out. */
export const PHONE_MENU_ITEMS: readonly NavItem[] = [LIBRARY, SERIES, CREATORS, IMPORT];

type Key = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
};

/** `letter` pressed on its own, and not while typing or choosing something. */
function isPlainKey(e: Key, letter: string): boolean {
  if (e.key.toLowerCase() !== letter) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.repeat || e.isComposing || e.defaultPrevented) return false;
  const t = e.target as (EventTarget & { tagName?: string; closest?: (s: string) => unknown }) | null;
  if (!t) return true;
  if (t.tagName && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return false;
  if (
    typeof t.closest === "function" &&
    t.closest("[contenteditable], dialog[open], [role=textbox], [role=combobox], [role=listbox]")
  ) return false;
  return true;
}

export const isAddShortcut = (e: Key): boolean => isPlainKey(e, "a");
/** Turns a book page's Edit view on and off. */
export const isEditShortcut = (e: Key): boolean => isPlainKey(e, "e");

export function isPaletteShortcut(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}): boolean {
  if (e.key !== "k" && e.key !== "K") return false;
  if (e.metaKey === e.ctrlKey) return false;
  if (e.altKey || e.shiftKey) return false;
  return !e.repeat && !e.isComposing;
}

/** Which status line the palette shows under the input: nothing, a loading hint, or "No matches.". */
export function paletteStatus(o: { searching: boolean; loading: boolean; hits: number; failed?: boolean }): "none" | "searching" | "empty" | "failed" {
  if (!o.searching) return "none";
  if (o.loading) return "searching";
  if (o.failed) return "failed";
  return o.hits === 0 ? "empty" : "none";
}

/** True for an unmodified primary click; modified clicks keep the link's default (new tab). */
export function isPlainClick(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
