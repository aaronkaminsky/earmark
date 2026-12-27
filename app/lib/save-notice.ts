import { useSyncExternalStore } from "react";
import type { Fields } from "./book-edits";

/**
 * The latest field save, for the toast. It lives outside the page because leaving a field by following a link saves it
 * after its page has gone. `failed` holds what was posted, so it can be tried again.
 */
export type Notice = {
  /** Where `undo` and `failed` are posted: this book's page, unless `undoId` names a removal or merge. */
  workId: string;
  text: string;
  undo?: Fields;
  undoId?: number;
  failed?: Fields;
};

let state: { notice: Notice | null; editor: string | null } = { notice: null, editor: null };
const NOTHING = state;
const listeners = new Set<() => void>();
const set = (next: Partial<typeof state>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

export const publishNotice = (notice: Notice) => set({ notice });
export const clearNotice = () => set({ notice: null });
/** The book whose Edit view is on screen, where a failed save already shows beside its field. */
export const setEditor = (editor: string | null) => set({ editor });

/** Actions a list already answers for in the row's own place. */
const quiet = new Set<string>();
export const quietly = (label: string) => void quiet.add(label);
/** Whether this one is answered for; asking uses it up. */
export const isQuiet = (label: string) => quiet.delete(label);

const FRESH_MS = 15_000;
export type Undoing = { count: number; latest: { id: number; label: string; ageMs: number } | null; recent?: { id: number; label: string }[] };

/** The notice for something undoable that happened since `seen`, the newest one the shell knew of. An older one, made on another device, stays quiet. */
export function noticeOf({ latest }: Undoing, seen: number): Notice | null {
  return latest && latest.id > seen && latest.ageMs < FRESH_MS ? { workId: "", text: latest.label, undoId: latest.id } : null;
}

/** The notice to show, if any. */
export function visibleNotice({ notice, editor }: typeof state): Notice | null {
  return notice?.failed && notice.workId === editor ? null : notice;
}

export function useNotice(): Notice | null {
  const s = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => state, () => NOTHING);
  return visibleNotice(s);
}
