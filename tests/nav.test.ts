import { expect, test } from "vitest";
import { isAddShortcut } from "../app/lib/nav";

const key = (k: string, over: Partial<Parameters<typeof isAddShortcut>[0]> = {}) => ({
  key: k, metaKey: false, ctrlKey: false, altKey: false, target: null, ...over,
});
const el = (tagName: string, editable = false) =>
  ({ tagName, closest: () => (editable ? {} : null) }) as unknown as EventTarget;

test("isAddShortcut accepts a bare a or A on the page body", () => {
  expect(isAddShortcut(key("a"))).toBe(true);
  expect(isAddShortcut(key("A"))).toBe(true);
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
