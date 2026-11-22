import { Bell, Camera, House, Layers, Library, Star, Upload, Users, type LucideIcon } from "lucide-react";

/** Client-safe navigation config, shared by the desktop sidebar and the phone bars. */
export type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean; badge?: "releases" };

const NOW: NavItem = { to: "/", label: "Now", icon: House, end: true };
const LIBRARY: NavItem = { to: "/library", label: "Library", icon: Library };
const SERIES: NavItem = { to: "/series", label: "Series", icon: Layers };
const CREATORS: NavItem = { to: "/creators", label: "Creators", icon: Users };
const FOLLOWS: NavItem = { to: "/follows", label: "Follows", icon: Star };
const RELEASES: NavItem = { to: "/releases", label: "Releases", icon: Bell, badge: "releases" };
const SCAN: NavItem = { to: "/scan", label: "Scan", icon: Camera };
const IMPORT: NavItem = { to: "/import", label: "Import", icon: Upload };

export const SIDEBAR_ITEMS: readonly NavItem[] = [NOW, LIBRARY, SERIES, CREATORS, FOLLOWS, RELEASES];
export const TAB_ITEMS: readonly NavItem[] = [NOW, LIBRARY, RELEASES, SCAN];
/** Export and Log out are not links, so the shell renders them itself after these. */
export const MENU_ITEMS: readonly NavItem[] = [SCAN, IMPORT];
/** The phone ☰ menu: everything the tab bar leaves out. */
export const PHONE_MENU_ITEMS: readonly NavItem[] = [SERIES, CREATORS, FOLLOWS, IMPORT];

export function isAddShortcut(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
}): boolean {
  if (e.key !== "a" && e.key !== "A") return false;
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
