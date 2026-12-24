import { useSyncExternalStore } from "react";
import type { Fields } from "./book-edits";

/**
 * The latest field save, for the toast. It lives outside the page because leaving a field by following a link saves it
 * after its page has gone. `failed` holds what was posted, so it can be tried again.
 */
export type Notice = { workId: string; text: string; undo?: Fields; failed?: Fields };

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

/** The notice to show, if any. */
export function visibleNotice({ notice, editor }: typeof state): Notice | null {
  return notice?.failed && notice.workId === editor ? null : notice;
}

export function useNotice(): Notice | null {
  const s = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => state, () => NOTHING);
  return visibleNotice(s);
}
