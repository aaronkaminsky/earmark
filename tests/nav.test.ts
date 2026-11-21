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
