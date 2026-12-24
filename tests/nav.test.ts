import { expect, test } from "vitest";
import { isAddShortcut, isEditShortcut, isPaletteShortcut, isPlainClick, paletteStatus } from "../app/lib/nav";

const key = (k: string, over: Partial<Parameters<typeof isAddShortcut>[0]> = {}) => ({
  key: k, metaKey: false, ctrlKey: false, altKey: false, target: null, ...over,
});
const el = (tagName: string, editable = false) =>
  ({ tagName, closest: () => (editable ? {} : null) }) as unknown as EventTarget;

test("isAddShortcut accepts a bare a or A on the page body", () => {
  expect(isAddShortcut(key("a"))).toBe(true);
  expect(isAddShortcut(key("A"))).toBe(true);
});

test("isEditShortcut is a bare e, and not while typing", () => {
  expect([isEditShortcut(key("e")), isEditShortcut(key("E")), isEditShortcut(key("a"))]).toEqual([true, true, false]);
  expect([isEditShortcut(key("e", { metaKey: true })), isEditShortcut(key("e", { target: el("INPUT") }))]).toEqual([false, false]);
});

test("isAddShortcut ignores modified keys and typing targets", () => {
  expect(isAddShortcut(key("a", { metaKey: true }))).toBe(false);
  expect(isAddShortcut(key("a", { ctrlKey: true }))).toBe(false);
  expect(isAddShortcut(key("a", { altKey: true }))).toBe(false);
  for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
    expect(isAddShortcut(key("a", { target: el(tag) }))).toBe(false);
  }
  expect(isAddShortcut(key("a", { target: el("DIV", true) }))).toBe(false);
  expect(isAddShortcut(key("b"))).toBe(false);
  expect(isAddShortcut(key("a", { target: el("DIV") }))).toBe(true);
});

test("isAddShortcut ignores held, composing and already-handled keys", () => {
  expect(isAddShortcut(key("a", { repeat: true }))).toBe(false);
  expect(isAddShortcut(key("a", { isComposing: true }))).toBe(false);
  expect(isAddShortcut(key("a", { defaultPrevented: true }))).toBe(false);
  expect(isAddShortcut(key("a", { repeat: false, isComposing: false, defaultPrevented: false }))).toBe(true);
});

test("isAddShortcut ignores keys inside an open dialog or a textbox-like widget", () => {
  const within = (match: string) =>
    ({ tagName: "BUTTON", closest: (s: string) => (s.includes(match) ? {} : null) }) as unknown as EventTarget;
  for (const m of ["dialog[open]", "[role=textbox]", "[role=combobox]", "[role=listbox]"]) {
    expect(isAddShortcut(key("a", { target: within(m) }))).toBe(false);
  }
  expect(isAddShortcut(key("a", { target: within("nothing-matches-this") }))).toBe(true);
});

test("isPaletteShortcut: Cmd+K and Ctrl+K, not with Shift or Alt, not plain k", () => {
  const k = { key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  expect(isPaletteShortcut({ ...k, metaKey: true })).toBe(true);
  expect(isPaletteShortcut({ ...k, ctrlKey: true })).toBe(true);
  expect(isPaletteShortcut({ ...k, key: "K", metaKey: true })).toBe(true);
  expect(isPaletteShortcut(k)).toBe(false);
  expect(isPaletteShortcut({ ...k, metaKey: true, shiftKey: true })).toBe(false);
  expect(isPaletteShortcut({ ...k, ctrlKey: true, altKey: true })).toBe(false);
  expect(isPaletteShortcut({ ...k, metaKey: true, ctrlKey: true })).toBe(false);
  expect(isPaletteShortcut({ ...k, metaKey: true, repeat: true })).toBe(false);
  expect(isPaletteShortcut({ ...k, metaKey: true, isComposing: true })).toBe(false);
});

test("typing a in the palette input (role=combobox) is not the Add shortcut", () => {
  const combobox = { tagName: "DIV", closest: (s: string) => (s.includes("[role=combobox]") ? {} : null) } as unknown as EventTarget;
  expect(isAddShortcut(key("a", { target: combobox }))).toBe(false);
});

test("paletteStatus: none, searching, or no matches", () => {
  expect(paletteStatus({ searching: false, loading: false, hits: 0 })).toBe("none");
  expect(paletteStatus({ searching: false, loading: true, hits: 0 })).toBe("none");
  expect(paletteStatus({ searching: true, loading: true, hits: 3 })).toBe("searching");
  expect(paletteStatus({ searching: true, loading: false, hits: 0 })).toBe("empty");
  expect(paletteStatus({ searching: true, loading: false, hits: 2 })).toBe("none");
  expect(paletteStatus({ searching: true, loading: false, hits: 1, failed: true })).toBe("failed");
  expect(paletteStatus({ searching: true, loading: true, hits: 0, failed: true })).toBe("searching");
  expect(paletteStatus({ searching: false, loading: false, hits: 0, failed: true })).toBe("none");
});

test("isPlainClick is true only for an unmodified primary click", () => {
  const base = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  expect(isPlainClick(base)).toBe(true);
  for (const k of ["metaKey", "ctrlKey", "shiftKey", "altKey"] as const) expect(isPlainClick({ ...base, [k]: true })).toBe(false);
  expect(isPlainClick({ ...base, button: 1 })).toBe(false);
});
